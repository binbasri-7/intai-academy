import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  increment,
  getDoc,
  runTransaction,
} from 'firebase/firestore';
import { createUserWithEmailAndPassword, signOut, getAuth } from 'firebase/auth';
import { db, secondaryApp, usernameToEmail } from './firebase';
import type {
  Account,
  Course,
  Currency,
  Enrollment,
  FinEntry,
  Mark,
  Payment,
  Product,
  Role,
  Sale,
  Settings,
  Student,
  UserProfile,
} from './types';
import { nowISO } from './format';
import { planCorrection } from './paymentFix';
import { ACC, cashAccountFor, cutoffOf, makeEntry, revenueAccountFor, simpleLines } from './finance';

/**
 * كل عملية مالية جديدة تُنشأ مسودة (معلقة) مهما كان دور منشئها، وتُعتمد صراحة من المحاسب
 * أو الإدارة أو نائب المدير من شاشة "بانتظار التثبيت". تحديد الصندوق آلي، والاعتماد منفصل عنه.
 */
export const postsDirectly = (_role?: Role) => false;
import { markDirty } from './session';
import { logged } from './audit';

const clean = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/* ---------- الطلاب ---------- */
async function saveStudent_(s: Partial<Student> & { name: string }, by: string) {
  const { id, ...data } = s;
  if (id) {
    await updateDoc(doc(db, 'students', id), clean({ ...data, updatedAt: nowISO() }));
    // تحديث الاسم والجوال في تسجيلات الطالب
    const enr = await getDocs(query(collection(db, 'enrollments'), where('studentId', '==', id)));
    if (!enr.empty) {
      const b = writeBatch(db);
      enr.docs.forEach((d) => b.update(d.ref, { studentName: s.name, studentPhone: s.phone || '' }));
      await b.commit();
    }
    return id;
  }
  const ref = await addDoc(collection(db, 'students'), clean({ ...data, createdAt: nowISO(), createdBy: by }));
  return ref.id;
}

async function deleteStudent_(id: string) {
  const enr = await getDocs(query(collection(db, 'enrollments'), where('studentId', '==', id)));
  if (!enr.empty) throw new Error('لا يمكن حذف طالب مسجل في دورات. احذفه من الدورات أولا.');
  await deleteDoc(doc(db, 'students', id));
}

/* ---------- الدورات ---------- */
async function saveCourse_(c: Omit<Course, 'id' | 'createdAt'> & { id?: string }, previousTrainerId?: string) {
  const { id, ...data } = c;
  if (id) {
    await updateDoc(doc(db, 'courses', id), clean({ ...data, updatedAt: nowISO() }));
    const [enr, att] = await Promise.all([
      getDocs(query(collection(db, 'enrollments'), where('courseId', '==', id))),
      previousTrainerId !== c.trainerId
        ? getDocs(query(collection(db, 'attendance'), where('courseId', '==', id)))
        : Promise.resolve(null),
    ]);
    const b = writeBatch(db);
    enr.docs.forEach((d) => b.update(d.ref, { courseName: c.name, trainerId: c.trainerId }));
    att?.docs.forEach((d) => b.update(d.ref, { trainerId: c.trainerId }));
    if (!enr.empty || (att && !att.empty)) await b.commit();
    return id;
  }
  const ref = await addDoc(collection(db, 'courses'), clean({ ...data, createdAt: nowISO() }));
  return ref.id;
}

async function deleteCourse_(id: string) {
  const [enr, att] = await Promise.all([
    getDocs(query(collection(db, 'enrollments'), where('courseId', '==', id))),
    getDocs(query(collection(db, 'attendance'), where('courseId', '==', id))),
  ]);
  const b = writeBatch(db);
  for (const d of enr.docs) {
    const acc = await getDoc(doc(db, 'accounts', d.id));
    for (const p of (acc.data()?.payments || []) as Payment[]) {
      if (p.entryId && (await getDoc(doc(db, 'fin_entries', p.entryId))).exists()) b.delete(doc(db, 'fin_entries', p.entryId));
    }
    b.delete(d.ref);
    b.delete(doc(db, 'accounts', d.id));
  }
  att.docs.forEach((d) => b.delete(d.ref));
  b.delete(doc(db, 'courses', id));
  await b.commit();
  markDirty();
}

