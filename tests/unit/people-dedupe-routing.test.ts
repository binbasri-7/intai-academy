import { describe, expect, it } from 'vitest';
import { findCandidates, intlPhone, nameKey, phoneKey, searchPeople } from '../../src/lib/people';
import { classify, lockKey, sourceKey, trustedRef } from '../../src/lib/dedupe';
import { ACC, cashAccountFor, knownMethodAccount } from '../../src/lib/finance';
import type { Settings } from '../../src/lib/types';

describe('تطبيع الهاتف والاسم', () => {
  it('الأرقام العربية ورمز الدولة والمسافات', () => {
    expect(phoneKey('٧٧٧ ١٢٣ ٤٥٦')).toBe('777123456');
    expect(phoneKey('+967 777123456')).toBe('777123456');
    expect(phoneKey('00967777123456')).toBe('777123456');
    expect(phoneKey('0777123456')).toBe('777123456');
    expect(phoneKey('0551234567')).toBe('551234567');
    expect(phoneKey('966551234567')).toBe('551234567');
    expect(intlPhone('٧٧٧١٢٣٤٥٦')).toBe('967777123456');
  });
  it('الاسم: الهمزات والتاء المربوطة والألقاب', () => {
    expect(nameKey('أحمد  علي')).toBe(nameKey('احمد علي'));
    expect(nameKey('فاطمة')).toBe(nameKey('فاطمه'));
    expect(nameKey('م. أحمد علي')).toBe(nameKey('احمد علي'));
  });
});

describe('المرشحون (اختبار القبول 1)', () => {
  const list = [
    { id: 'a', name: 'أحمد علي السقاف', phone: '777123456', customerNo: 12 },
    { id: 'b', name: 'سارة علي السقاف', phone: '777123456', customerNo: 13 },
    { id: 'c', name: 'محمد صالح', phone: '733000111', customerNo: 14 },
  ];
  it('شخصان يشتركان في هاتف لا يُدمجان آليا', () => {
    const r = findCandidates({ name: 'خالد علي السقاف', phone: '+967777123456' }, list);
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.level !== 'exact')).toBe(true);
    expect(r[0].conflicts.join()).toContain('نفس الهاتف باسم مختلف');
  });
  it('نفس الاسم والهاتف = مطابقة تامة', () => {
    const r = findCandidates({ name: 'احمد علي السقاف', phone: '٧٧٧١٢٣٤٥٦' }, list);
    expect(r[0].person.id).toBe('a');
    expect(r[0].level).toBe('exact');
  });
  it('رقم العميل', () => {
    expect(findCandidates({ customerNo: '١٤' }, list)[0].person.id).toBe('c');
  });
  it('الاسم وحده ترشيح للمراجعة وليس ربطا', () => {
    const r = findCandidates({ name: 'محمد صالح', phone: '711999888' }, list);
    expect(r[0].level).not.toBe('exact');
    expect(r[0].conflicts.join()).toContain('نفس الاسم برقم هاتف مختلف');
  });
});

