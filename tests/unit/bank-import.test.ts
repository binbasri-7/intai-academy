import { describe, expect, it } from 'vitest';
import { TEMPLATE_HEADERS, buildAIPrompt, movesFromEntries, scopeInstruction } from '../../src/lib/bankImport';
import { classify, lockKey, sourceKey } from '../../src/lib/dedupe';
import type { FinEntry } from '../../src/lib/types';

const scope = { source: 'مصرف المشقاص', account: '254304583', currency: 'YER', from: '2026-12-01', to: '2026-12-10' };

describe('برومت الاستيراد والقالب', () => {
  it('جملة النطاق مدمجة بالقيم المختارة', () => {
    expect(scopeInstruction(scope)).toContain('استخرج فقط عمليات مصرف المشقاص للحساب 254304583 من 2026-12-01 حتى 2026-12-10 شاملًا');
    expect(buildAIPrompt(scope, [])).toContain('التزم بقالب النظام المرفق.');
  });
  it('الأعمدة القديمة بنفس الترتيب والجديدة في النهاية', () => {
    expect(TEMPLATE_HEADERS.slice(0, 11)).toEqual(['التاريخ', 'المرجع', 'البيان', 'سحب (مدين)', 'إيداع (دائن)', 'الرصيد', 'العملة', 'المصرف', 'الحساب المقابل', 'الشخص', 'ملاحظات']);
    expect(TEMPLATE_HEADERS.slice(11)).toEqual(['الوقت', 'رقم الطرف']);
  });
});

describe('المقارنة بالقيود الموجودة', () => {
  const src = sourceKey(scope.source, scope.account, scope.currency);
  const e = (p: Partial<FinEntry>) => ({ status: 'posted', lines: [{ account: '1211001', accountName: '', currency: 'YER', debit: 5000, credit: 0 }, { account: '4210003', accountName: '', currency: 'YER', debit: 0, credit: 5000 }], date: '2026-12-03', ...p } as FinEntry);
  it('قيد مستورد قديم بلا هوية مصدر يُكتشف بمرجعه', () => {
    const ex = movesFromEntries([e({ id: 'old', source: 'bank', ref: '00123456' })], '1211001', src);
    const c = classify({ date: '2026-12-03', dir: 'in', amount: 5000, currency: 'YER', ref: '00123456' }, src, ex, scope);
    expect(c.status).toBe('duplicate');
  });
  it('دفعة دورة مسجلة بنفس المبلغ خلال 3 أيام = محتمل قابل للربط', () => {
    const ex = movesFromEntries([e({ id: 'pay', source: 'course', person: 'أحمد' })], '1211001', src);
    const c = classify({ date: '2026-12-05', dir: 'in', amount: 5000, currency: 'YER', ref: '99887766' }, src, ex, scope);
    expect(c.status).toBe('possible');
    expect(c.linkable).toBe(true);
  });
  it('القيد المرفوض لا يُحسب', () => {
    expect(movesFromEntries([e({ id: 'r', status: 'rejected' as any })], '1211001', src)).toHaveLength(0);
  });
  it('المرجع يحفظ الأصفار الأولى في مفتاح القفل', () => {
    const a = lockKey(src, { date: '2026-12-03', dir: 'in', amount: 1, currency: 'YER', ref: '0012345' });
    const b = lockKey(src, { date: '2026-12-03', dir: 'in', amount: 1, currency: 'YER', ref: '12345' });
    expect(a).not.toBe(b);
  });
});
