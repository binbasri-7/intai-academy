import { describe, it, expect } from 'vitest';
import { applyEntries, baseOf, BASE_KEY } from '../../src/lib/finance';

describe('المعادل بالسعودي فوق إقفال شهر قديم', () => {
  // إقفال أكتوبر كما هو في البيانات الفعلية: أرصدة بالعملات دون مفتاح المعادل
  const closing = { '1211001': { SAR: 6306.5, YER: 14110, USD: 238.17 }, '1211003': { SAR: 0, YER: 167800 } };
  const nov = [
    { status: 'posted' as const, date: '2026-11-10', lines: [
      { account: '1211001', accountName: '', currency: 'YER' as const, debit: 268100, credit: 0, base: 653.9 },
      { account: '1211001', accountName: '', currency: 'SAR' as const, debit: 743, credit: 0, base: 743 },
      { account: '1211003', accountName: '', currency: 'YER' as const, debit: 0, credit: 114800, base: 280 },
    ] },
  ];

  it('لا يبدأ المعادل من الصفر', () => {
    const b = applyEntries(closing, nov);
    expect(b['1211001'].SAR).toBe(7049.5);
    expect(b['1211001'].YER).toBe(282210);
    // 7049.5 + 282210/410 + 238.17*3.75 ≈ 8631
    expect(b['1211001'][BASE_KEY]).toBeCloseTo(7049.5 + 282210 / 410 + 238.17 * 3.75, 0);
    expect(b['1211003'][BASE_KEY]).toBeCloseTo(53000 / 410, 0);
    expect(baseOf(b['1211003'])).toBeGreaterThan(0);
  });

  it('حساب في الإقفال بلا حركات جديدة يحصل على معادله', () => {
    const b = applyEntries({ '4210004': { SAR: -100, YER: -4100 } }, []);
    expect(b['4210004'][BASE_KEY]).toBe(-110);
  });

  it('إقفال فيه المعادل يبقى كما هو', () => {
    const b = applyEntries({ x: { SAR: 10, [BASE_KEY]: 12 } }, []);
    expect(b.x[BASE_KEY]).toBe(12);
  });
});