/* ---------- التسجيل والحسابات ---------- */
async function enrollStudent_(
  course: Course,
  student: Student,
  acc: { currency: Currency; price: number; discount: number; discountReason?: string; firstPayment?: Payment },
  by: string,
  settings?: Settings,
  role?: Role
) {
  const existing = await getDocs(
    query(collection(db, 'enrollments'), where('courseId', '==', course.id), where('studentId', '==', student.id))
  );
  if (!existing.empty) throw new Error('الطالب مسجل في هذه الدورة مسبقا.');
  const ref = doc(collection(db, 'enrollments'));
  const b = writeBatch(db);
  const enrollment: Omit<Enrollment, 'id'> = {
    courseId: course.id,
    courseName: course.name,
    studentId: student.id,
    studentName: student.name,
    studentPhone: student.phone || '',
    ...(student.customerId ? { customerId: student.customerId } : {}),
    trainerId: course.trainerId || '',
    createdAt: nowISO(),
    createdBy: by,
  };
  b.set(ref, enrollment);
  const account: Omit<Account, 'id'> = {
    courseId: course.id,
    studentId: student.id,
    currency: acc.currency,
    price: acc.price,
    discount: acc.discount,
    ...(acc.discount && acc.discountReason ? { discountReason: acc.discountReason } : {}),
    payments: [],
    updatedAt: nowISO(),
  };
  b.set(doc(db, 'accounts', ref.id), account);
  await b.commit();
  markDirty();
  if (acc.firstPayment && acc.firstPayment.amount > 0 && settings) {
    await addCoursePayment(ref.id, { ...enrollment, id: ref.id }, course, acc.firstPayment, settings, role);
  }
}

async function removeEnrollment_(id: string) {
  const acc = await getDoc(doc(db, 'accounts', id));
  const pays = ((acc.data()?.payments || []) as Payment[]).filter((p) => p.entryId);
  if (pays.length) throw new Error('للطالب دفعات مرتبطة بسندات قبض في المالية. تحذف الدفعات أولا (الإدارة أو نائب المدير).');
  const b = writeBatch(db);
  b.delete(doc(db, 'enrollments', id));
  b.delete(doc(db, 'accounts', id));
  await b.commit();
  markDirty();
}

/** حفظ الرسوم (العملة/السعر/الخصم) دون المساس بالدفعات */
async function saveFees_(id: string, fees: { currency: Currency; price: number; discount: number; discountReason?: string }, base: Omit<Account, 'id'>) {
  await setDoc(doc(db, 'accounts', id), { ...base, ...fees, updatedAt: nowISO() });
  markDirty();
}

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/**
 * تسجيل دفعة طالب. إذا كان ربط المالية مفعلا وتاريخ الدفعة بعد تاريخ الأرشيف،
 * يُنشأ في نفس العملية سند قبض برقم متسلسل (لا يمكن أن يتكرر لأن معرفه ثابت).
 */
async function addCoursePayment_(
  accountId: string,
  enrollment: Enrollment,
  course: Pick<Course, 'id' | 'name' | 'mode' | 'revenueAccount'>,
  payment: Payment,
  settings: Settings,
  role?: Role
): Promise<Payment> {
  const pid = payment.id || newId();
  const linked = !!settings.financeEnabled && payment.date > cutoffOf(settings);
  const result = await runTransaction(db, async (tx) => {
    const accRef = doc(db, 'accounts', accountId);
    const cRef = doc(db, 'counters', 'fin');
    const [accSnap, cSnap] = await Promise.all([tx.get(accRef), tx.get(cRef)]);
    if (!accSnap.exists()) throw new Error('الحساب غير موجود');
    const acc = accSnap.data() as Account;
    const p: Payment = { ...payment, id: pid };
    if (cSnap.exists()) {
      p.receiptNo = cSnap.data().receipt;
      tx.update(cRef, { receipt: p.receiptNo! + 1 });
    }
    if (linked) {
      const entryId = `pay_${accountId}_${pid}`;
      p.entryId = entryId;
      const cash = cashAccountFor(p.method, settings);
      const status = 'draft';
      p.pending = true;
      p.payerName = enrollment.studentName;
      tx.set(
        doc(db, 'fin_entries', entryId),
        makeEntry({
          type: 'receipt',
          number: p.receiptNo,
          date: p.date,
          lines: simpleLines('in', cash, revenueAccountFor(course), p.amount, acc.currency, {}, p.date),
          cashAccount: cash,
          person: enrollment.studentName,
          notes: `رسوم ${course.name}${p.note ? ' - ' + p.note : ''}`,
          ref: p.note,
          source: 'course',
          status,
          by: p.by,
          links: { courseId: course.id, studentId: enrollment.studentId, enrollmentId: accountId, paymentId: pid },
        })
      );
    }
    tx.update(accRef, { payments: [...(acc.payments || []), p], updatedAt: nowISO() });
    return p;
  });
  markDirty();
  return result;
}

