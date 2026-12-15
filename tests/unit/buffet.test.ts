import { describe, expect, it } from 'vitest';
import { applyBoxMove, countLine, countSummary, netActivity, priceAt, priceChangesIn, weightedAvg, type BufItem } from '../../src/lib/buffet';

const water: BufItem = { id: 'w', name: 'ماء', category: 'مشروبات', unit: 'حبة', precision: 0, packName: 'كرتون', packSize: 24, mode: 'sale', prices: [{ from: '2026-12-01', price: 300 }], stock: 0, avgCost: 0, active: true };
const sugar: BufItem = { id: 's', name: 'سكر', category: 'مواد', unit: 'كجم', precision: 3, mode: 'internal', prices: [], stock: 0, avgCost: 0, active: true };

describe('البوفيه (اختبار القبول 8)', () => {
  const avgW = weightedAvg(0, 0, 24, 4800);
  const avgS = weightedAvg(0, 0, 2, 2000);
  it('متوسط التكلفة', () => {
    expect(avgW).toBe(200);
    expect(avgS).toBe(1000);
    expect(weightedAvg(14, 200, 10, 2500)).toBeCloseTo((14 * 200 + 2500) / 24, 9);
  });
  const lw = countLine({ item: water, open: 0, purchased: 24, purchasedCost: 4800, recordedQty: 0, recordedAmount: 0, actual: 14, exceptions: [{ type: 'damage', qty: 1, reason: 'عبوة مثقوبة' }], avgCost: avgW, priceSplit: null, price: priceAt(water, '2026-12-14') });
  const ls = countLine({ item: sugar, open: 0, purchased: 2, purchasedCost: 2000, recordedQty: 0, recordedAmount: 0, actual: 1.5, exceptions: [], avgCost: avgS, priceSplit: null, price: 0 });
  it('المبيعات المقدرة 9 × 300 = 2,700، تكلفة المباع 1,800، التالف 200، المتبقي 2,800', () => {
    expect(lw.estSold).toBe(9);
    expect(lw.salesValue).toBe(2700);
    expect(lw.costSold).toBe(1800);
    expect(lw.costByType.damage).toBe(200);
    expect(lw.remainingValue).toBe(2800);
    expect(lw.errors).toEqual([]);
  });
  it('السكر: استهلاك 500 دون مبيعات', () => {
    expect(ls.consumed).toBe(0.5);
    expect(ls.costConsumed).toBe(500);
    expect(ls.salesValue).toBe(0);
  });
  it('تحصيل 2,600 يعني عجز 100', () => {
    const s = countSummary([lw, ls], 2600);
    expect(s.expected).toBe(2700);
    expect(s.diff).toBe(-100);
    expect(s.costWaste).toBe(200);
    expect(s.costConsumed).toBe(500);
    expect(s.remainingValue).toBe(2800 + 1500);
    expect(s.errors).toEqual([]);
  });
});

describe('الجرد: الفارغ ليس صفرا، والزيادة لا تُعد بيعا سالبا', () => {
  it('خانة فارغة تمنع الإقفال، والصفر مقبول', () => {
    const blank = countLine({ item: water, open: 5, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: null, exceptions: [], avgCost: 200, priceSplit: null, price: 300 });
    expect(blank.errors.length).toBe(1);
    const zero = countLine({ item: water, open: 5, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: 0, exceptions: [], avgCost: 200, priceSplit: null, price: 300 });
    expect(zero.errors).toEqual([]);
    expect(zero.estSold).toBe(5);
  });
  it('الفعلي أكبر من الدفتري: فرق زيادة يحتاج سببا', () => {
    const l = countLine({ item: water, open: 5, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: 7, exceptions: [], avgCost: 200, priceSplit: null, price: 300 });
    expect(l.excess).toBe(2);
    expect(l.estSold).toBe(0);
    expect(countSummary([l], 0).errors.length).toBe(1);
    expect(countSummary([l], 0, { w: 'عدّ خاطئ سابقا' }).errors).toEqual([]);
  });
  it('القطع أعداد صحيحة، والوزن بكسور', () => {
    const l = countLine({ item: water, open: 5, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: 2.5, exceptions: [], avgCost: 200, priceSplit: null, price: 300 });
    expect(l.errors.length).toBe(1);
  });
  it('تغير السعر وسط الفترة يتطلب توزيع الكمية', () => {
    const item = { ...water, prices: [{ from: '2026-12-01', price: 300 }, { from: '2026-12-10', price: 350 }] };
    expect(priceChangesIn(item, '2026-12-05', '2026-12-14').length).toBe(1);
    const l = countLine({ item, open: 10, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: 4, exceptions: [], avgCost: 200, priceSplit: [{ price: 300, qty: 4 }, { price: 350, qty: 1 }], price: 350 });
    expect(l.errors.length).toBe(1);
    const ok = countLine({ item, open: 10, purchased: 0, purchasedCost: 0, recordedQty: 0, recordedAmount: 0, actual: 4, exceptions: [], avgCost: 200, priceSplit: [{ price: 300, qty: 4 }, { price: 350, qty: 2 }], price: 350 });
    expect(ok.salesValue).toBe(1900);
  });
  it('المبيعات المسجلة فرديا تُضاف للمتوقع مرة واحدة ولا تدخل الصندوق مرتين', () => {
    const l = countLine({ item: water, open: 10, purchased: 0, purchasedCost: 0, recordedQty: 2, recordedAmount: 600, actual: 5, exceptions: [], avgCost: 200, priceSplit: null, price: 300 });
    // 10 بداية، 2 مسجلة فرديا (600)، المتبقي 5: المقدر 3 فقط (لا تُحسب المسجلة مرتين)
    expect(l.estSold).toBe(3);
    const s = countSummary([l], 1500);
    expect(s.expected).toBe(900 + 600);
    expect(s.diff).toBe(0);
    expect(s.cashIn).toBe(900);
  });
});

describe('صندوق البوفيه والتمويل (اختبار القبول 9)', () => {
  it('سداد الأكاديمية 20,000 مباشرة ثم تحصيل 8,000 ثم سداد جزئي', () => {
    let s = { cash: 0, funding: 0 };
    s = applyBoxMove(s, 'purchase_funded', 20000);
    expect(netActivity(s)).toBe(-20000);
    expect(s.cash).toBe(0);
    expect(s.funding).toBe(20000);
    s = applyBoxMove(s, 'collect', 8000);
    expect(netActivity(s)).toBe(-12000);
    expect(s.cash).toBe(8000);
    expect(s.funding).toBe(20000);
    s = applyBoxMove(s, 'repay', 5000);
    expect(s.cash).toBe(3000);
    expect(s.funding).toBe(15000);
    // السداد لا يغير الصافي (ليس مصروفا)
    expect(netActivity(s)).toBe(-12000);
  });
  it('لا يُدفع شراء من نقد البوفيه أكثر من الموجود', () => {
    const r = applyBoxMove({ cash: 100, funding: 0 }, 'purchase_cash', 500);
    expect(r.error).toBeTruthy();
    expect(r.cash).toBe(100);
  });
  it('العهدة تزيد النقد والمستحق معا', () => {
    const r = applyBoxMove({ cash: 0, funding: 0 }, 'custody', 3000);
    expect(r).toMatchObject({ cash: 3000, funding: 3000 });
  });
});
