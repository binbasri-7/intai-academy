import { describe, expect, it } from 'vitest';
import {
  billedMinutes,
  canStartAt,
  hoursText,
  cappedEnd,
  computeCharge,
  earnedSubscription,
  eligibleOnPayment,
  localToMs,
  rewardsDue,
  roomSlots,
  settle,
  subscriptionEnd,
  toNextReward,
} from '../../src/lib/incubator';

const T = { seat: 1000, device: 1500, room: 4000, minMinutes: 60, roomMinMinutes: 60 };
const at = (hhmm: string, date = '2026-12-14') => localToMs(date, hhmm);
const min = (m: number) => m * 60000;

describe('الوقت والتسعير (اختبار القبول 5)', () => {
  it('زيارة 20 دقيقة تُحسب ساعة بقيمة 1,000', () => {
    const c = computeCharge({ kind: 'seat', start: at('09:00'), end: at('09:20'), tariff: T });
    expect(c.billed).toBe(60);
    expect(c.gross).toBe(1000);
  });
  it('من 08:40 إلى 09:55 = 75 دقيقة بقيمة 1,250', () => {
    const c = computeCharge({ kind: 'seat', start: at('08:40'), end: at('09:55'), tariff: T });
    expect(c.actualMinutes).toBe(75);
    expect(c.billed).toBe(75);
    expect(Math.round(c.gross)).toBe(1250);
  });
  it('كسر الدقيقة يُرفع مرة واحدة عند النهاية', () => {
    expect(billedMinutes(75 * 60 + 1)).toBe(76);
    expect(billedMinutes(75 * 60)).toBe(75);
    expect(billedMinutes(59 * 60 + 59)).toBe(60);
  });
  it('تسعون دقيقة بجهاز الأكاديمية = 2,250، والفرق 750 إذا غطت الدقائق المدفوعة المقعد', () => {
    const s = at('09:00');
    const c = computeCharge({ kind: 'seat', start: s, end: s + min(90), device: [{ start: s, end: s + min(90) }], tariff: T });
    expect(c.fullDevice).toBe(true);
    expect(c.gross).toBe(2250);
    const r = settle({ charge: c, currency: 'YER', paidMinutes: [{ id: 'p', minutes: 500, perMinute: 900 / 60 }], atISO: '2026-12-14' });
    expect(r.moneyDue).toBe(750);
    expect(r.paidUsed[0].minutes).toBe(90);
  });
  it('قاعة 90 دقيقة = 6,000 للمجموعة', () => {
    const c = computeCharge({ kind: 'room', start: at('10:00'), end: at('11:30'), tariff: T });
    expect(c.gross).toBe(6000);
  });
  it('الاستخدام الجزئي للجهاز: المقعد على الزيارة + الفرق على دقائق الجهاز فقط، والحد الأدنى مرة واحدة', () => {
    const s = at('09:00');
    // زيارة 30 دقيقة، منها 10 دقائق بجهاز
    const c = computeCharge({ kind: 'seat', start: s, end: s + min(30), device: [{ start: s, end: s + min(10) }], tariff: T });
    expect(c.billed).toBe(60);
    expect(c.deviceMinutes).toBe(10);
    expect(c.gross).toBeCloseTo(1000 + (10 * 500) / 60, 9);
  });
  it('تبديل الجهاز وتداخل الفترات لا يفرض الفرق مرتين', () => {
    const s = at('09:00');
    const c = computeCharge({
      kind: 'seat',
      start: s,
      end: s + min(120),
      device: [
        { start: s, end: s + min(40) },
        { start: s + min(30), end: s + min(60) },
      ],
      tariff: T,
    });
    expect(c.deviceMinutes).toBe(60);
  });
});