/**
 * ربط دفعة مسجلة سابقا (قبل تفعيل المالية) بسند قبض. آمن للتكرار:
 * إذا كانت مرتبطة أصلا لا يحدث شيء.
 */
async function linkExistingPayment_(
  accountId: string,
  index: number,
  enrollment: Pick<Enrollment, 'studentName' | 'studentId'>,
  course: Pick<Course, 'id' | 'name' | 'mode' | 'revenueAccount'>,
  settings: Settings
) {
  return runTransaction(db, async (tx) => {
    const accRef = doc(db, 'accounts', accountId);
    const cRef = doc(db, 'counters', 'fin');
    const [accSnap, cSnap] = await Promise.all([tx.get(accRef), tx.get(cRef)]);
    const acc = accSnap.data() as Account;
    const payments = [...acc.payments];
    const p = { ...payments[index] };
    if (!p || p.entryId || p.date <= cutoffOf(settings)) return false;
    p.id = p.id || newId();
    if (!p.receiptNo && cSnap.exists()) {
      p.receiptNo = cSnap.data().receipt;
      tx.update(cRef, { receipt: p.receiptNo! + 1 });
    }
    const entryId = `pay_${accountId}_${p.id}`;
    const eRef = doc(db, 'fin_entries', entryId);
    const cash = cashAccountFor(p.method, settings);
    tx.set(
      eRef,
      makeEntry({
        type: 'receipt',
        number: p.receiptNo,
        date: p.date,
        lines: simpleLines('in', cash, revenueAccountFor(course), p.amount, acc.currency, {}, p.date),
        cashAccount: cash,
        person: enrollment.studentName,
        notes: `رسوم ${course.name}${p.note ? ' - ' + p.note : ''}`,
        ref: p.note,
        source: 'course',
        status: 'draft',
        by: p.by,
        links: { courseId: course.id, studentId: enrollment.studentId, enrollmentId: accountId, paymentId: p.id },
      })
    );
    p.entryId = entryId;
    p.pending = true;
    payments[index] = p;
    tx.update(accRef, { payments, updatedAt: nowISO() });
    return true;
  });
}

/** ربط المبلغ المدفوع في بيعة قديمة بسند قبض (آمن للتكرار) */
async function linkExistingSale_(saleId: string, settings: Settings) {
  return runTransaction(db, async (tx) => {
    const sRef = doc(db, 'sales', saleId);
    const cRef = doc(db, 'counters', 'fin');
    const [sSnap, cSnap] = await Promise.all([tx.get(sRef), tx.get(cRef)]);
    const sale = { id: saleId, ...sSnap.data() } as Sale;
    if (!sale.paid || (sale.receipts && sale.receipts.length) || sale.date <= cutoffOf(settings)) return false;
    const no = cSnap.exists() ? (cSnap.data().receipt as number) : 0;
    if (cSnap.exists()) tx.update(cRef, { receipt: no + 1 });
    const entryId = `sale_${saleId}_1`;
    const cash = cashAccountFor(sale.method, settings);
    tx.set(
      doc(db, 'fin_entries', entryId),
      makeEntry({
        type: 'receipt',
        number: no || undefined,
        date: sale.date,
        lines: simpleLines('in', cash, ACC.revProducts, sale.paid, sale.currency, {}, sale.date),
        cashAccount: cash,
        person: sale.buyer,
        notes: `بيع ${sale.productName} (${sale.qty})`,
        source: 'sale',
        status: 'draft',
        by: sale.by,
        links: { saleId },
      })
    );
    tx.update(sRef, { receipts: [{ no, amount: sale.paid, date: sale.date, method: sale.method, entryId, pending: true, payerName: sale.buyer }] });
    return true;
  });
}

