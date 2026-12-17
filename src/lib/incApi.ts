/**
 * حاضنة الأعمال — طبقة البيانات.
 * - الوقت من الخادم (serverTimestamp والقواعد تشترط request.time) لا من عداد المتصفح.
 * - أقفال ذرية بالمعاملات: المقعد، الجهاز، الشخص (جلسة فردية واحدة)، وخانات القاعة.
 * - الخروج بمرحلتين: تسجيل وقت الخروج من الخادم ثم معاينة ثم تأكيد بمعرف عملية فريد (لا خروج/طباعة مرتين).
 * - كل الأثر المالي قيود معلقة (مسودات) للمحاسب، والإيصال يصدر فقط للمقبوض فعلا.
 */
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { nowISO } from './format';
import { ACC, cashAccountFor, makeEntry, simpleLines } from './finance';
import {
  spacesOf,
  spaceById,
  spaceSeatIds,
  seatSpace,
  hallLockKey,
  hallTariff,
  cappedEnd,
  canStartAt,
  hoursText,
  tariffPeriods,
  computeCharge,
  decimalsOf,
  localParts,
  localToMs,
  rewardsDue,
  roomSlots,
  roundTo,
  settle,
  subscriptionEnd,
  type Charge,
  type Interval,
  type MinuteLot,
  type Plan,
  type Settlement,
  type Tariff,
} from './incubator';
import type { Course, Customer, Settings } from './types';
import { markDirty } from './session';
import { logged } from './audit';

type Me = { id: string; name: string };
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-5);
const clean = <T,>(o: T) => JSON.parse(JSON.stringify(o)) as T;
export const tsMs = (t?: Timestamp | null | { toMillis?: () => number }) => (t && typeof (t as any).toMillis === 'function' ? (t as any).toMillis() : 0);

/* ===================== الأنواع ===================== */

export interface IncMember {
  id: string;
  customerId: string;
  name: string;
  memberNo: number;
  qrToken: string;
  active: boolean;
  createdAt: string;
  by: string;
}

export interface IncWallet {
  id: string; // = customerId
  name: string;
  balances: Record<string, number>;
  paidLots: MinuteLot[];
  gifts: MinuteLot[];
  /** إجمالي دقائق المقعد المؤهلة للمكافأة (تراكمي، بالكسور) */
  eligible: number;
  rewardsGranted: number;
  updatedAt: string;
}

export interface IncSub {
  id: string;
  customerId: string;
  customerName: string;
  planId: string;
  planName: string;
  price: number;
  currency: string;
  start: string;
  end: string;
  minutes: number | null;
  minutesLeft: number | null;
  coversSeat: boolean;
  coversDevice: boolean;
  coversRoom: boolean;
  status: 'active' | 'paused' | 'ended';
  recognized: number;
  entryId?: string;
  by: string;
  createdAt: string;
}

export interface IncSession {
  id: string;
  kind: 'seat' | 'room';
  customerId: string;
  customerName: string;
  seat?: string;
  /** الجهاز الحالي (للمقعد) */
  device?: string | null;
  deviceOnAt?: Timestamp | null;
  /** فترات الجهاز المنتهية (ملي ثانية من وقت الخادم) */
  deviceIntervals: (Interval & { device: string })[];
  bookingId?: string;
  /** القاعة المستأجرة (جلسات القاعة) */
  spaceId?: string;
  spaceName?: string;
  startAt: Timestamp;
  endAt?: Timestamp;
  status: 'open' | 'closing' | 'closed';
  tariff: Tariff;
  date: string;
  /** وُسمت لنسيان الخروج (الوقت متوقف عند الإغلاق) */
  capped?: boolean;
  timeEdits?: { by: string; at: string; reason: string; before: number; after: number }[];
  /** عند الإغلاق */
  exitOpId?: string;
  voucherNo?: number;
  charge?: Charge;
  settlement?: Settlement;
  paidMethod?: string;
  receiptEntryId?: string;
  journalEntryId?: string;
  debt?: number;
  debtPaid?: number;
  debtPayments?: { amount: number; method: string; at: string; by: string; entryId: string; no?: number }[];
  eligiblePending?: number;
  rewardsGiven?: number;
  closedBy?: string;
  closedAt?: string;
  discountReason?: string;
  openedBy: string;
  createdAt: string;
}

export interface IncBooking {
  id: string;
  customerId: string;
  customerName: string;
  date: string;
  start: string;
  end: string;
  people?: number;
  status: 'booked' | 'active' | 'closed' | 'cancelled';
  slots: string[];
  tariff: Tariff;
  spaceId?: string;
  spaceName?: string;
  sessionId?: string;
  notes?: string;
  by: string;
  createdAt: string;
}

/** كل مقاعد الحاضنة في القاعات المفعلة */
export const seatIds = (t: Partial<Tariff>) => spacesOf(t).filter((x) => x.active).flatMap(spaceSeatIds);
export const seatLabel = (id?: string, t?: Partial<Tariff>) => {
  const m = /^(?:([A-Za-z0-9]+):)?T(\d+)-S(\d+)$/.exec(id || '');
  if (!m) return id || '';
  const sp = t ? spaceById(t, m[1] || 'A') : undefined;
  return `${sp ? sp.name + ' · ' : m[1] ? `قاعة ${m[1]} · ` : ''}طاولة ${m[2]} · مقعد ${m[3]}`;
};
export const hallName = (t: Partial<Tariff>, id?: string) => spaceById(t, id)?.name || 'القاعة';

/* ===================== التعرفة والخطط (الإدارة) ===================== */