describe('التغطيات والسداد (اختبار القبول 6)', () => {
  it('90 دقيقة = 1,500: 500 من الرصيد و600 مدفوع و400 متبقي', () => {
    const s = at('09:00');
    const c = computeCharge({ kind: 'seat', start: s, end: s + min(90), tariff: T });
    const r = settle({ charge: c, currency: 'YER', wallet: 500, paidNow: 600, atISO: '2026-12-14' });
    expect(r.moneyDue).toBe(1500);
    expect(r.fromWallet).toBe(500);
    expect(r.paidNow).toBe(600);
    expect(r.debt).toBe(400);
    expect(r.revenue).toBe(1500);
    expect(r.eligibleNow + r.eligiblePending).toBeCloseTo(90, 6);
    expect(r.eligiblePending).toBeCloseTo(24, 6);
    // سداد الذمة لاحقا يفرج عن الأهلية المعلقة كاملة دون مضاعفة
    expect(eligibleOnPayment(400, 400, r.eligiblePending)).toBeCloseTo(24, 6);
    expect(eligibleOnPayment(200, 400, r.eligiblePending)).toBeCloseTo(12, 6);
  });
  it('جلسة يغطيها الاشتراك بالكامل: صفر مستحق ولا قبض ولا إيراد', () => {
    const c = computeCharge({ kind: 'seat', start: at('09:00'), end: at('10:30'), tariff: T });
    const r = settle({ charge: c, currency: 'YER', subscription: { id: 's', minutesLeft: null, coversSeat: true, coversDevice: false, coversRoom: false }, paidNow: 1000, atISO: '2026-12-14' });
    expect(r.moneyDue).toBe(0);
    expect(r.paidNow).toBe(0);
    expect(r.revenue).toBe(0);
    expect(r.eligibleNow).toBe(0);
  });
  it('الزيارة المغطاة جزئيا لا تخضع لحد أدنى ثانٍ', () => {
    const c = computeCharge({ kind: 'seat', start: at('09:00'), end: at('09:20'), tariff: T });
    const r = settle({ charge: c, currency: 'YER', subscription: { id: 's', minutesLeft: 30, coversSeat: true, coversDevice: false, coversRoom: false }, atISO: '2026-12-14' });
    expect(r.subSeat).toBe(30);
    expect(r.moneyDue).toBe(500);
  });
  it('ترتيب التسوية: الهدايا الأقرب انتهاء أولا، والهدية تغطي المقعد فقط', () => {
    const s = at('09:00');
    const c = computeCharge({ kind: 'seat', start: s, end: s + min(60), device: [{ start: s, end: s + min(60) }], tariff: T });
    const r = settle({
      charge: c,
      currency: 'YER',
      gifts: [
        { id: 'late', minutes: 120, expiresAt: '2027-03-01' },
        { id: 'soon', minutes: 30, expiresAt: '2027-01-01' },
        { id: 'old', minutes: 100, expiresAt: '2026-12-01' },
      ],
      atISO: '2026-12-14',
    });
    expect(r.giftUsed).toEqual([
      { id: 'soon', minutes: 30 },
      { id: 'late', minutes: 30 },
    ]);
    expect(r.moneyDue).toBe(500);
    expect(r.eligibleNow).toBe(0);
  });
  it('المحفظة لا تصبح سالبة والمقبوض لا يزيد عن المطلوب', () => {
    const c = computeCharge({ kind: 'seat', start: at('09:00'), end: at('10:00'), tariff: T });
    const r = settle({ charge: c, currency: 'YER', wallet: 5000, paidNow: 300, atISO: '2026-12-14' });
    expect(r.fromWallet).toBe(1000);
    expect(r.paidNow).toBe(0);
    expect(r.debt).toBe(0);
  });
  it('الخصم يُطبق على المال المطلوب ويُنقص الأهلية بنسبته', () => {
    const c = computeCharge({ kind: 'seat', start: at('09:00'), end: at('10:00'), tariff: T });
    const r = settle({ charge: c, currency: 'YER', discount: 1000, atISO: '2026-12-14' });
    expect(r.moneyDue).toBe(0);
    expect(r.eligibleNow).toBe(0);
  });
});

