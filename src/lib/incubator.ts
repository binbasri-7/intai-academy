/**
 * حاضنة الأعمال: حساب الوقت والتسعير والتغطيات والمكافآت (منطق خالص بلا قاعدة بيانات).
 *
 * القواعد:
 * - الحد الأدنى لكل زيارة ساعة واحدة، وبعدها بالدقيقة الفعلية.
 * - كسر الدقيقة يُرفع مرة واحدة عند النهاية: الدقائق المحاسبة = max(60, ceil(الثواني/60)).
 * - المبلغ = الدقائق × سعر الساعة ÷ 60، ويُقرب مرة واحدة عند التسوية لدقة العملة.
 * - جهاز الأكاديمية سعره شامل المقعد. الاستخدام الجزئي: المقعد على كامل الزيارة + فرق الجهاز على دقائقه الفعلية فقط.
 * - القاعة سعرها للقاعة كاملة مهما كان عدد الحاضرين، وبنفس قاعدة الساعة ثم الدقيقة، دون مزايا المقاعد.
 */

export interface Tariff {
  id: string;
  /** يسري من هذا التاريخ والوقت (ISO) */
  effectiveFrom: string;
  currency: string;
  /** سعر الساعة للمقعد الشخصي */
  seat: number;
  /** سعر الساعة بجهاز الأكاديمية (شامل المقعد) */
  device: number;
  /** سعر الساعة لقاعة الاجتماعات كاملة */
  room: number;
  /** الحد الأدنى بالدقائق لكل زيارة */
  minMinutes: number;
  /** الحد الأدنى للقاعة */
  roomMinMinutes: number;
  /** هل أكدت الإدارة سعر المقعد قبل التشغيل */
  seatConfirmed: boolean;
  /** الدوام */
  open: string; // HH:MM
  close: string; // HH:MM
  /** فترة مسائية احتياطية (اختيارية): تعمل الحاضنة فيها عند الحاجة */
  open2?: string;
  close2?: string;
  /** أيام العمل 0=الأحد .. 6=السبت */
  workdays: number[];
  /** عدد الطاولات والمقاعد في كل طاولة */
  tables: number;
  seatsPerTable: number;
  /** أجهزة الأكاديمية المتاحة */
  devices: string[];
  /** سعة القاعة */
  roomCapacity: number;
  /** مكافأة: لكل threshold دقيقة مقعد مدفوعة تُمنح reward دقيقة */
  rewardThreshold: number;
  rewardMinutes: number;
  /** صلاحية دقائق المكافأة بالأيام (0 = بلا انتهاء) */
  rewardValidDays: number;
  /** القاعات: كل قاعة حاضنة بمقاعد وتُستأجر كاملة بسعرها. إن غابت تُشتق من الحقول القديمة */
  spaces?: Space[];
  createdBy?: string;
  createdAt?: string;
  note?: string;
}

/** قاعة في الحاضنة (كل شيء فيها قابل للتعديل من الإعدادات) */
export interface Space {
  id: string;
  name: string;
  /** السعة القصوى عند استئجارها كاملة */
  capacity: number;
  /** طاولات ومقاعد الحاضنة فيها (0 = تُستأجر كقاعة فقط) */
  tables: number;
  seatsPerTable: number;
  /** سعر الساعة لاستئجار القاعة كاملة */
  hallPrice: number;
  /** الحد الأدنى بالدقائق لاستئجار القاعة */
  minMinutes: number;
  /** متاحة للاستئجار كقاعة */
  rentable: boolean;
  active: boolean;
}

export const DEFAULT_SPACES: Space[] = [
  { id: 'A', name: 'قاعة الأكاديمية', capacity: 16, tables: 4, seatsPerTable: 4, hallPrice: 9000, minMinutes: 60, rentable: true, active: true },
  { id: 'B', name: 'قاعة المؤسسة الثانية', capacity: 8, tables: 2, seatsPerTable: 4, hallPrice: 4000, minMinutes: 60, rentable: true, active: true },
];

