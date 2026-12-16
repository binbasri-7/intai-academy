/**
 * سجل العميل الموحد: العميل هو المرجع الرئيسي للشخص أو الجهة. الطالب عميل له صفة "طالب"،
 * ويبقى مستند students للتوافق (studentId القديم) مرتبطا بالعميل عبر customerId.
 * البيانات الشخصية تُعدل من مكان واحد (العميل) وتنعكس على الطالب والتسجيلات والطلبات والمبيعات،
 * دون تغيير نسخة السندات التاريخية (اسم الدافع يُثبت في السند وقت إنشائه).
 */
import { collection, doc, getDoc, getDocs, query, runTransaction, where, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import type { Customer, Student } from './types';
import { nowISO } from './format';
import { nameKey, phoneKey } from './people';
import { markDirty } from './session';
import { logged } from './audit';

export type PersonInput = Partial<Customer> & { name: string; city?: string };

const clean = <T extends object>(o: T) => JSON.parse(JSON.stringify(o)) as T;

/** الحقول الشخصية المشتركة بين العميل والطالب */
const PERSONAL: (keyof Student)[] = ['name', 'phone', 'whatsapp', 'gender', 'city', 'idNumber', 'qualification', 'notes'];

export const personKeys = (p: { name?: string; phone?: string }) => ({ nameKey: nameKey(p.name), phoneKey: phoneKey(p.phone) });

/** رقم عميل متسلسل جديد (يُحجز داخل نفس المعاملة) */
async function nextCustomerNo(tx: any): Promise<number> {
  const ref = doc(db, 'counters', 'customers');
  const s = await tx.get(ref);
  const n = s.exists() ? (s.data().next as number) : 1;
  tx.set(ref, { next: n + 1 });
  return n;
}

/** إنشاء عميل جديد (فرد أو جهة) برقم متسلسل */
async function createCustomer_(by: string, p: PersonInput, fixedId?: string): Promise<Customer> {
  const ref = fixedId ? doc(db, 'customers', fixedId) : doc(collection(db, 'customers'));
  const out = await runTransaction(db, async (tx) => {
    const ex = await tx.get(ref);
    if (ex.exists()) return { id: ref.id, ...(ex.data() as Omit<Customer, 'id'>) } as Customer;
    const customerNo = await nextCustomerNo(tx);
    const data: Omit<Customer, 'id'> = clean({
      ...p,
      id: undefined,
      type: p.type || 'فرد',
      phone: (p.phone || '').trim(),
      name: p.name.trim(),
      customerNo,
      ...personKeys(p),
      createdAt: nowISO(),
      createdBy: by,
    });
    tx.set(ref, data);
    return { id: ref.id, ...data } as Customer;
  });
  markDirty();
  return out;
}

/**
 * سجل الطالب المرتبط بالعميل (للتسجيل في الدورات). لا يُنشأ طالب وعميل منفصلان لكل تسجيل:
 * إذا وُجد طالب مرتبط يُستخدم، وإلا يُنشأ مستند طالب بنفس معرف العميل.
 */
export async function ensureStudentFor(c: Customer, by: string): Promise<Student> {
  const linked = await getDocs(query(collection(db, 'students'), where('customerId', '==', c.id)));
  if (!linked.empty) {
    const d = linked.docs[0];
    return { id: d.id, ...(d.data() as Omit<Student, 'id'>) };
  }
  const ref = doc(db, 'students', c.id);
  const ex = await getDoc(ref);
  if (ex.exists()) {
    const s = ex.data() as Student;
    if (s.customerId && s.customerId !== c.id) throw new Error('تعارض في ربط الطالب بالعميل. راجع شاشة توحيد العملاء.');
    if (!s.customerId) await writeBatch(db).update(ref, { customerId: c.id }).commit();
    return { ...s, id: ref.id, customerId: c.id };
  }
  const data: Omit<Student, 'id'> = clean({
    name: c.name,
    phone: c.phone || '',
    whatsapp: c.whatsapp,
    gender: c.gender,
    city: c.city,
    idNumber: c.idNumber,
    qualification: c.qualification,
    notes: c.notes,
    customerId: c.id,
    createdAt: nowISO(),
    createdBy: by,
  });
  const b = writeBatch(db);
  b.set(ref, data);
  b.update(doc(db, 'customers', c.id), { studentIds: [...new Set([...(c.studentIds || []), ref.id])] });
  await b.commit();
  markDirty();
  return { id: ref.id, ...data };
}

/** سجلات الطالب المرتبطة بالعميل */
export async function linkedStudentIds(customerId: string, known: string[] = []) {
  const s = await getDocs(query(collection(db, 'students'), where('customerId', '==', customerId)));
  return [...new Set([...known, ...s.docs.map((d) => d.id)])];
}

/**
 * تعديل البيانات الشخصية من مصدر واحد: يُحدث العميل، ثم ينعكس على الطالب المرتبط والتسجيلات
 * (الاسم والجوال المعروضان في القوائم) والطلبات والمبيعات المرتبطة بمعرف العميل.
 * قبل التغيير يُثبَّت الاسم القديم في السندات التي لا تحمل اسم الدافع (حتى لا تتغير نسخة السند التاريخية).
 */
async function updatePerson_(customerId: string, patch: PersonInput) {
  const cRef = doc(db, 'customers', customerId);
  const before = await getDoc(cRef);
  if (!before.exists()) throw new Error('العميل غير موجود');
  const old = before.data() as Customer;
  const data = clean({ ...patch, id: undefined, name: patch.name.trim(), phone: (patch.phone ?? old.phone ?? '').trim(), ...personKeys(patch), updatedAt: nowISO() });
  const sids = await linkedStudentIds(customerId, old.studentIds || []);
  const nameChanged = data.name !== old.name || data.phone !== (old.phone || '');

  type Op = (b: ReturnType<typeof writeBatch>) => void;
  const ops: Op[] = [(b) => b.update(cRef, data)];
  const studentPatch: Record<string, unknown> = {};
  PERSONAL.forEach((k) => {
    if ((data as any)[k] !== undefined) studentPatch[k] = (data as any)[k];
  });
  sids.forEach((sid) => ops.push((b) => b.update(doc(db, 'students', sid), { ...studentPatch, customerId, updatedAt: nowISO() })));

  if (nameChanged) {
    const enrQs = await Promise.all([
      getDocs(query(collection(db, 'enrollments'), where('customerId', '==', customerId))),
      ...sids.map((sid) => getDocs(query(collection(db, 'enrollments'), where('studentId', '==', sid)))),
    ]);
    const enr = new Map<string, any>();
    enrQs.forEach((q) => q.docs.forEach((d) => enr.set(d.id, d)));
    for (const [id, d] of enr) {
      ops.push((b) => b.update(d.ref, { studentName: data.name, studentPhone: data.phone || '', customerId }));
      // تثبيت الاسم القديم في دفعات الحساب التي ليس فيها اسم دافع
      const acc = await getDoc(doc(db, 'accounts', id));
      const pays = (acc.data()?.payments || []) as any[];
      if (pays.some((p) => !p.payerName)) {
        const oldName = d.data().studentName;
        ops.push((b) => b.update(acc.ref, { payments: pays.map((p) => (p.payerName ? p : { ...p, payerName: oldName })) }));
      }
    }
    const [orders, sales] = await Promise.all([
      getDocs(query(collection(db, 'orders'), where('customerId', '==', customerId))),
      getDocs(query(collection(db, 'sales'), where('customerId', '==', customerId))),
    ]);
    orders.docs.forEach((d) => {
      const rec = ((d.data().receipts || []) as any[]).map((r) => (r.payerName ? r : { ...r, payerName: d.data().customerName }));
      ops.push((b) => b.update(d.ref, { customerName: data.name, customerPhone: data.phone || '', receipts: rec }));
    });
    sales.docs.forEach((d) => {
      const rec = ((d.data().receipts || []) as any[]).map((r) => (r.payerName ? r : { ...r, payerName: d.data().buyer }));
      ops.push((b) => b.update(d.ref, { buyer: data.name, customerPhone: data.phone || '', receipts: rec }));
    });
    const mem = await getDocs(query(collection(db, 'inc_members'), where('customerId', '==', customerId))).catch(() => null);
    mem?.docs.forEach((d) => ops.push((b) => b.update(d.ref, { name: data.name })));
  }
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((o) => o(b));
    await b.commit();
  }
  markDirty();
}

/** حفظ من نموذج الطالب: إن كان مرتبطا بعميل يُعدل العميل (المصدر الوحيد) */
async function saveStudentPerson_(s: Partial<Student> & { name: string }, by: string): Promise<Student> {
  if (s.id && s.customerId) {
    await updatePerson(s.customerId, s as PersonInput);
    return { ...(s as Student) };
  }
  if (s.id) {
    // طالب قديم لم يُربط بعد: يُعدل كما هو (يُربط عبر شاشة توحيد العملاء)
    const { saveStudent } = await import('./api');
    await saveStudent(s, by);
    return s as Student;
  }
  const c = await createCustomer(by, { ...(s as PersonInput), type: 'فرد' });
  return ensureStudentFor(c, by);
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const createCustomer = logged('customers', 'إنشاء عميل', createCustomer_);
export const updatePerson = logged('customers', 'تعديل بيانات شخص', updatePerson_);
export const saveStudentPerson = logged('customers', 'حفظ طالب/عميل', saveStudentPerson_);
