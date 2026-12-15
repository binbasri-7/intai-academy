import { describe, expect, it } from 'vitest';
import { buildPlan, defaultDecision, mergeFields, newCustomerId, orphans, reconcile } from '../../src/lib/customerMigration';
import type { Account, Customer, Enrollment, Sale, Student } from '../../src/lib/types';

const st = (id: string, name: string, phone: string, extra: Partial<Student> = {}): Student => ({ id, name, phone, createdAt: `2026-01-0${id.length}`, ...extra });
const enr = (id: string, studentId: string): Enrollment => ({ id, studentId, courseId: 'c', courseName: 'دورة', studentName: '', studentPhone: '', trainerId: '', createdAt: '' });

describe('ترحيل الطلاب إلى العميل الموحد (اختبار القبول 1)', () => {
  const customers: Customer[] = [{ id: 'k1', name: 'أحمد علي السقاف', phone: '777123456', type: 'فرد', createdAt: '', customerNo: 1 }];
  const students = [
    st('s1', 'احمد علي السقاف', '+967 777 123 456', { whatsapp: '711', idNumber: '99', qualification: 'بكالوريوس' }),
    st('s22', 'سارة علي السقاف', '777123456'),
    st('s333', 'محمد صالح', '733000111'),
    st('s4444', 'محمد صالح', '733000111'),
    st('s55555', 'طالب مرتبط', '700000000', { customerId: 'k1' }),
  ];
  const plan = buildPlan(students, customers, [enr('e1', 's1'), enr('e2', 's1'), enr('e3', 'ghost')]);
  const by = (id: string) => plan.find((r) => r.student.id === id)!;
  it('طالب قديم بنفس الاسم والهاتف لعميل موجود = مطابق يُربط (عميل واحد)', () => {
    expect(by('s1').kind).toBe('exact');
    expect(by('s1').target).toBe('k1');
    expect(by('s1').enrollments).toBe(2);
    expect(defaultDecision(by('s1'))).toEqual({ action: 'link', customerId: 'k1' });
  });
  it('شخصان يشتركان في هاتف لا يُدمجان آليا', () => {
    expect(by('s22').kind).toBe('suspected');
    expect(defaultDecision(by('s22'))).toEqual({ action: 'new' });
  });
  it('طالبان مكرران بنفس الاسم والهاتف: مشتبه للمراجعة لا دمج آلي', () => {
    expect(by('s333').kind).toBe('new');
    expect(by('s4444').kind).toBe('suspected');
    expect(by('s4444').candidates[0].person.id).toBe(newCustomerId('s333'));
  });
  it('المرتبط مسبقا يُتخطى، وإعادة التشغيل لا تُنشئ مكررا', () => {
    expect(by('s55555').kind).toBe('linked');
    const again = buildPlan(students, [...customers, { id: newCustomerId('s22'), name: 'سارة علي السقاف', phone: '777123456', type: 'فرد', createdAt: '' }], []);
    expect(again.find((r) => r.student.id === 's22')!.kind).toBe('exact');
    expect(again.find((r) => r.student.id === 's22')!.target).toBe(newCustomerId('s22'));
  });
  it('تُنقل كل حقول الطالب دون استبدال الموجود', () => {
    const m = mergeFields(customers[0], students[0]);
    expect(m).toMatchObject({ whatsapp: '711', idNumber: '99', qualification: 'بكالوريوس' });
    expect(m.phone).toBeUndefined();
  });
  it('تسجيل لطالب غير موجود ومبيعات بلا عميل تُعرض ولا تُنسب بالاسم', () => {
    const o = orphans(students, [enr('e3', 'ghost')], [{ id: 'x', buyer: 'أحمد علي السقاف' } as Sale]);
    expect(o.missingStudents.length).toBe(1);
    expect(o.unlinkedSales.length).toBe(1);
  });
  it('المطابقة: أرصدة الرسوم لكل عملة', () => {
    const accs = [
      { id: 'e1', currency: 'SAR', price: 500, discount: 100, payments: [{ amount: 150 }] },
      { id: 'e2', currency: 'YER', price: 30000, discount: 0, payments: [] },
    ] as unknown as Account[];
    const r = reconcile(students, customers, [enr('e1', 's1')], accs);
    expect(r.fees.SAR).toEqual({ due: 400, paid: 150, remaining: 250 });
    expect(r.fees.YER.remaining).toBe(30000);
  });
});