/**
 * قاعات التعرفة. التعرفات القديمة (قبل القاعات): المقاعد كانت في «قاعة الأكاديمية»
 * وقاعة الاجتماعات (سعة roomCapacity وسعر room) هي «قاعة المؤسسة الثانية».
 */
export function spacesOf(t: Partial<Tariff>): Space[] {
  if (t.spaces?.length) return t.spaces;
  return [
    { ...DEFAULT_SPACES[0], tables: t.tables ?? 4, seatsPerTable: t.seatsPerTable ?? 4, capacity: Math.max(16, (t.tables ?? 4) * (t.seatsPerTable ?? 4)) },
    { ...DEFAULT_SPACES[1], capacity: t.roomCapacity ?? 8, hallPrice: t.room ?? 4000, minMinutes: t.roomMinMinutes ?? 60, tables: 0 },
  ];
}
export const spaceById = (t: Partial<Tariff>, id?: string) => spacesOf(t).find((x) => x.id === (id || 'B'));

/** معرفات المقاعد: قاعة A تحتفظ بالصيغة القديمة T1-S1، وغيرها بالبادئة B:T1-S1 */
export function spaceSeatIds(sp: Pick<Space, 'id' | 'tables' | 'seatsPerTable'>) {
  const out: string[] = [];
  for (let a = 1; a <= sp.tables; a++) for (let b = 1; b <= sp.seatsPerTable; b++) out.push(`${sp.id === 'A' ? '' : sp.id + ':'}T${a}-S${b}`);
  return out;
}
export const seatSpace = (seat?: string) => (seat && seat.includes(':') ? seat.split(':')[0] : 'A');
/** مفتاح قفل شريحة زمنية لاستئجار قاعة: قاعة B تحتفظ بالمفتاح القديم room_{slot} */
export const hallLockKey = (spaceId: string, slot: string) => (spaceId === 'B' ? `room_${slot}` : `room_${spaceId}_${slot}`);
/** نسخة التعرفة المثبتة لاستئجار قاعة: سعرها وحدها الأدنى */
export const hallTariff = <T extends Tariff>(t: T, sp: Space): T => ({ ...t, room: sp.hallPrice, roomMinMinutes: sp.minMinutes, roomCapacity: sp.capacity });

export const DEFAULT_TARIFF: Omit<Tariff, 'id' | 'effectiveFrom'> = {
  currency: 'YER',
  seat: 1000,
  device: 1500,
  room: 4000,
  minMinutes: 60,
  spaces: DEFAULT_SPACES,
  roomMinMinutes: 60,
  seatConfirmed: false,
  open: '08:30',
  close: '13:00',
  open2: '16:30',
  close2: '20:00',
  workdays: [0, 1, 2, 3, 4, 6],
  tables: 4,
  seatsPerTable: 4,
  devices: ['جهاز 1', 'جهاز 2'],
  roomCapacity: 8,
  rewardThreshold: 600,
  rewardMinutes: 120,
  rewardValidDays: 0,
};

/** المنطقة الزمنية للأكاديمية (اليمن UTC+3 بلا توقيت صيفي) */
export const TZ_OFFSET_MIN = 180;

/** الوقت المحلي للأكاديمية من طابع زمني */
export function localParts(ms: number) {
  const d = new Date(ms + TZ_OFFSET_MIN * 60000);
  return {
    date: d.toISOString().slice(0, 10),
    time: d.toISOString().slice(11, 16),
    weekday: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

/** طابع زمني لساعة محلية في تاريخ محلي */
export function localToMs(date: string, hhmm: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, mi) - TZ_OFFSET_MIN * 60000;
}

export const hhmmToMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + (m || 0);
};

/** التعرفة السارية في لحظة معينة */
export function tariffAt(list: Tariff[], atISO: string): Tariff | null {
  const sorted = [...list].filter((t) => t.effectiveFrom <= atISO).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return sorted[0] || null;
}