async function saveTariff_(me: Me, t: Omit<Tariff, 'id'>) {
  if (!t.effectiveFrom) throw new Error('حدد تاريخ السريان');
  const ref = doc(collection(db, 'inc_tariffs'));
  const { id: _old, ...rest } = t as Omit<Tariff, 'id'> & { id?: string };
  void _old;
  await setDoc(ref, clean({ ...rest, createdBy: me.name, createdAt: nowISO() }));
  markDirty();
  return ref.id;
}

async function confirmSeatPrice_(me: Me, id: string) {
  await updateDoc(doc(db, 'inc_tariffs', id), { seatConfirmed: true, seatConfirmedBy: me.name, seatConfirmedAt: nowISO() });
  markDirty();
}

async function savePlan_(me: Me, p: Omit<Plan, 'id'> & { id?: string; kind: 'subscription' | 'package' }) {
  if (!(p.price > 0)) throw new Error('حدد سعر الخطة');
  if (p.kind === 'package' && !(Number(p.minutes) > 0)) throw new Error('حدد دقائق الباقة');
  const ref = p.id ? doc(db, 'inc_plans', p.id) : doc(collection(db, 'inc_plans'));
  await setDoc(ref, clean({ ...p, id: undefined, updatedBy: me.name, updatedAt: nowISO() }));
  markDirty();
}

async function setDayClose_(me: Me, date: string, closeOverride: string, reason: string) {
  if (!reason.trim()) throw new Error('سبب التمديد إلزامي');
  await setDoc(doc(db, 'inc_days', date), { closeOverride, reason, by: me.name, at: nowISO() });
}

/* ===================== العضوية والبطاقة ===================== */

function randomToken() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** محتوى رمز QR: رمز عشوائي فقط بلا بيانات العميل أو الرصيد */
export const qrContent = (token: string) => `INTAI-M:${token}`;
export const tokenFromQr = (text: string) => (/^INTAI-M:([0-9a-f]{32})$/.exec(text.trim()) || [])[1] || '';

async function createMember_(me: Me, c: Customer) {
  const ex = await getDocs(query(collection(db, 'inc_members'), where('customerId', '==', c.id)));
  if (!ex.empty) throw new Error('لهذا العميل عضوية مسبقا');
  const token = randomToken();
  const ref = doc(collection(db, 'inc_members'));
  await runTransaction(db, async (tx) => {
    const cRef = doc(db, 'counters', 'inc');
    const cs = await tx.get(cRef);
    const no = cs.exists() ? Number(cs.data().member || 1) : 1;
    tx.set(cRef, { ...(cs.exists() ? cs.data() : { voucher: 1 }), member: no + 1 });
    tx.set(ref, { customerId: c.id, name: c.name, memberNo: no, qrToken: token, active: true, createdAt: nowISO(), by: me.name });
    tx.set(doc(db, 'inc_qr', token), { memberId: ref.id, customerId: c.id, active: true });
  });
  markDirty();
  return ref.id;
}

/** إلغاء الرمز الحالي واستبداله برمز جديد (البطاقة القديمة لا تعمل بعدها) */
async function replaceQr_(me: Me, m: IncMember) {
  const token = randomToken();
  const b = writeBatch(db);
  b.update(doc(db, 'inc_qr', m.qrToken), { active: false, revokedBy: me.name, revokedAt: nowISO() });
  b.set(doc(db, 'inc_qr', token), { memberId: m.id, customerId: m.customerId, active: true });
  b.update(doc(db, 'inc_members', m.id), { qrToken: token });
  await b.commit();
}

async function setMemberActive_(m: IncMember, active: boolean) {
  const b = writeBatch(db);
  b.update(doc(db, 'inc_members', m.id), { active });
  b.update(doc(db, 'inc_qr', m.qrToken), { active });
  await b.commit();
}

/** قراءة رمز ممسوح: يعيد معرف العميل فقط (لا يغير رصيدا ولا ينهي جلسة) */
export async function resolveQr(text: string) {
  const token = tokenFromQr(text);
  if (!token) throw new Error('رمز غير صالح');
  const s = await getDoc(doc(db, 'inc_qr', token));
  if (!s.exists() || !s.data().active) throw new Error('البطاقة ملغاة أو غير معروفة');
  return s.data().customerId as string;
}

/* ===================== المحفظة والحركات ===================== */

const emptyWallet = (customerId: string, name: string): IncWallet => ({ id: customerId, name, balances: {}, paidLots: [], gifts: [], eligible: 0, rewardsGranted: 0, updatedAt: nowISO() });

async function nextReceiptNo(tx: any) {
  const cRef = doc(db, 'counters', 'fin');
  const c = await tx.get(cRef);
  if (!c.exists()) return { no: undefined as number | undefined, apply: () => {} };
  const no = c.data().receipt as number;
  return { no, apply: () => tx.update(cRef, { receipt: no + 1 }) };
}

/** شحن رصيد مالي (دفعة مقدمة): سند قبض معلق Dr الصندوق / Cr أرصدة عملاء الحاضنة */
async function topUpWallet_(me: Me, c: Pick<Customer, 'id' | 'name'>, amount: number, currency: string, method: string, settings: Settings, opId = rid()) {
  if (!(amount > 0)) throw new Error('المبلغ غير صحيح');
  const moveRef = doc(db, 'inc_moves', `topup_${opId}`);
  const entryId = `inc_topup_${opId}`;
  await runTransaction(db, async (tx) => {
    const wRef = doc(db, 'inc_wallets', c.id);
    const [w, mv] = await Promise.all([tx.get(wRef), tx.get(moveRef)]);
    if (mv.exists()) return; // نقرة مكررة
    const r = await nextReceiptNo(tx);
    const wal = w.exists() ? (w.data() as IncWallet) : emptyWallet(c.id, c.name);
    const before = wal.balances[currency] || 0;
    const after = roundTo(before + amount, decimalsOf(currency));
    const cash = cashAccountFor(method, settings);
    r.apply();
    tx.set(wRef, { ...wal, balances: { ...wal.balances, [currency]: after }, updatedAt: nowISO() });
    tx.set(moveRef, { customerId: c.id, type: 'topup', amount, currency, before, after, method, entryId, receiptNo: r.no ?? null, by: me.name, at: nowISO() });
    tx.set(
      doc(db, 'fin_entries', entryId),
      makeEntry({ type: 'receipt', number: r.no, date: nowISO().slice(0, 10), lines: simpleLines('in', cash, ACC.incWallet, amount, currency, {}, nowISO().slice(0, 10)), cashAccount: cash, person: c.name, notes: 'شحن رصيد حاضنة الأعمال', source: 'incubator', status: 'draft', by: me.name, method, links: { customerId: c.id, incMoveId: moveRef.id } })
    );
  });
  markDirty();
}