/** حذف دفعة (الإدارة ونائب المدير) مع سند القبض المرتبط بها */
async function removeCoursePayment_(accountId: string, index: number) {
  await runTransaction(db, async (tx) => {
    const accRef = doc(db, 'accounts', accountId);
    const accSnap = await tx.get(accRef);
    const acc = accSnap.data() as Account;
    const p = acc.payments[index];
    if (p?.entryId) {
      const eRef = doc(db, 'fin_entries', p.entryId);
      const e = await tx.get(eRef);
      if (e.exists()) tx.delete(eRef);
    }
    tx.update(accRef, { payments: acc.payments.filter((_, i) => i !== index), updatedAt: nowISO() });
  });
  markDirty();
}

/* ---------- الحضور ---------- */
async function setMarks_(
  course: Course,
  day: number,
  date: string,
  marks: Record<string, Mark | null>,
  by: string
) {
  const ref = doc(db, 'attendance', `${course.id}_${day}`);
  const m: Record<string, any> = {};
  Object.entries(marks).forEach(([sid, v]) => (m[sid] = v));
  // setDoc مع merge يدمج الخريطة الداخلية؛ القيم null تُحذف بعدها
  await setDoc(
    ref,
    { courseId: course.id, trainerId: course.trainerId || '', day, date, marks: m, updatedAt: nowISO(), updatedBy: by },
    { merge: true }
  );
  const removed = Object.entries(marks).filter(([, v]) => v === null);
  if (removed.length) {
    const { deleteField } = await import('firebase/firestore');
    await updateDoc(ref, Object.fromEntries(removed.map(([sid]) => [`marks.${sid}`, deleteField()])));
  }
}

/* ---------- المنتجات والمبيعات ---------- */
async function saveProduct_(p: Omit<Product, 'id' | 'createdAt'> & { id?: string }) {
  const { id, ...data } = p;
  if (id) return updateDoc(doc(db, 'products', id), clean({ ...data, updatedAt: nowISO() }));
  await addDoc(collection(db, 'products'), clean({ ...data, createdAt: nowISO() }));
}

const deleteProduct_ = (id: string) => deleteDoc(doc(db, 'products', id));

async function addSale_(s: Omit<Sale, 'id' | 'createdAt' | 'receipts'>, settings: Settings, role?: Role) {
  const ref = doc(collection(db, 'sales'));
  const b = writeBatch(db);
  b.set(ref, { ...s, paid: 0, receipts: [], createdAt: nowISO() });
  b.update(doc(db, 'products', s.productId), { stock: increment(-s.qty), updatedAt: nowISO() });
  await b.commit();
  markDirty();
  if (s.paid > 0) await addSaleReceipt(ref.id, s.paid, s.method, s.date, s.by, settings, role);
}