/** الدقائق المحاسبة: كسر الدقيقة يُرفع مرة واحدة ثم الحد الأدنى */
export function billedMinutes(actualSeconds: number, min = 60) {
  const m = Math.ceil(Math.max(0, actualSeconds) / 60 - 1e-9);
  return Math.max(min, m);
}

/** دقائق فعلية (مرفوعة لأعلى دقيقة) بلا حد أدنى */
export const ceilMinutes = (seconds: number) => Math.ceil(Math.max(0, seconds) / 60 - 1e-9);

export interface Interval {
  start: number; // ms
  end: number; // ms
}

export interface VisitInput {
  kind: 'seat' | 'room';
  start: number;
  end: number;
  /** فترات استخدام جهاز الأكاديمية (للمقعد) */
  device?: Interval[];
  tariff: Pick<Tariff, 'seat' | 'device' | 'room' | 'minMinutes' | 'roomMinMinutes'>;
}

export interface Charge {
  actualSeconds: number;
  actualMinutes: number;
  billed: number;
  /** دقائق المقعد المحاسبة */
  seatMinutes: number;
  /** دقائق فرق الجهاز المحاسبة */
  deviceMinutes: number;
  /** دقائق القاعة المحاسبة */
  roomMinutes: number;
  /** هل الزيارة كلها بجهاز الأكاديمية */
  fullDevice: boolean;
  seatPerMin: number;
  devicePerMin: number;
  roomPerMin: number;
  /** الإجمالي قبل أي تغطية وقبل التقريب */
  gross: number;
  seatAmount: number;
  deviceAmount: number;
  roomAmount: number;
}

/** مجموع فترات الجهاز داخل الزيارة بالثواني (مع دمج المتداخل) */
function deviceSeconds(iv: Interval[], start: number, end: number) {
  const cl = iv
    .map((x) => ({ s: Math.max(start, x.start), e: Math.min(end, x.end) }))
    .filter((x) => x.e > x.s)
    .sort((a, b) => a.s - b.s);
  let total = 0;
  let cur: { s: number; e: number } | null = null;
  for (const x of cl) {
    if (!cur || x.s > cur.e) {
      if (cur) total += cur.e - cur.s;
      cur = { ...x };
    } else cur.e = Math.max(cur.e, x.e);
  }
  if (cur) total += cur.e - cur.s;
  return total / 1000;
}

export function computeCharge(v: VisitInput): Charge {
  const actualSeconds = Math.max(0, (v.end - v.start) / 1000);
  const actualMinutes = ceilMinutes(actualSeconds);
  const t = v.tariff;
  const seatPerMin = t.seat / 60;
  const devicePerMin = Math.max(0, t.device - t.seat) / 60;
  const roomPerMin = t.room / 60;
  if (v.kind === 'room') {
    const billed = billedMinutes(actualSeconds, t.roomMinMinutes);
    const roomAmount = (billed * t.room) / 60;
    return { actualSeconds, actualMinutes, billed, seatMinutes: 0, deviceMinutes: 0, roomMinutes: billed, fullDevice: false, seatPerMin, devicePerMin, roomPerMin, gross: roomAmount, seatAmount: 0, deviceAmount: 0, roomAmount };
  }
  const billed = billedMinutes(actualSeconds, t.minMinutes);
  const devSec = deviceSeconds(v.device || [], v.start, v.end);
  const fullDevice = devSec > 0 && devSec >= actualSeconds - 0.5;
  // الزيارة كلها بالجهاز: الحد الأدنى على سعر الجهاز الشامل؛ الجزئي: الفرق على دقائق الجهاز الفعلية فقط
  const deviceMinutes = fullDevice ? billed : ceilMinutes(devSec);
  const seatAmount = (billed * t.seat) / 60;
  const deviceAmount = (deviceMinutes * Math.max(0, t.device - t.seat)) / 60;
  return { actualSeconds, actualMinutes, billed, seatMinutes: billed, deviceMinutes, roomMinutes: 0, fullDevice, seatPerMin, devicePerMin, roomPerMin, gross: seatAmount + deviceAmount, seatAmount, deviceAmount, roomAmount: 0 };
}