/** شراء باقة دقائق مدفوعة من خطط الإدارة */
async function buyPackage_(me: Me, c: Pick<Customer, 'id' | 'name'>, plan: Plan & { kind?: string }, method: string, settings: Settings, opId = rid()) {
  if (!plan.minutes || !(plan.price > 0)) throw new Error('باقة غير صالحة');
  const moveRef = doc(db, 'inc_moves', `pkg_${opId}`);
  const entryId = `inc_pkg_${opId}`;
  await runTransaction(db, async (tx) => {
    const wRef = doc(db, 'inc_wallets', c.id);
    const [w, mv] = await Promise.all([tx.get(wRef), tx.get(moveRef)]);
    if (mv.exists()) return;
    const r = await nextReceiptNo(tx);
    const wal = w.exists() ? (w.data() as IncWallet) : emptyWallet(c.id, c.name);
    const lot: MinuteLot = { id: moveRef.id, minutes: plan.minutes!, perMinute: plan.price / plan.minutes!, currency: plan.currency };
    const cash = cashAccountFor(method, settings);
    r.apply();
    tx.set(wRef, { ...wal, paidLots: [...wal.paidLots, lot], updatedAt: nowISO() });
    tx.set(moveRef, { customerId: c.id, type: 'package', amount: plan.price, minutes: plan.minutes, currency: plan.currency, planName: plan.name, method, entryId, receiptNo: r.no ?? null, by: me.name, at: nowISO() });
    tx.set(
      doc(db, 'fin_entries', entryId),
      makeEntry({ type: 'receipt', number: r.no, date: nowISO().slice(0, 10), lines: simpleLines('in', cash, ACC.incPackages, plan.price, plan.currency, {}, nowISO().slice(0, 10)), cashAccount: cash, person: c.name, notes: `باقة دقائق: ${plan.name} (${plan.minutes} دقيقة)`, source: 'incubator', status: 'draft', by: me.name, method, links: { customerId: c.id, incMoveId: moveRef.id } })
    );
  });
  markDirty();
}

/** اشتراك شهري من خطة الإدارة (لا تجديد آلي) */
async function sellSubscription_(me: Me, c: Pick<Customer, 'id' | 'name'>, plan: Plan, start: string, method: string, settings: Settings, opId = rid()) {
  const ref = doc(db, 'inc_subs', `sub_${opId}`);
  const entryId = `inc_sub_${opId}`;
  const end = subscriptionEnd(start, plan.period, plan.days || 30);
  await runTransaction(db, async (tx) => {
    if ((await tx.get(ref)).exists()) return;
    const r = await nextReceiptNo(tx);
    const cash = cashAccountFor(method, settings);
    r.apply();
    const sub: Omit<IncSub, 'id'> = {
      customerId: c.id,
      customerName: c.name,
      planId: plan.id,
      planName: plan.name,
      price: plan.price,
      currency: plan.currency,
      start,
      end,
      minutes: plan.minutes,
      minutesLeft: plan.minutes,
      coversSeat: plan.coversSeat,
      coversDevice: plan.coversDevice,
      coversRoom: plan.coversRoom,
      status: 'active',
      recognized: 0,
      entryId,
      by: me.name,
      createdAt: nowISO(),
    };
    tx.set(ref, clean(sub));
    tx.set(
      doc(db, 'fin_entries', entryId),
      makeEntry({ type: 'receipt', number: r.no, date: nowISO().slice(0, 10), lines: simpleLines('in', cash, ACC.incSubs, plan.price, plan.currency, {}, nowISO().slice(0, 10)), cashAccount: cash, person: c.name, notes: `اشتراك ${plan.name} من ${start} إلى ${end}`, source: 'incubator', status: 'draft', by: me.name, method, links: { customerId: c.id } })
    );
  });
  markDirty();
  return end;
}

async function setSubStatus_(id: string, status: IncSub['status']) {
  await updateDoc(doc(db, 'inc_subs', id), { status });
}

/* ===================== الجلسات ===================== */

/**
 * بدء جلسة مقعد: قفل ذري للمقعد والجهاز والشخص في معاملة واحدة.
 * التعرفة تُثبت لحظة البداية. وقت البداية من الخادم.
 */