/** تسجيل مبلغ مقبوض من بيعة (عند البيع أو التسديد لاحقا) مع سند قبض */
async function addSaleReceipt_(saleId: string, amount: number, method: string, date: string, by: string, settings: Settings, role?: Role) {
  const linked = !!settings.financeEnabled && date > cutoffOf(settings);
  await runTransaction(db, async (tx) => {
    const sRef = doc(db, 'sales', saleId);
    const cRef = doc(db, 'counters', 'fin');
    const [sSnap, cSnap] = await Promise.all([tx.get(sRef), tx.get(cRef)]);
    const sale = { id: saleId, ...sSnap.data() } as Sale;
    const receipts = sale.receipts || [];
    const no = cSnap.exists() ? (cSnap.data().receipt as number) : 0;
    if (cSnap.exists()) tx.update(cRef, { receipt: no + 1 });
    const entryId = linked ? `sale_${saleId}_${receipts.length + 1}` : '';
    let pending = false;
    if (linked) {
      const cash = cashAccountFor(method, settings);
      pending = true;
      tx.set(
        doc(db, 'fin_entries', entryId),
        makeEntry({
          type: 'receipt',
          number: no || undefined,
          date,
          lines: simpleLines('in', cash, ACC.revProducts, amount, sale.currency, {}, date),
          cashAccount: cash,
          person: sale.buyer,
          notes: `بيع ${sale.productName} (${sale.qty})`,
          source: 'sale',
          status: pending ? 'draft' : 'posted',
          by,
          links: { saleId },
        })
      );
    }
    tx.update(sRef, {
      paid: (sale.paid || 0) + amount,
      receipts: [...receipts, { no, amount, date, method, entryId, payerName: sale.buyer, ...(pending ? { pending: true } : {}) }],
    });
  });
  markDirty();
}

async function deleteSale_(s: Sale) {
  const b = writeBatch(db);
  for (const r of s.receipts || []) {
    if (r.entryId && (await getDoc(doc(db, 'fin_entries', r.entryId))).exists()) b.delete(doc(db, 'fin_entries', r.entryId));
  }
  b.delete(doc(db, 'sales', s.id));
  b.update(doc(db, 'products', s.productId), { stock: increment(s.qty), updatedAt: nowISO() });
  await b.commit();
  markDirty();
}

/* ---------- المستخدمون ---------- */
async function createStaffUser_(u: { name: string; username: string; password: string; role: Role; phone?: string }) {
  const sec = getAuth(secondaryApp());
  const cred = await createUserWithEmailAndPassword(sec, usernameToEmail(u.username), u.password);
  await signOut(sec);
  const profile: Omit<UserProfile, 'id'> = {
    name: u.name,
    username: u.username.trim().toLowerCase(),
    role: u.role,
    active: true,
    phone: u.phone || '',
    createdAt: nowISO(),
  };
  await setDoc(doc(db, 'users', cred.user.uid), profile);
}

const updateUser_ = (id: string, data: Partial<UserProfile>) =>
  updateDoc(doc(db, 'users', id), clean({ ...data, updatedAt: nowISO() }));

/* ---------- الإعدادات ---------- */
export const DEFAULT_SETTINGS: Settings = {
  academyName: 'أكاديمية الذكاء الاصطناعي الدولية',
  academyNameEn: 'International AI Academy',
  phone: '',
  address: '',
  paymentMethods: ['نقدا', 'المشقاص', 'الكريمي', 'تحويل آخر'],
  defaultCurrency: 'SAR',
};

const saveSettings_ = async (s: Settings) => {
  await setDoc(doc(db, 'settings', 'main'), JSON.parse(JSON.stringify(s)));
  markDirty();
};

/* ---------- تصحيح عملة حساب طالب ---------- */
/**
 * يغير عملة الحساب وسعره، ويعيد بناء أسطر سندات دفعاته (مسودة أو معتمدة) في معاملة واحدة.
 * يبقي رقم السند وحالته وصندوقه والمبلغ. يرفض إن كان أي سند في شهر مقفل.
 */
