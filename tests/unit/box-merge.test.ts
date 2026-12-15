import { describe, expect, it } from 'vitest';
import { adjustmentLines, oldBoxesCleared, planBoxMerge } from '../../src/lib/boxMerge';
import type { FinEntry } from '../../src/lib/types';

const L = (account: string, debit: number, credit: number, currency = 'YER') => ({ account, accountName: '', currency: currency as any, debit, credit });
const E = (id: string, month: string, lines: any[], status = 'posted', cashAccount?: string) => ({ id, month, date: `${month}-05`, status, lines, cashAccount } as unknown as FinEntry);

const entries = [
  E('a', '2026-10', [L('12120002', 1000, 0), L('4210001', 0, 1000)]), // مقفل
  E('b', '2026-10', [L('12120001', 0, 200), L('311001', 200, 0)]), // مقفل
  E('c', '2026-12', [L('12120002', 500, 0), L('4210001', 0, 500)], 'posted', '12120002'), // مفتوح
  E('d', '2026-12', [L('1211001', 300, 0), L('12120002', 0, 300)]), // تحويل داخلي
  E('e', '2026-12', [L('1211001', 50, 0), L('4210001', 0, 50)]),
];
const locked = new Set(['2026-10']);

describe('دمج المشقاص والعمقي', () => {
  it('لا يلمس الأشهر المقفلة ويعيد توجيه المفتوحة مع حفظ الأصل', () => {
    const p = planBoxMerge(entries, locked);
    expect(p.rewrites.map((r) => r.id)).toEqual(['c', 'd']);
    expect(p.lockedEntries).toBe(2);
    expect(p.lockedBalances.YER).toBe(800);
    const c = p.rewrites[0];
    expect(c.after[0]).toMatchObject({ account: '1211001', origAccount: '12120002', debit: 500 });
    expect(c.cashAccountChange).toBe(true);
    expect(p.rewrites[1].internal).toBe(true);
  });
  it('رصيد الصندوق الرئيسي بعد الدمج = قبله + الحسابين القديمين', () => {
    const p = planBoxMerge(entries, locked);
    expect(p.before.YER).toBe(1000);
    expect(p.mainBefore.YER).toBe(350);
    expect(p.mainAfter.YER).toBe(1350);
  });
  it('قيد التسوية يصفّر الرصيد المقفل وينقله للرئيسي', () => {
    const lines = adjustmentLines(entries, locked, 'YER');
    const dr = lines.reduce((s, l) => s + l.debit, 0);
    const cr = lines.reduce((s, l) => s + l.credit, 0);
    expect(dr).toBe(cr);
    expect(lines.find((l) => l.account === '1211001')!.debit).toBe(800);
    expect(lines.find((l) => l.account === '12120002')!.credit).toBe(1000);
    expect(lines.find((l) => l.account === '12120001')!.debit).toBe(200);
  });
  it('بعد التنفيذ والتسوية: الحسابان صفر وإعادة التخطيط لا تكرر', () => {
    const p = planBoxMerge(entries, locked);
    const applied = entries.map((e) => {
      const r = p.rewrites.find((x) => x.id === e.id);
      return r ? ({ ...e, lines: r.after } as FinEntry) : e;
    });
    applied.push(E('adj_boxmerge_YER', '2026-12', adjustmentLines(entries, locked, 'YER')));
    expect(oldBoxesCleared(applied).cleared).toBe(true);
    const again = planBoxMerge(applied, locked);
    expect(again.rewrites).toHaveLength(0);
    expect(again.alreadyMerged).toBe(1);
  });
  it('مسودة على الحساب القديم تمنع الإيقاف', () => {
    expect(oldBoxesCleared([E('x', '2026-12', [L('12120002', 5, 0), L('4', 0, 5)], 'draft')]).cleared).toBe(false);
  });
});