async function startSeatSession_(
  me: Me,
  c: Pick<Customer, 'id' | 'name'>,
  seat: string,
  device: string | null,
  tariff: Tariff,
  closeOverride?: string
) {
  if (!tariff.seatConfirmed) throw new Error('سعر المقعد لم تؤكده الإدارة بعد. لا يمكن التشغيل.');
  const now = Date.now();
  const ok = canStartAt(now, tariff, closeOverride);
  if (!ok.ok) throw new Error(ok.why);
  const ref = doc(collection(db, 'inc_sessions'));
  await runTransaction(db, async (tx) => {
    const seatLock = doc(db, 'inc_locks', `seat_${seat}`);
    const personLock = doc(db, 'inc_locks', `person_${c.id}`);
    const devLock = device ? doc(db, 'inc_locks', `dev_${device}`) : null;
    const [s, p, d] = await Promise.all([tx.get(seatLock), tx.get(personLock), devLock ? tx.get(devLock) : Promise.resolve(null)]);
    if (s.exists()) throw new Error('المقعد مشغول. حدّث اللوحة واختر مقعدا آخر.');
    if (p.exists()) throw new Error('للعميل جلسة فردية مفتوحة بالفعل.');
    if (d?.exists()) throw new Error('الجهاز مستخدم حاليا.');
    const hall = await tx.get(doc(db, 'inc_locks', hallLockKey(seatSpace(seat), roomSlots(now, now + 60_000)[0])));
    if (hall.exists()) throw new Error('هذه القاعة مستأجرة كاملة الآن؛ اختر مقعدا في قاعة أخرى.');
    tx.set(seatLock, { sessionId: ref.id, customerId: c.id, at: serverTimestamp() });
    tx.set(personLock, { sessionId: ref.id, customerId: c.id, at: serverTimestamp() });
    if (devLock) tx.set(devLock, { sessionId: ref.id, customerId: c.id, at: serverTimestamp() });
    tx.set(ref, {
      kind: 'seat',
      customerId: c.id,
      customerName: c.name,
      seat,
      device: device || null,
      deviceOnAt: device ? serverTimestamp() : null,
      deviceIntervals: [],
      startAt: serverTimestamp(),
      status: 'open',
      tariff: clean(tariff),
      date: localParts(now).date,
      openedBy: me.name,
      createdAt: nowISO(),
    });
  });
  markDirty();
  return ref.id;
}

/** تشغيل/إيقاف/تبديل جهاز الأكاديمية أثناء الجلسة (فترات بوقت الخادم) */
async function setSessionDevice_(sessionId: string, device: string | null) {
  // المرحلة 1: إغلاق الفترة الحالية بوقت الخادم
  const ref = doc(db, 'inc_sessions', sessionId);
  const cur = (await getDocFromServer(ref)).data() as IncSession;
  if (cur.status !== 'open') throw new Error('الجلسة ليست مفتوحة');
  if ((cur.device || null) === (device || null)) return;
  if (cur.device) {
    await updateDoc(ref, { deviceOffAt: serverTimestamp() });
    const after = (await getDocFromServer(ref)).data() as any;
    const iv = { device: cur.device, start: tsMs(after.deviceOnAt), end: tsMs(after.deviceOffAt) };
    await runTransaction(db, async (tx) => {
      const s = (await tx.get(ref)).data() as IncSession;
      tx.update(ref, { deviceIntervals: [...(s.deviceIntervals || []), iv], device: null, deviceOnAt: null, deviceOffAt: deleteField() });
      tx.delete(doc(db, 'inc_locks', `dev_${cur.device}`));
    });
  }
  if (device) {
    await runTransaction(db, async (tx) => {
      const lock = doc(db, 'inc_locks', `dev_${device}`);
      if ((await tx.get(lock)).exists()) throw new Error('الجهاز مستخدم حاليا.');
      tx.set(lock, { sessionId, customerId: cur.customerId, at: serverTimestamp() });
      tx.update(ref, { device, deviceOnAt: serverTimestamp() });
    });
  }
  markDirty();
}

/** نقل المقعد مع استمرار نفس الجلسة */
async function moveSeat_(sessionId: string, to: string) {
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'inc_sessions', sessionId);
    const s = (await tx.get(ref)).data() as IncSession;
    const lock = doc(db, 'inc_locks', `seat_${to}`);
    if ((await tx.get(lock)).exists()) throw new Error('المقعد الجديد مشغول');
    tx.set(lock, { sessionId, customerId: s.customerId, at: serverTimestamp() });
    tx.delete(doc(db, 'inc_locks', `seat_${s.seat}`));
    tx.update(ref, { seat: to });
  });
}

/** تعديل وقت (البداية) بسبب وفاعل — للإدارة */
async function editStartTime_(me: Me, s: IncSession, newStartMs: number, reason: string) {
  if (!reason.trim()) throw new Error('السبب إلزامي');
  const { Timestamp } = await import('firebase/firestore');
  await updateDoc(doc(db, 'inc_sessions', s.id), {
    startAt: Timestamp.fromMillis(newStartMs),
    timeEdits: [...(s.timeEdits || []), { by: me.name, at: nowISO(), reason, before: tsMs(s.startAt), after: newStartMs }],
  });
}

/** المرحلة 1 للخروج: تسجيل وقت الخروج من الخادم (يُغلق فترة الجهاز إن وُجدت) */
async function requestExit_(sessionId: string) {
  const ref = doc(db, 'inc_sessions', sessionId);
  const cur = (await getDocFromServer(ref)).data() as IncSession;
  if (cur.status === 'closed') return cur;
  if (cur.status === 'open') await updateDoc(ref, { status: 'closing', endAt: serverTimestamp() });
  return { id: sessionId, ...((await getDocFromServer(ref)).data() as Omit<IncSession, 'id'>) } as IncSession;
}

async function cancelExit_(sessionId: string) {
  await updateDoc(doc(db, 'inc_sessions', sessionId), { status: 'open', endAt: deleteField() });
}

/** يبني مدخلات الحساب من الجلسة (مع سقف نهاية الدوام عند نسيان الخروج) */
export function sessionCharge(s: IncSession, closeOverride?: string, nowMs?: number) {
  const start = tsMs(s.startAt);
  const rawEnd = s.endAt ? tsMs(s.endAt) : nowMs || Date.now();
  const cap = cappedEnd(start, rawEnd, s.tariff, closeOverride);
  const intervals: Interval[] = [...(s.deviceIntervals || [])];
  if (s.device && s.deviceOnAt) intervals.push({ start: tsMs(s.deviceOnAt), end: cap.end });
  const charge = computeCharge({ kind: s.kind, start, end: cap.end, device: intervals, tariff: s.tariff });
  return { charge, capped: cap.capped, start, end: cap.end };
}