/** دقة العملة */
export const decimalsOf = (currency: string) => (currency === 'YER' ? 0 : 2);
export const roundTo = (n: number, d: number) => {
  const f = 10 ** d;
  return Math.round((n + Number.EPSILON) * f) / f;
};

/* ===================== التغطيات ===================== */

export interface MinuteLot {
  id: string;
  minutes: number;
  /** للدقائق المدفوعة: القيمة لكل دقيقة (سعر الباقة ÷ دقائقها) */
  perMinute?: number;
  currency?: string;
  /** للهدايا: تاريخ الانتهاء (ISO) أو فارغ */
  expiresAt?: string;
}

export interface SubscriptionCover {
  id: string;
  /** الدقائق المتبقية؛ null = غير محدود ضمن الدوام */
  minutesLeft: number | null;
  coversSeat: boolean;
  coversDevice: boolean;
  coversRoom: boolean;
}

export interface CoverageInput {
  charge: Charge;
  currency: string;
  subscription?: SubscriptionCover | null;
  gifts?: MinuteLot[];
  paidMinutes?: MinuteLot[];
  /** رصيد المحفظة المالي بنفس العملة */
  wallet?: number;
  /** المقبوض الآن */
  paidNow?: number;
  /** خصم مبلغ على الزيارة (بإذن) */
  discount?: number;
  /** لحظة التسوية (لاستبعاد الهدايا المنتهية) */
  atISO: string;
  /** استخدام الدقائق/المحفظة (يمكن للعميل رفض استخدام رصيده) */
  useGifts?: boolean;
  usePaidMinutes?: boolean;
  useWallet?: boolean;
}

export interface Settlement {
  currency: string;
  gross: number;
  /** دقائق المقعد التي غطاها الاشتراك / الهدايا / الدقائق المدفوعة */
  subSeat: number;
  subDevice: number;
  subRoom: number;
  giftUsed: { id: string; minutes: number }[];
  paidUsed: { id: string; minutes: number; value: number }[];
  /** قيمة تغطية الاشتراك (لأغراض العرض) */
  subValue: number;
  giftValue: number;
  paidMinutesValue: number;
  discount: number;
  /** المطلوب مالا بعد التغطيات والخصم (مقرّب مرة واحدة) */
  moneyDue: number;
  fromWallet: number;
  paidNow: number;
  /** المتبقي ذمة على العميل */
  debt: number;
  /** الإيراد المعترف به: الدقائق المدفوعة + المال (لا الاشتراك ولا الهدايا) */
  revenue: number;
  /** نصيب المقعد من المال المطلوب (لحساب المكافأة) */
  seatMoneyShare: number;
  /** دقائق المقعد المؤهلة للمكافأة فورا (مدفوعة) والمعلقة على السداد */
  eligibleNow: number;
  eligiblePending: number;
  /** دقائق المقعد المغطاة بالمال (الأساس لتوزيع الأهلية على السداد) */
  seatMoneyMinutes: number;
}

/**
 * ترتيب التسوية: الاشتراك الساري ← الهدايا الأقرب انتهاء ← الدقائق المدفوعة ← المحفظة ← المقبوض الآن ← الذمة.
 * الهدية تغطي المقعد فقط. الدقائق المدفوعة تغطي المقعد فقط. لا حد أدنى ثانٍ على الجزء غير المغطى.
 */
