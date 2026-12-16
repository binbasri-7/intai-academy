import { describe, expect, it } from 'vitest';
import { paymentWarnings, planCorrection, suspectAccounts } from '../../src/lib/paymentFix';
import { makeEntry, simpleLines } from '../../src/lib/finance';
import type { Account, FinEntry } from '../../src/lib/types';

const course = { priceSAR: 57, priceYER: 6700, name: 'الذكاء الاصطناعي في التعليم' };
const acc = (over: Partial<Account> = {}): Account => ({ id: 'a1', courseId: 'c1', studentId: 's1', currency: 'SAR', price: 57, discount: 0, payments: [], ...over });

describe('تحذيرات الدفعة', () => {
  it('6,700 على حساب بالريال السعودي لدورة سعرها 6,700 ر.ي', () => {
    const w = paymentWarnings({ amount: 6700, date: '2026-11-30' }, acc(), course, '2026-12-16');
    expect(w[0]).toContain('الريال اليمني');
  });
  it('مبلغ طبيعي بلا تحذير، والتاريخ المستقبلي يُنبه', () => {
    expect(paymentWarnings({ amount: 57, date: '2026-12-01' }, acc(), course, '2026-12-16')).toEqual([]);
    expect(paymentWarnings({ amount: 57, date: '2026-12-30' }, acc(), course, '2026-12-16')[0]).toContain('المستقبل');
  });
  it('كشف الحسابات المشتبه بها', () => {
    const list = [acc({ payments: [{ amount: 6700, date: 'x', method: 'm', by: 'b' }] }), acc({ id: 'a2', payments: [{ amount: 57, date: 'x', method: 'm', by: 'b' }] })];
    expect(suspectAccounts(list, new Map([['c1', course]])).map((a) => a.id)).toEqual(['a1']);
  });
});

describe('خطة تصحيح العملة', () => {
  const entry = (status: 'posted' | 'draft', date: string): FinEntry => ({
    id: 'pay_a1_p1',
    ...makeEntry({ type: 'receipt', number: 120, date, lines: simpleLines('in', '1211001', '4210004', 6700, 'SAR', {}, date), cashAccount: '1211001', source: 'course', status, by: 'x' }),
  });
  const a = acc({ payments: [{ id: 'p1', amount: 6700, date: '2026-12-30', method: 'م', by: 'x', entryId: 'pay_a1_p1' }] });
  it('يعيد بناء الأسطر بالريال اليمني ويحسب أثر الإيراد', () => {
    const p = planCorrection(a, new Map([['pay_a1_p1', entry('posted', '2026-12-30')]]), 'YER', 6700, new Set(), { p1: '2026-11-30' });
    expect(p.blocked).toEqual([]);
    const it0 = p.items[0];
    expect(it0.newDate).toBe('2026-11-30');
    expect(it0.lines![0]).toMatchObject({ account: '1211001', currency: 'YER', debit: 6700 });
    const rev = it0.lines![1];
    expect(rev.account).toBe('4210004');
    expect(rev.currency).toBe('SAR');
    expect(rev.credit).toBeCloseTo(6700 / 410, 1);
    expect(p.postedBaseDelta).toBeCloseTo(6700 / 410 - 6700, 1);
  });
  it('يرفض إن كان الشهر مقفلا', () => {
    const p = planCorrection(a, new Map([['pay_a1_p1', entry('posted', '2026-12-30')]]), 'YER', 6700, new Set(['2026-12']));
    expect(p.blocked.length).toBe(1);
  });
  it('المسودة لا تؤثر على الإيراد المعتمد', () => {
    const p = planCorrection(a, new Map([['pay_a1_p1', entry('draft', '2026-12-30')]]), 'YER', 6700, new Set());
    expect(p.postedBaseDelta).toBe(0);
  });
});