export interface ExitOptions {
  paidNow: number;
  method: string;
  discount?: number;
  discountReason?: string;
  useSubscription: boolean;
  useGifts: boolean;
  usePaidMinutes: boolean;
  useWallet: boolean;
  opId: string;
}

/** حالة التغطيات الحالية للعميل (للمعاينة) */
export async function coverageFor(customerId: string, atISO: string) {
  const [w, subs] = await Promise.all([
    getDoc(doc(db, 'inc_wallets', customerId)),
    getDocs(query(collection(db, 'inc_subs'), where('customerId', '==', customerId), where('status', '==', 'active'))),
  ]);
  const wallet = w.exists() ? ({ id: w.id, ...w.data() } as IncWallet) : null;
  const d = atISO.slice(0, 10);
  const sub = subs.docs.map((x) => ({ id: x.id, ...(x.data() as Omit<IncSub, 'id'>) })).find((x) => x.start <= d && x.end >= d && (x.minutesLeft === null || x.minutesLeft > 0)) || null;
  return { wallet, sub };
}

export function previewSettlement(s: IncSession, cov: Awaited<ReturnType<typeof coverageFor>>, o: Omit<ExitOptions, 'opId' | 'method'>, closeOverride?: string) {
  const { charge, capped, end } = sessionCharge(s, closeOverride);
  const atISO = new Date(end).toISOString();
  const cur = s.tariff.currency;
  const st = settle({
    charge,
    currency: cur,
    subscription: o.useSubscription && cov.sub ? { id: cov.sub.id, minutesLeft: cov.sub.minutesLeft, coversSeat: cov.sub.coversSeat && s.kind === 'seat', coversDevice: cov.sub.coversDevice, coversRoom: cov.sub.coversRoom } : null,
    gifts: s.kind === 'seat' ? cov.wallet?.gifts || [] : [],
    paidMinutes: s.kind === 'seat' ? (cov.wallet?.paidLots || []).filter((l) => !l.currency || l.currency === cur) : [],
    wallet: cov.wallet?.balances[cur] || 0,
    paidNow: o.paidNow,
    discount: o.discount || 0,
    atISO,
    useGifts: o.useGifts,
    usePaidMinutes: o.usePaidMinutes,
    useWallet: o.useWallet,
  });
  return { charge, capped, st };
}

/**
 * المرحلة 2: تأكيد الخروج ذريا. opId يمنع التكرار (نقرتان/جهازان): إن أُغلقت الجلسة يعاد نفس الإشعار.
 * يُحدث: الجلسة (لقطة التسوية ورقم الإشعار)، المحفظة (خصم الرصيد والدقائق، الأهلية، المكافآت)،
 * الاشتراك (الدقائق المتبقية)، الحركات، ويُنشئ قيودا معلقة: سند قبض للمقبوض فقط + قيد يومية للباقي.
 */