export function settle(c: CoverageInput): Settlement {
  const ch = c.charge;
  const dec = decimalsOf(c.currency);
  let seat = ch.seatMinutes;
  let dev = ch.deviceMinutes;
  let room = ch.roomMinutes;
  let subSeat = 0, subDevice = 0, subRoom = 0;
  const sub = c.subscription;
  if (sub) {
    let left = sub.minutesLeft === null ? Infinity : Math.max(0, sub.minutesLeft);
    if (sub.coversSeat && seat > 0) {
      subSeat = Math.min(seat, left);
      seat -= subSeat;
      if (left !== Infinity) left -= subSeat;
    }
    if (sub.coversDevice && dev > 0) {
      // فرق الجهاز يُغطى مع المقعد نفسه دون خصم دقائق إضافية إن كان الاشتراك يشمله
      subDevice = Math.min(dev, subSeat > 0 ? subSeat : Math.min(dev, left));
      dev -= subDevice;
    }
    if (sub.coversRoom && room > 0) {
      subRoom = Math.min(room, left);
      room -= subRoom;
    }
  }
  const giftUsed: Settlement['giftUsed'] = [];
  if (c.useGifts !== false && seat > 0) {
    const lots = (c.gifts || [])
      .filter((g) => g.minutes > 0 && (!g.expiresAt || g.expiresAt >= c.atISO))
      .sort((a, b) => (a.expiresAt || '9999').localeCompare(b.expiresAt || '9999'));
    for (const g of lots) {
      if (seat <= 0) break;
      const u = Math.min(seat, g.minutes);
      giftUsed.push({ id: g.id, minutes: u });
      seat -= u;
    }
  }
  const paidUsed: Settlement['paidUsed'] = [];
  if (c.usePaidMinutes !== false && seat > 0) {
    for (const p of c.paidMinutes || []) {
      if (seat <= 0) break;
      if (p.minutes <= 0 || (p.currency && p.currency !== c.currency)) continue;
      const u = Math.min(seat, p.minutes);
      paidUsed.push({ id: p.id, minutes: u, value: u * (p.perMinute || 0) });
      seat -= u;
    }
  }
  const seatMoney = seat * ch.seatPerMin;
  const devMoney = dev * ch.devicePerMin;
  const roomMoney = room * ch.roomPerMin;
  const rawMoney = seatMoney + devMoney + roomMoney;
  const discount = Math.min(Math.max(0, c.discount || 0), rawMoney);
  const moneyDue = roundTo(rawMoney - discount, dec);
  const fromWallet = c.useWallet === false ? 0 : roundTo(Math.min(Math.max(0, c.wallet || 0), moneyDue), dec);
  const paidNow = roundTo(Math.min(Math.max(0, c.paidNow || 0), moneyDue - fromWallet), dec);
  const debt = roundTo(moneyDue - fromWallet - paidNow, dec);
  const paidMinutesValue = paidUsed.reduce((s, p) => s + p.value, 0);
  const paidSeatMinutes = paidUsed.reduce((s, p) => s + p.minutes, 0);
  // نصيب المقعد من المال (بعد الخصم بالتناسب)
  const seatShare = rawMoney > 0 ? seatMoney / rawMoney : 0;
  const seatMoneyMinutes = seat; // دقائق المقعد التي تُدفع مالا
  // دقائق المقعد المدفوعة فعلا: تنقص بنسبة الخصم، وتُقسم بين المدفوع الآن والمؤجل على الذمة
  const paidFactor = rawMoney > 0 ? (rawMoney - discount) / rawMoney : 0;
  const eligibleMoneyMinutes = seatMoneyMinutes * paidFactor;
  const eligibleNow = paidSeatMinutes + (moneyDue > 0 ? (eligibleMoneyMinutes * (fromWallet + paidNow)) / moneyDue : 0);
  const eligiblePending = moneyDue > 0 ? (eligibleMoneyMinutes * debt) / moneyDue : 0;
  return {
    currency: c.currency,
    gross: roundTo(ch.gross, dec),
    subSeat,
    subDevice,
    subRoom,
    giftUsed,
    paidUsed,
    subValue: subSeat * ch.seatPerMin + subDevice * ch.devicePerMin + subRoom * ch.roomPerMin,
    giftValue: giftUsed.reduce((s, g) => s + g.minutes, 0) * ch.seatPerMin,
    paidMinutesValue,
    discount: roundTo(discount, dec),
    moneyDue,
    fromWallet,
    paidNow,
    debt,
    revenue: roundTo(paidMinutesValue + moneyDue, dec),
    seatMoneyShare: seatShare,
    eligibleNow,
    eligiblePending,
    seatMoneyMinutes,
  };
}