async function correctAccountCurrency_(
  by: { id: string; name: string },
  accountId: string,
  newCurrency: Currency,
  newPrice: number,
  reason: string,
  dateFixes: Record<string, string> = {}
) {
  if (!reason.trim()) throw new Error('سبب التصحيح إلزامي');
  return runTransaction(db, async (tx) => {
    const accRef = doc(db, 'accounts', accountId);
    const accSnap = await tx.get(accRef);
    if (!accSnap.exists()) throw new Error('الحساب غير موجود');
    const acc = { id: accountId, ...(accSnap.data() as Omit<Account, 'id'>) } as Account;
    const ids = (acc.payments || []).map((p) => p.entryId).filter(Boolean) as string[];
    const snaps = await Promise.all(ids.map((id) => tx.get(doc(db, 'fin_entries', id))));
    const entries = new Map(snaps.filter((x) => x.exists()).map((x) => [x.id, { id: x.id, ...x.data() } as FinEntry]));
    const months = new Set<string>();
    entries.forEach((e) => months.add(e.month));
    Object.values(dateFixes).forEach((d) => months.add(d.slice(0, 7)));
    const ms = await Promise.all([...months].map((m) => tx.get(doc(db, 'fin_months', m))));
    const locked = new Set(ms.filter((x) => x.exists() && x.data()?.locked).map((x) => x.id));
    const plan = planCorrection(acc, entries, newCurrency, newPrice, locked, dateFixes);
    if (plan.blocked.length) throw new Error('لا يمكن التصحيح: ' + plan.blocked.join('، '));
    const at = nowISO();
    for (const it of plan.items) {
      if (!it.entryId || !it.lines) continue;
      const e = entries.get(it.entryId)!;
      const m = makeEntry({ type: e.type, date: it.newDate, lines: it.lines, cashAccount: e.cashAccount, source: e.source, status: 'draft', by: e.by }); // الحالة لا تُكتب؛ تبقى كما هي
      tx.update(doc(db, 'fin_entries', it.entryId), {
        date: m.date,
        month: m.month,
        lines: m.lines,
        accounts: m.accounts,
        currencies: m.currencies,
        amount: m.amount,
        currency: m.currency,
        baseAmount: m.baseAmount,
        corrections: [...((e as any).corrections || []), { at, by: by.name, reason: reason.trim(), fromCurrency: e.currency, toCurrency: newCurrency, fromDate: e.date, toDate: it.newDate }],
      });
    }
    const payments = (acc.payments || []).map((p, i) => {
      const d = dateFixes[p.id || String(i)];
      return d ? { ...p, date: d } : p;
    });
    tx.update(accRef, {
      currency: newCurrency,
      price: newPrice,
      payments,
      corrections: [...((acc as any).corrections || []), { at, by: by.name, reason: reason.trim(), fromCurrency: acc.currency, toCurrency: newCurrency, fromPrice: acc.price, toPrice: newPrice, entries: plan.items.filter((x) => x.entryId).map((x) => x.entryId) }],
      updatedAt: at,
    });
    return plan;
  }).then((r) => {
    markDirty();
    return r;
  });
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const saveStudent = logged('students', 'حفظ بيانات طالب', saveStudent_);
export const deleteStudent = logged('students', 'حذف طالب', deleteStudent_);
export const saveCourse = logged('courses', 'حفظ دورة', saveCourse_);
export const deleteCourse = logged('courses', 'حذف دورة', deleteCourse_);
export const enrollStudent = logged('students', 'تسجيل طالب في دورة', enrollStudent_);
export const removeEnrollment = logged('students', 'إلغاء تسجيل طالب', removeEnrollment_);
export const saveFees = logged('students', 'تعديل رسوم/عملة حساب طالب', saveFees_);
export const addCoursePayment = logged('students', 'إضافة دفعة طالب', addCoursePayment_);
export const linkExistingPayment = logged('students', 'ربط دفعة موجودة', linkExistingPayment_);
export const linkExistingSale = logged('students', 'ربط بيع موجود', linkExistingSale_);
export const removeCoursePayment = logged('students', 'حذف دفعة طالب', removeCoursePayment_);
export const setMarks = logged('students', 'رصد درجات', setMarks_);
export const saveProduct = logged('finance', 'حفظ منتج', saveProduct_);
export const deleteProduct = logged('finance', 'حذف منتج', deleteProduct_);
export const addSale = logged('finance', 'إضافة بيع', addSale_);
export const addSaleReceipt = logged('finance', 'سند قبض لبيع', addSaleReceipt_);
export const deleteSale = logged('finance', 'حذف بيع', deleteSale_);
export const createStaffUser = logged('users', 'إنشاء مستخدم', createStaffUser_);
export const updateUser = logged('users', 'تعديل مستخدم', updateUser_);
export const saveSettings = logged('settings', 'تعديل الإعدادات', saveSettings_);
export const correctAccountCurrency = logged('migration', 'تصحيح عملة حساب طالب وسنداته', correctAccountCurrency_);