async function confirmExit_(me: Me, sessionId: string, o: ExitOptions, settings: Settings, closeOverride?: string) {
  if ((o.discount || 0) > 0 && !o.discountReason?.trim()) throw new Error('سبب الخصم إلزامي');
  const ref = doc(db, 'inc_sessions', sessionId);
  const res = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const s = { id: sessionId, ...(snap.data() as Omit<IncSession, 'id'>) } as IncSession;
    if (s.status === 'closed') return { voucherNo: s.voucherNo!, already: true };
    if (s.status !== 'closing' || !s.endAt) throw new Error('سجّل وقت الخروج أولا');
    const wRef = doc(db, 'inc_wallets', s.customerId);
    const cRef = doc(db, 'counters', 'inc');
    const finRef = doc(db, 'counters', 'fin');
    const subsQ = await getDocs(query(collection(db, 'inc_subs'), where('customerId', '==', s.customerId), where('status', '==', 'active')));
    const [w, c, fin] = await Promise.all([tx.get(wRef), tx.get(cRef), tx.get(finRef)]);
    const subDocs = await Promise.all(subsQ.docs.map((d) => tx.get(d.ref)));
    const wallet = w.exists() ? ({ id: w.id, ...w.data() } as IncWallet) : emptyWallet(s.customerId, s.customerName);
    const endMs = tsMs(s.endAt);
    const d = localParts(endMs).date;
    const sub = subDocs.map((x) => ({ id: x.id, ...(x.data() as Omit<IncSub, 'id'>) })).find((x) => x.status === 'active' && x.start <= d && x.end >= d && (x.minutesLeft === null || x.minutesLeft > 0)) || null;
    const { charge, capped, st } = previewSettlement(s, { wallet, sub }, o, closeOverride);
    const cur = s.tariff.currency;
    const dec = decimalsOf(cur);

    // رقم الإشعار
    const counters = c.exists() ? c.data() : { voucher: 1, member: 1 };
    const voucherNo = Number(counters.voucher || 1);
    tx.set(cRef, { ...counters, voucher: voucherNo + 1 });

    // المحفظة: الرصيد والدقائق والأهلية والمكافآت
    const giftMap = new Map(st.giftUsed.map((g) => [g.id, g.minutes]));
    const paidMap = new Map(st.paidUsed.map((g) => [g.id, g.minutes]));
    const gifts = wallet.gifts.map((g) => ({ ...g, minutes: roundTo(g.minutes - (giftMap.get(g.id) || 0), 4) })).filter((g) => g.minutes > 0.0001);
    const paidLots = wallet.paidLots.map((g) => ({ ...g, minutes: roundTo(g.minutes - (paidMap.get(g.id) || 0), 4) })).filter((g) => g.minutes > 0.0001);
    const balBefore = wallet.balances[cur] || 0;
    const balAfter = roundTo(balBefore - st.fromWallet, dec);
    if (balAfter < 0) throw new Error('الرصيد لا يكفي');
    let eligible = roundTo((wallet.eligible || 0) + st.eligibleNow, 6);
    const t = s.tariff;
    const due = rewardsDue(eligible, wallet.rewardsGranted || 0, t.rewardThreshold);
    const newGifts: MinuteLot[] = [];
    for (let i = 0; i < due; i++) {
      const gid = `gift_${sessionId}_${i}`;
      const exp = t.rewardValidDays ? new Date(endMs + t.rewardValidDays * 86400000).toISOString().slice(0, 10) : undefined;
      newGifts.push(clean({ id: gid, minutes: t.rewardMinutes, expiresAt: exp }));
      tx.set(doc(db, 'inc_moves', gid), { customerId: s.customerId, type: 'gift', minutes: t.rewardMinutes, sessionId, threshold: t.rewardThreshold, eligibleAt: eligible, by: me.name, at: nowISO() });
    }
    tx.set(wRef, {
      ...wallet,
      name: s.customerName,
      balances: { ...wallet.balances, [cur]: balAfter },
      gifts: [...gifts, ...newGifts],
      paidLots,
      eligible,
      rewardsGranted: (wallet.rewardsGranted || 0) + due,
      updatedAt: nowISO(),
    });
    if (sub && st.subSeat + st.subDevice + st.subRoom > 0 && sub.minutesLeft !== null) {
      tx.update(doc(db, 'inc_subs', sub.id), { minutesLeft: Math.max(0, roundTo(sub.minutesLeft - Math.max(st.subSeat, st.subRoom), 4)) });
    }
    tx.set(doc(db, 'inc_moves', `use_${sessionId}`), clean({ customerId: s.customerId, type: 'use', sessionId, voucherNo, currency: cur, walletBefore: balBefore, walletAfter: balAfter, fromWallet: st.fromWallet, gifts: st.giftUsed, paid: st.paidUsed, subscription: sub ? { id: sub.id, seat: st.subSeat, device: st.subDevice, room: st.subRoom } : null, paidNow: st.paidNow, debt: st.debt, by: me.name, at: nowISO() }));

    // القيود المعلقة
    const date = d;
    const rev = s.kind === 'room' ? ACC.revRoom : ACC.revIncubator;
    let receiptEntryId: string | undefined;
    let journalEntryId: string | undefined;
    let receiptNo: number | undefined;
    if (st.paidNow > 0) {
      receiptEntryId = `inc_ses_${sessionId}_r`;
      const cash = cashAccountFor(o.method, settings);
      receiptNo = fin.exists() ? (fin.data().receipt as number) : undefined;
      if (receiptNo !== undefined) tx.update(finRef, { receipt: receiptNo + 1 });
      tx.set(doc(db, 'fin_entries', receiptEntryId), makeEntry({ type: 'receipt', number: receiptNo, date, lines: simpleLines('in', cash, rev, st.paidNow, cur, {}, date), cashAccount: cash, person: s.customerName, notes: `حاضنة الأعمال - إشعار ${voucherNo}`, source: 'incubator', status: 'draft', by: me.name, method: o.method, links: { customerId: s.customerId, sessionId } }));
    }
    const jl: { account: string; amount: number }[] = [];
    if (st.fromWallet > 0) jl.push({ account: ACC.incWallet, amount: st.fromWallet });
    if (st.paidMinutesValue > 0) jl.push({ account: ACC.incPackages, amount: roundTo(st.paidMinutesValue, dec) });
    if (st.debt > 0) jl.push({ account: ACC.incReceivable, amount: st.debt });
    if (jl.length) {
      journalEntryId = `inc_ses_${sessionId}_j`;
      const total = roundTo(jl.reduce((a, b) => a + b.amount, 0), dec);
      tx.set(
        doc(db, 'fin_entries', journalEntryId),
        makeEntry({
          type: 'journal',
          date,
          lines: [
            ...jl.map((l) => ({ account: l.account, accountName: '', currency: cur, debit: l.amount, credit: 0 })),
            { account: rev, accountName: '', currency: cur, debit: 0, credit: total },
          ],
          person: s.customerName,
          notes: `حاضنة الأعمال - إشعار ${voucherNo}: استخدام رصيد/دقائق/ذمة`,
          source: 'incubator',
          status: 'draft',
          by: me.name,
          links: { customerId: s.customerId, sessionId },
        })
      );
    }

    tx.update(ref, clean({
      status: 'closed',
      exitOpId: o.opId,
      voucherNo,
      charge,
      settlement: st,
      capped,
      paidMethod: o.method,
      receiptEntryId,
      receiptNo,
      journalEntryId,
      debt: st.debt,
      debtPaid: 0,
      debtPayments: [],
      eligiblePending: st.eligiblePending,
      rewardsGiven: due,
      discountReason: o.discountReason,
      closedBy: me.name,
      closedAt: nowISO(),
    }));
    if (s.kind === 'seat') {
      tx.delete(doc(db, 'inc_locks', `seat_${s.seat}`));
      tx.delete(doc(db, 'inc_locks', `person_${s.customerId}`));
      if (s.device) tx.delete(doc(db, 'inc_locks', `dev_${s.device}`));
    }
    if (s.bookingId) tx.update(doc(db, 'inc_bookings', s.bookingId), { status: 'closed' });
    eligible = eligible + 0;
    return { voucherNo, already: false };
  });
  markDirty();
  return res;
}