/* ===================== المكافآت ===================== */

/**
 * عدد المكافآت الجديدة المستحقة: (العتبات المكتملة - الممنوحة سابقا).
 * الدقائق المؤهلة تتراكم بكسورها بين الزيارات.
 */
export function rewardsDue(eligibleTotal: number, granted: number, threshold: number) {
  if (threshold <= 0) return 0;
  const done = Math.floor(eligibleTotal / threshold + 1e-9);
  return Math.max(0, done - granted);
}

/** الدقائق المتبقية نحو المكافأة التالية */
export function toNextReward(eligibleTotal: number, threshold: number) {
  if (threshold <= 0) return 0;
  const rem = eligibleTotal % threshold;
  return Math.round((threshold - rem) * 100) / 100;
}

/** الأهلية التي تُفرج عند سداد جزء من ذمة جلسة */
export function eligibleOnPayment(payment: number, sessionDebtBefore: number, pendingBefore: number) {
  if (sessionDebtBefore <= 0 || pendingBefore <= 0) return 0;
  const p = Math.min(payment, sessionDebtBefore);
  return (pendingBefore * p) / sessionDebtBefore;
}

/* ===================== الاشتراكات ===================== */

export interface Plan {
  id: string;
  name: string;
  price: number;
  currency: string;
  /** month: شهر من تاريخ البداية | days: عدد أيام */
  period: 'month' | 'days';
  days?: number;
  /** null = غير محدود ضمن الدوام */
  minutes: number | null;
  coversSeat: boolean;
  coversDevice: boolean;
  coversRoom: boolean;
  /** معالجة التجاوز: يُحاسب بالتعرفة العادية من المحفظة أو المقبوض أو الذمة */
  overage: 'tariff';
  validFrom?: string;
  validTo?: string;
  active: boolean;
  note?: string;
}

const daysInMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/**
 * نهاية الاشتراك (شامل):
 * - شهر: حتى اليوم السابق لنفس التاريخ في الشهر التالي (15 يناير ← 14 فبراير).
 *   إذا لم يوجد اليوم نفسه في الشهر التالي (31 يناير، 30 يناير في سنة غير كبيسة) ينتهي في آخر يوم من الشهر التالي.
 * - أيام: البداية + (العدد - 1).
 */
export function subscriptionEnd(start: string, period: 'month' | 'days', days = 30) {
  const [y, m, d] = start.split('-').map(Number);
  if (period === 'days') {
    const t = new Date(Date.UTC(y, m - 1, d + Math.max(1, days) - 1));
    return t.toISOString().slice(0, 10);
  }
  const ny = m === 12 ? y + 1 : y;
  const nm0 = m === 12 ? 0 : m;
  const dim = daysInMonth(ny, nm0);
  if (d > dim) return `${ny}-${String(nm0 + 1).padStart(2, '0')}-${String(dim).padStart(2, '0')}`;
  const t = new Date(Date.UTC(ny, nm0, d - 1));
  return t.toISOString().slice(0, 10);
}

/** إيراد الاشتراك المكتسب حتى تاريخ (قسط ثابت على الأيام) */
export function earnedSubscription(price: number, start: string, end: string, until: string) {
  const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
  const total = day(end) - day(start) + 1;
  const used = Math.min(total, Math.max(0, day(until) - day(start) + 1));
  return total > 0 ? (price * used) / total : 0;
}

/* ===================== الدوام ===================== */