describe('منع التكرار (اختبار القبول 3)', () => {
  const src = sourceKey('مصرف المشقاص', '254304583', 'YER');
  const range = { from: '2026-12-01', to: '2026-12-10' };
  const base = { date: '2026-12-05', dir: 'in' as const, amount: 13500, currency: 'YER' };
  it('المرجع الموثوق يحفظ الأصفار الأولى', () => {
    expect(trustedRef('0012345')).toBe(true);
    expect(trustedRef('-')).toBe(false);
    expect(lockKey(src, { ...base, ref: '0012345' })).not.toBe(lockKey(src, { ...base, ref: '12345' }));
  });
  it('نفس المرجع بتنسيق بيان مختلف = مكرر', () => {
    const r = classify({ ...base, ref: '8-111-222', desc: 'ايداع' }, src, [{ id: 'x', ...base, ref: '8-111-222', desc: 'إيداع رسوم دورة', importSource: src, source: 'bank' }], range);
    expect(r.status).toBe('duplicate');
  });
  it('نفس المرجع بمبلغ مختلف = تعارض يُعزل', () => {
    const r = classify({ ...base, ref: '8-111-222' }, src, [{ id: 'x', ...base, amount: 9000, ref: '8-111-222', importSource: src, source: 'bank' }], range);
    expect(r.status).toBe('conflict');
  });
  it('مرجعان مختلفان موثوقان بنفس المبلغ والتاريخ = عمليتان مستقلتان', () => {
    const r = classify({ ...base, ref: '8-111-333' }, src, [{ id: 'x', ...base, ref: '8-111-222', importSource: src, source: 'bank', person: 'علي' }], range);
    expect(r.status).toBe('new');
  });
  it('بلا مرجع: متقاربتان بنفس الطرف والمبلغ والبيان = مكرر محتمل', () => {
    const r = classify({ ...base, date: '2026-12-07', person: 'علي محمد', desc: 'تحويل رسوم' }, src, [{ id: 'x', ...base, person: 'علي محمد', desc: 'تحويل رسوم', importSource: src, source: 'bank' }], range);
    expect(r.status).toBe('possible');
  });
  it('بلا مرجع: نفس البصمة تماما = مكرر', () => {
    const r = classify({ ...base, person: 'علي محمد', desc: 'تحويل رسوم' }, src, [{ id: 'x', ...base, person: 'علي محمد', desc: 'تحويل رسوم', importSource: src, source: 'bank' }], range);
    expect(r.status).toBe('duplicate');
  });
  it('خارج النطاق لا يُرحّل', () => {
    expect(classify({ ...base, date: '2026-12-11' }, src, [], range).status).toBe('out_of_range');
  });
  it('دفعة دورة مسجلة بنفس المبلغ خلال 3 أيام = قابلة للربط دون قيد جديد', () => {
    const r = classify({ ...base, ref: '8-999-000' }, src, [{ id: 'pay', ...base, date: '2026-12-04', source: 'course', person: 'طالب' }], range);
    expect(r.status).toBe('possible');
    expect(r.linkable).toBe(true);
  });
  it('دفعة مربوطة مسبقا بحركة لا تُربط بحركة ثانية', () => {
    const r = classify({ ...base, ref: '8-999-001' }, src, [{ id: 'pay', ...base, source: 'course', bankLinked: 'ref_x' }], range);
    expect(r.status).toBe('new');
  });
});

describe('توجيه طرق الدفع (اختبار القبول 4)', () => {
  const s = { methodAccounts: { 'المشقاص': ACC.mashqas, 'العمقي': ACC.omqi, 'الكريمي': '1211003', 'بوفيه': ACC.buffetBox } } as unknown as Settings;
  it('المشقاص والمشجاص والعمقي ومصارفها ← الرئيسي حتى مع ربط قديم', () => {
    for (const m of ['المشقاص', 'المشجاص', 'مصرف المشقاص', 'مصرف المشجاص', 'العمقي', 'مصرف العمقي', 'بنك المُشقاص']) expect(cashAccountFor(m, s)).toBe(ACC.mainBox);
  });
  it('النقد ← النثريات', () => {
    for (const m of ['نقد', 'نقدا', 'نقدًا', 'كاش']) expect(cashAccountFor(m, s)).toBe(ACC.pettyBox);
  });
  it('غير المعروف ← معلق، وصندوق البوفيه ليس للتحصيل العام', () => {
    expect(cashAccountFor('تحويل آخر', s)).toBe(ACC.suspense);
    expect(cashAccountFor('بوفيه', s)).toBe(ACC.suspense);
    expect(knownMethodAccount('الكريمي')).toBeNull();
  });
});

describe('بحث اختيار العميل', () => {
  const list = [
    { id: '1', name: 'أحمد محمد علي', phone: '777123456', customerNo: 12 },
    { id: '2', name: 'محمد أحمد', phone: '733000111', customerNo: 7 },
    { id: '3', name: 'سارة عبدالله', phone: '' },
  ];
  it('جزء من الاسم يكفي (لا يشترط الاسم كاملا)', () => {
    expect(searchPeople('احمد', list).map((x) => x.id)).toEqual(['1', '2']);
    expect(searchPeople('أحمد عل', list).map((x) => x.id)).toEqual(['1']);
    expect(searchPeople('سار', list).map((x) => x.id)).toEqual(['3']);
  });
  it('رقم العميل وجزء الجوال', () => {
    expect(searchPeople('12', list)[0].id).toBe('1');
    expect(searchPeople('٧٣٣٠', list).map((x) => x.id)).toEqual(['2']);
  });
  it('لا شيء', () => expect(searchPeople('خالد', list)).toEqual([]));
});