/** سداد متبقٍ لاحقا على نفس المرجع: سند قبض معلق Dr الصندوق / Cr ذمم الحاضنة، ويُفرج عن الأهلية المعلقة */
async function payLaterDebt_(me: Me, sessionId: string, amount: number, method: string, settings: Settings, opId = rid()) {
  const ref = doc(db, 'inc_sessions', sessionId);
  await runTransaction(db, async (tx) => {
    const s = { id: sessionId, ...((await tx.get(ref)).data() as Omit<IncSession, 'id'>) } as IncSession;
    const wRef = doc(db, 'inc_wallets', s.customerId);
    const finRef = doc(db, 'counters', 'fin');
    const [w, fin] = await Promise.all([tx.get(wRef), tx.get(finRef)]);
    const entryId = `inc_ses_${sessionId}_p_${opId}`;
    if ((s.debtPayments || []).some((p) => p.entryId === entryId)) return;
    const remaining = roundTo((s.debt || 0) - (s.debtPaid || 0), decimalsOf(s.tariff.currency));
    if (!(amount > 0) || amount > remaining + 1e-9) throw new Error(`المبلغ أكبر من المتبقي (${remaining})`);
    const cur = s.tariff.currency;
    const cash = cashAccountFor(method, settings);
    const no = fin.exists() ? (fin.data().receipt as number) : undefined;
    if (no !== undefined) tx.update(finRef, { receipt: no + 1 });
    const date = nowISO().slice(0, 10);
    tx.set(doc(db, 'fin_entries', entryId), makeEntry({ type: 'receipt', number: no, date, lines: simpleLines('in', cash, ACC.incReceivable, amount, cur, {}, date), cashAccount: cash, person: s.customerName, notes: `سداد متبقي حاضنة - إشعار ${s.voucherNo}`, source: 'incubator', status: 'draft', by: me.name, method, links: { customerId: s.customerId, sessionId } }));
    // الأهلية المعلقة تُفرج بنسبة السداد
    const release = remaining > 0 ? ((s.eligiblePending || 0) * amount) / remaining : 0;
    const wallet = w.exists() ? ({ id: w.id, ...w.data() } as IncWallet) : emptyWallet(s.customerId, s.customerName);
    const eligible = roundTo((wallet.eligible || 0) + release, 6);
    const due = rewardsDue(eligible, wallet.rewardsGranted || 0, s.tariff.rewardThreshold);
    const newGifts: MinuteLot[] = [];
    for (let i = 0; i < due; i++) {
      const gid = `gift_${sessionId}_p${opId}_${i}`;
      newGifts.push({ id: gid, minutes: s.tariff.rewardMinutes });
      tx.set(doc(db, 'inc_moves', gid), { customerId: s.customerId, type: 'gift', minutes: s.tariff.rewardMinutes, sessionId, by: me.name, at: nowISO() });
    }
    tx.set(wRef, { ...wallet, eligible, rewardsGranted: (wallet.rewardsGranted || 0) + due, gifts: [...wallet.gifts, ...newGifts], updatedAt: nowISO() });
    tx.update(ref, {
      debtPaid: roundTo((s.debtPaid || 0) + amount, decimalsOf(cur)),
      eligiblePending: Math.max(0, (s.eligiblePending || 0) - release),
      debtPayments: [...(s.debtPayments || []), { amount, method, at: nowISO(), by: me.name, entryId, ...(no !== undefined ? { no } : {}) }],
    });
  });
  markDirty();
}

/* ===================== القاعة ===================== */

/** تعارض الحجز مع دورات الأكاديمية التي تستخدم القاعة في نفس اليوم */
export function courseConflict(courses: Course[], date: string, start: string, end: string, spaceId = 'B') {
  return courses.find(
    (c) =>
      c.usesMeetingRoom &&
      (c.roomId || 'B') === spaceId &&
      ['open', 'running'].includes(c.status) &&
      (c.sessionDates || []).includes(date) &&
      c.startTime &&
      c.endTime &&
      c.startTime < end &&
      start < c.endTime
  );
}

async function bookRoom_(me: Me, c: Pick<Customer, 'id' | 'name'>, b: { date: string; start: string; end: string; people?: number; notes?: string; spaceId?: string }, tariff: Tariff, courses: Course[], closeOverride?: string) {
  const sp = spaceById(tariff, b.spaceId);
  if (!sp || !sp.active || !sp.rentable) throw new Error('هذه القاعة غير متاحة للاستئجار');
  if (b.end <= b.start) throw new Error('وقت النهاية قبل البداية');
  const inHours = tariffPeriods(tariff).some((p, i, a) => b.start >= p.open && b.end <= (i === a.length - 1 && closeOverride && closeOverride > p.close ? closeOverride : p.close));
  if (!inHours) throw new Error(`الحجز خارج الدوام (${hoursText(tariff, closeOverride)})`);
  if ((b.people || 0) > sp.capacity) throw new Error(`سعة ${sp.name} ${sp.capacity}`);
  const cc = courseConflict(courses, b.date, b.start, b.end, sp.id);
  if (cc) throw new Error(`${sp.name} محجوزة لدورة ${cc.name} (${cc.startTime}-${cc.endTime})`);
  const slots = roomSlots(localToMs(b.date, b.start), localToMs(b.date, b.end));
  const ref = doc(collection(db, 'inc_bookings'));
  await runTransaction(db, async (tx) => {
    const locks = await Promise.all(slots.map((x) => tx.get(doc(db, 'inc_locks', hallLockKey(sp.id, x)))));
    if (locks.some((l) => l.exists())) throw new Error(`يتداخل مع حجز آخر لـ${sp.name}`);
    slots.forEach((x) => tx.set(doc(db, 'inc_locks', hallLockKey(sp.id, x)), { bookingId: ref.id }));
    tx.set(ref, clean({ ...b, spaceId: sp.id, spaceName: sp.name, customerId: c.id, customerName: c.name, status: 'booked', slots, tariff: hallTariff(tariff, sp), by: me.name, createdAt: nowISO() }));
  });
  markDirty();
}