/**
 * نهاية الوقت المحتسب: لا يتجاوز نهاية الدوام المعتمدة ليوم البداية (عند نسيان الخروج).
 * closeOverride: تمديد واضح من الإدارة لهذا اليوم.
 */
export function cappedEnd(start: number, now: number, close: string | Hours, closeOverride?: string) {
  const p = localParts(start);
  // مع جدول فترات: السقف نهاية الفترة التي بدأت فيها الجلسة
  const c = typeof close === 'string' ? closeOverride || close : periodAt(start, close, closeOverride).close;
  const closeMs = localToMs(p.date, c);
  return { end: Math.min(now, Math.max(start, closeMs)), capped: now > closeMs };
}

/** هل يُسمح ببدء جلسة/حجز الآن؟ (يُمنع أقل من ساعة قبل الإغلاق إلا بتمديد) */
type Hours = Pick<Tariff, 'open' | 'close' | 'open2' | 'close2'>;

/** فترات الدوام: الصباحية، والمسائية إن ضُبطت */
export function tariffPeriods(t: Hours) {
  const out = [{ open: t.open, close: t.close }];
  if (t.open2 && t.close2 && t.open2 >= t.close && t.close2 > t.open2) out.push({ open: t.open2, close: t.close2 });
  return out;
}

/** نص الدوام للعرض */
export const hoursText = (t: Hours, closeOverride?: string) =>
  tariffPeriods(t)
    .map((p, i, a) => `${p.open} - ${i === a.length - 1 && closeOverride && closeOverride > p.close ? closeOverride : p.close}`)
    .join(' و ');

/**
 * الفترة التي يقع فيها وقت (آخر فترة بدأت قبله) ونهايتها الفعلية.
 * التمديد closeOverride يمدّ الفترة فقط ولا يقصّرها.
 */
export function periodAt(ms: number, t: Hours, closeOverride?: string) {
  const m = localParts(ms).minutes;
  const ps = tariffPeriods(t);
  const p = [...ps].reverse().find((x) => hhmmToMin(x.open) <= m) || null;
  if (!p) return { period: null, close: ps[0].close, next: ps[0].open };
  const close = closeOverride && closeOverride > p.close ? closeOverride : p.close;
  const idx = ps.indexOf(p);
  return { period: p, close, next: ps[idx + 1]?.open || null };
}

export function canStartAt(ms: number, t: Pick<Tariff, 'open' | 'close' | 'open2' | 'close2' | 'workdays' | 'minMinutes'>, closeOverride?: string) {
  const p = localParts(ms);
  if (!t.workdays.includes(p.weekday)) return { ok: false, why: 'اليوم ليس من أيام العمل' };
  const at = periodAt(ms, t, closeOverride);
  const close = hhmmToMin(at.close);
  if (!at.period) return { ok: false, why: `الدوام يبدأ ${t.open}` };
  if (p.minutes >= close) return { ok: false, why: at.next ? `انتهت الفترة. الفترة التالية تبدأ ${at.next}` : 'انتهى الدوام' };
  if (close - p.minutes < t.minMinutes) return { ok: false, why: `باقي على الإغلاق أقل من ${t.minMinutes} دقيقة. يلزم تمديد من الإدارة` };
  return { ok: true, why: '' };
}

/** فترات حجز القاعة بخانات 5 دقائق (للقفل الذري ومنع التداخل) */
export function roomSlots(start: number, end: number, step = 5) {
  const out: string[] = [];
  const s = Math.floor(start / 60000 / step) * step;
  const e = Math.ceil(end / 60000 / step) * step;
  for (let m = s; m < e; m += step) out.push(String(m));
  return out;
}

export const fmtMinutes = (m: number) => {
  const mm = Math.round(m);
  const h = Math.floor(mm / 60);
  const r = mm % 60;
  return h ? `${h} س${r ? ` ${r} د` : ''}` : `${r} د`;
};