describe('المكافآت (اختبار القبول 7)', () => {
  it('590 سابقة + زيارة 75 مؤهلة = مكافأة واحدة 120، ويبقى 65 نحو التالية', () => {
    const c = computeCharge({ kind: 'seat', start: at('08:40'), end: at('09:55'), tariff: T });
    const r = settle({ charge: c, currency: 'YER', paidNow: 1250, atISO: '2026-12-14' });
    const total = 590 + r.eligibleNow;
    expect(total).toBeCloseTo(665, 6);
    expect(rewardsDue(total, 0, 600)).toBe(1);
    expect(toNextReward(total, 600)).toBe(535);
    expect(total - 600).toBeCloseTo(65, 6);
    // لا تُمنح مرة ثانية
    expect(rewardsDue(total, 1, 600)).toBe(0);
  });
  it('تكرار المكافأة عند كل عتبة', () => {
    expect(rewardsDue(1250, 0, 600)).toBe(2);
    expect(rewardsDue(1250, 2, 600)).toBe(0);
  });
});

describe('الاشتراكات ونهاية الشهر', () => {
  it('15 يناير ← 14 فبراير', () => expect(subscriptionEnd('2027-01-15', 'month')).toBe('2027-02-14'));
  it('31 يناير ← آخر فبراير', () => expect(subscriptionEnd('2027-01-31', 'month')).toBe('2027-02-28'));
  it('30 يناير في سنة غير كبيسة ← 28 فبراير', () => expect(subscriptionEnd('2027-01-30', 'month')).toBe('2027-02-28'));
  it('29 يناير في سنة كبيسة ← 28 فبراير', () => expect(subscriptionEnd('2028-01-29', 'month')).toBe('2028-02-28'));
  it('31 ديسمبر ← 30 يناير', () => expect(subscriptionEnd('2026-12-31', 'month')).toBe('2027-01-30'));
  it('30 يوما', () => expect(subscriptionEnd('2026-12-15', 'days', 30)).toBe('2027-01-13'));
  it('الإيراد المكتسب بقسط ثابت', () => expect(earnedSubscription(30000, '2026-12-01', '2026-12-30', '2026-12-15')).toBe(15000));
});

describe('الدوام', () => {
  const t = { open: '08:30', close: '13:00', workdays: [0, 1, 2, 3, 4, 6], minMinutes: 60 };
  it('يُمنع البدء قبل الإغلاق بأقل من ساعة إلا بتمديد', () => {
    expect(canStartAt(at('12:10'), t).ok).toBe(false);
    expect(canStartAt(at('12:10'), t, '14:00').ok).toBe(true);
    expect(canStartAt(at('11:59'), t).ok).toBe(true);
    expect(canStartAt(at('08:00'), t).ok).toBe(false);
  });
  it('نسيان الخروج: يتوقف الوقت عند نهاية الدوام', () => {
    const r = cappedEnd(at('09:00'), at('17:00'), '13:00');
    expect(r.capped).toBe(true);
    expect(r.end).toBe(at('13:00'));
  });
  it('فترة مسائية احتياطية: البدء فيها مسموح، والاستراحة ممنوعة', () => {
    const t2 = { ...t, open2: '16:30', close2: '20:00' };
    expect(canStartAt(at('14:00'), t2).ok).toBe(false);
    expect(canStartAt(at('14:00'), t2).why).toContain('16:30');
    expect(canStartAt(at('16:30'), t2).ok).toBe(true);
    expect(canStartAt(at('19:10'), t2).ok).toBe(false);
    expect(canStartAt(at('16:30'), t).ok).toBe(false); // بلا مسائية
    expect(hoursText(t2)).toBe('08:30 - 13:00 و 16:30 - 20:00');
  });
  it('نسيان الخروج: السقف نهاية الفترة التي بدأت فيها الجلسة', () => {
    const t2 = { ...t, open2: '16:30', close2: '20:00' };
    expect(cappedEnd(at('09:00'), at('17:00'), t2).end).toBe(at('13:00'));
    expect(cappedEnd(at('17:00'), at('22:00'), t2).end).toBe(at('20:00'));
  });
  it('خانات القاعة لا تتداخل للحجوزات المتتالية', () => {
    const a = roomSlots(at('10:00'), at('11:00'));
    const b = roomSlots(at('11:00'), at('12:00'));
    expect(a.filter((x) => b.includes(x))).toEqual([]);
    const c = roomSlots(at('10:50'), at('11:10'));
    expect(c.some((x) => a.includes(x))).toBe(true);
  });
});