async function cancelBooking_(b: IncBooking, reason: string) {
  if (!reason.trim()) throw new Error('السبب إلزامي');
  const batch = writeBatch(db);
  b.slots.forEach((x) => batch.delete(doc(db, 'inc_locks', hallLockKey(b.spaceId || 'B', x))));
  batch.update(doc(db, 'inc_bookings', b.id), { status: 'cancelled', cancelReason: reason });
  await batch.commit();
}

/** بدء استخدام القاعة من الحجز (وقت البداية من الخادم، والتعرفة من تأكيد الحجز) */
async function startRoom_(me: Me, b: IncBooking) {
  const ref = doc(collection(db, 'inc_sessions'));
  await runTransaction(db, async (tx) => {
    const bs = await tx.get(doc(db, 'inc_bookings', b.id));
    if (bs.data()?.status !== 'booked') throw new Error('الحجز ليس بانتظار البدء');
    // القاعة تُستأجر كاملة: لا تبدأ ومقاعدها مشغولة
    const sp = spaceById(b.tariff, b.spaceId);
    const seats = sp ? spaceSeatIds(sp) : [];
    const busy = await Promise.all(seats.map((x) => tx.get(doc(db, 'inc_locks', `seat_${x}`))));
    const n = busy.filter((x) => x.exists()).length;
    if (n) throw new Error(`في ${sp?.name} ${n} مقعد مشغول بجلسات مفتوحة؛ أنهِها أو انقلها لقاعة أخرى أولا`);
    tx.update(bs.ref, { status: 'active', sessionId: ref.id });
    tx.set(ref, {
      kind: 'room',
      customerId: b.customerId,
      customerName: b.customerName,
      bookingId: b.id,
      spaceId: b.spaceId || 'B',
      spaceName: b.spaceName || hallName(b.tariff, b.spaceId),
      device: null,
      deviceOnAt: null,
      deviceIntervals: [],
      startAt: serverTimestamp(),
      status: 'open',
      tariff: b.tariff,
      date: b.date,
      openedBy: me.name,
      createdAt: nowISO(),
    });
  });
  markDirty();
  return ref.id;
}

/* ===================== الاعتراف بإيراد الاشتراكات ===================== */

/** قيد معلق للمحاسب: Dr اشتراكات مقبوضة مقدما / Cr إيراد الحاضنة بالقسط المكتسب حتى تاريخ */
async function recognizeSubscriptions_(me: Me, subs: IncSub[], until: string, earned: (s: IncSub) => number) {
  let n = 0;
  for (const s of subs) {
    const target = roundTo(earned(s), decimalsOf(s.currency));
    const delta = roundTo(target - (s.recognized || 0), decimalsOf(s.currency));
    if (delta <= 0) continue;
    const id = `inc_subrec_${s.id}_${until}`;
    const b = writeBatch(db);
    b.set(doc(db, 'fin_entries', id), makeEntry({ type: 'journal', date: until, lines: [{ account: ACC.incSubs, accountName: '', currency: s.currency, debit: delta, credit: 0 }, { account: ACC.revIncubator, accountName: '', currency: s.currency, debit: 0, credit: delta }], person: s.customerName, notes: `إيراد اشتراك ${s.planName} حتى ${until}`, source: 'incubator', status: 'draft', by: me.name, links: { customerId: s.customerId } }));
    b.update(doc(db, 'inc_subs', s.id), { recognized: target });
    await b.commit();
    n++;
  }
  markDirty();
  return n;
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const saveTariff = logged('incubator', 'حفظ تعرفة/إعدادات الحاضنة', saveTariff_);
export const confirmSeatPrice = logged('incubator', 'تأكيد سعر المقعد', confirmSeatPrice_);
export const savePlan = logged('incubator', 'حفظ باقة/اشتراك', savePlan_);
export const setDayClose = logged('incubator', 'تعديل إغلاق يوم', setDayClose_);
export const createMember = logged('incubator', 'تسجيل عضو حاضنة', createMember_);
export const replaceQr = logged('incubator', 'استبدال رمز QR', replaceQr_);
export const setMemberActive = logged('incubator', 'تفعيل/إيقاف عضو', setMemberActive_);
export const topUpWallet = logged('incubator', 'شحن محفظة', topUpWallet_);
export const buyPackage = logged('incubator', 'شراء باقة ساعات', buyPackage_);
export const sellSubscription = logged('incubator', 'بيع اشتراك', sellSubscription_);
export const setSubStatus = logged('incubator', 'تغيير حالة اشتراك', setSubStatus_);
export const startSeatSession = logged('incubator', 'بدء جلسة مقعد', startSeatSession_);
export const setSessionDevice = logged('incubator', 'تشغيل/إيقاف جهاز', setSessionDevice_);
export const moveSeat = logged('incubator', 'نقل مقعد', moveSeat_);
export const editStartTime = logged('incubator', 'تعديل وقت البدء', editStartTime_);
export const requestExit = logged('incubator', 'طلب خروج', requestExit_);
export const cancelExit = logged('incubator', 'إلغاء طلب خروج', cancelExit_);
export const confirmExit = logged('incubator', 'تأكيد خروج وتسوية', confirmExit_);
export const payLaterDebt = logged('incubator', 'سداد دين حاضنة', payLaterDebt_);
export const bookRoom = logged('incubator', 'حجز قاعة', bookRoom_);
export const cancelBooking = logged('incubator', 'إلغاء حجز قاعة', cancelBooking_);
export const startRoom = logged('incubator', 'بدء استخدام قاعة', startRoom_);
export const recognizeSubscriptions = logged('incubator', 'إثبات إيراد اشتراكات', recognizeSubscriptions_);
