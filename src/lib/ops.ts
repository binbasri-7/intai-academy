import { addDoc, collection, deleteDoc, doc, getDocs, runTransaction, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import type {
  Customer,
  Debt,
  DebtPayment,
  FinCurrency,
  NotifyTopic,
  Order,
  Role,
  Settings,
  Task,
  UserProfile,
} from './types';
import { CURRENCY_LABEL, nowISO, num } from './format';
import { ACC, cashAccountFor, cutoffOf, makeEntry, simpleLines } from './finance';
import { markDirty } from './session';
import { logged } from './audit';

/* ======================= الإشعارات ======================= */

/** من يهتم بكل موضوع افتراضيا */
export const TOPIC_ROLES: Record<NotifyTopic, Role[]> = {
  payments: ['admin', 'deputy', 'accountant'],
  finance: ['admin', 'deputy', 'accountant'],
  debts: ['admin', 'deputy', 'accountant', 'secretary', 'registrar'],
  tasks: [],
  enrollments: ['admin', 'deputy'],
};

export const TOPIC_LABEL: Record<NotifyTopic, string> = {
  payments: 'الدفعات والإيداعات',
  finance: 'المالية (الاستيراد والمسودات والإقفال)',
  debts: 'الديون وطلبات الصرف',
  tasks: 'المهام',
  enrollments: 'التسجيل في الدورات',
};

let usersCache: { at: number; list: UserProfile[] } | null = null;
async function users() {
  if (!usersCache || Date.now() - usersCache.at > 60_000) {
    const s = await getDocs(collection(db, 'users'));
    usersCache = { at: Date.now(), list: s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserProfile, 'id'>) })) };
  }
  return usersCache.list;
}

/**
 * إرسال إشعار: يُنشأ نسخة لكل مستلم (حسب الأدوار المهتمة بالموضوع + مستخدمين محددين)،
 * ويُستثنى المرسل ومن أوقف هذا الموضوع. لا يوقف العملية الأصلية إذا فشل.
 */
export async function notify(
  from: { id: string; name: string },
  topic: NotifyTopic,
  title: string,
  body: string,
  opts: { link?: string; users?: string[]; roles?: Role[] } = {}
) {
  try {
    const all = await users();
    const roles = opts.roles || TOPIC_ROLES[topic];
    const to = new Set<string>(opts.users || []);
    all.filter((u) => u.active && roles.includes(u.role)).forEach((u) => to.add(u.id));
    to.delete(from.id);
    const recipients = all.filter((u) => to.has(u.id) && u.active && !(u.mute || []).includes(topic));
    if (!recipients.length) return;
    const b = writeBatch(db);
    const createdAt = nowISO();
    recipients.forEach((u) =>
      b.set(doc(collection(db, 'notifications')), {
        to: u.id,
        from: from.id,
        fromName: from.name,
        topic,
        title,
        body,
        link: opts.link || '',
        read: false,
        createdAt,
      })
    );
    await b.commit();
  } catch (e) {
    console.warn('notify failed', e);
  }
}

export const markRead = (id: string) => updateDoc(doc(db, 'notifications', id), { read: true });
export async function markAllRead(ids: string[]) {
  const b = writeBatch(db);
  ids.forEach((id) => b.update(doc(db, 'notifications', id), { read: true }));
  await b.commit();
}

export const setMute = (uid: string, mute: NotifyTopic[]) => updateDoc(doc(db, 'users', uid), { mute, updatedAt: nowISO() });

/* ======================= المهام ======================= */

type Me = { id: string; name: string; role?: Role };

async function createTask_(me: Me, t: { title: string; details?: string; assignee: UserProfile; dueDate?: string }) {
  const ref = await addDoc(collection(db, 'tasks'), {
    title: t.title,
    details: t.details || '',
    assignee: t.assignee.id,
    assigneeName: t.assignee.name,
    createdBy: me.id,
    createdByName: me.name,
    dueDate: t.dueDate || '',
    status: 'open',
    history: [{ at: nowISO(), by: me.name, action: 'إنشاء' }],
    createdAt: nowISO(),
  });
  await notify(me, 'tasks', 'مهمة جديدة لك', t.title, { users: [t.assignee.id], link: '' });
  return ref.id;
}

async function submitTask_(me: Me, task: Task, note: string) {
  await updateDoc(doc(db, 'tasks', task.id), {
    status: 'submitted',
    doneNote: note,
    updatedAt: nowISO(),
    history: [...task.history, { at: nowISO(), by: me.name, action: 'تم الإنجاز', note }],
  });
  await notify(me, 'tasks', `أنجز ${me.name} مهمة: بانتظار مراجعتك`, task.title, { users: [task.createdBy], roles: [] });
}

async function reviewTask_(me: Me, task: Task, accept: boolean, note: string) {
  await updateDoc(doc(db, 'tasks', task.id), {
    status: accept ? 'done' : 'returned',
    reviewNote: note,
    updatedAt: nowISO(),
    history: [...task.history, { at: nowISO(), by: me.name, action: accept ? 'قبول' : 'إعادة للتعديل', note }],
  });
  await notify(me, 'tasks', accept ? 'قُبلت مهمتك' : 'أُعيدت مهمتك لتعديل إضافي', `${task.title}${note ? ' - ' + note : ''}`, {
    users: [task.assignee],
    roles: [],
  });
}

const deleteTask_ = (id: string) => deleteDoc(doc(db, 'tasks', id));

/* ======================= الديون ======================= */

export const debtRemaining = (d: Pick<Debt, 'amount' | 'payments'>) =>
  Math.round((d.amount - (d.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0)) * 100) / 100;

async function createDebt_(
  me: Me,
  d: Omit<Debt, 'id' | 'status' | 'payments' | 'createdBy' | 'createdAt' | 'disbursedEntryId'>,
  disburse: { now: boolean; cashAccount?: string; request?: boolean }
) {
  const ref = doc(collection(db, 'debts'));
  const data: Omit<Debt, 'id'> = {
    ...d,
    status: disburse.request ? 'requested' : 'open',
    payments: [],
    createdBy: me.name,
    createdAt: nowISO(),
  };
  await setDoc(ref, JSON.parse(JSON.stringify(data)));
  if (disburse.now && disburse.cashAccount) await disburseDebt(me, { id: ref.id, ...data }, disburse.cashAccount, d.date);
  markDirty();
  const amount = `${num(d.amount)} ${CURRENCY_LABEL[d.currency]}`;
  if (disburse.request)
    await notify(me, 'debts', `طلب صرف مبلغ ${amount}`, `${d.party} - ${d.reason}`, { link: 'finance', roles: ['admin', 'deputy', 'accountant'] });
  else
    await notify(me, 'debts', d.direction === 'in' ? `دين جديد لنا: ${amount}` : `دين جديد علينا: ${amount}`, `${d.party} - ${d.reason}`, {
      link: 'finance',
    });
  return ref.id;
}

/** صرف مبلغ السلفة/الطلب: سند صرف من الصندوق إلى حساب الدين */
async function disburseDebt_(me: Me, d: Debt, cashAccount: string, date: string) {
  const entryId = `debt_${d.id}_out`;
  const b = writeBatch(db);
  b.set(
    doc(db, 'fin_entries', entryId),
    makeEntry({
      type: 'payment',
      date,
      lines: simpleLines('out', cashAccount, d.account, d.amount, d.currency, {}, date),
      cashAccount,
      person: d.party,
      notes: `صرف: ${d.reason}`,
      source: 'manual',
      status: 'draft',
      by: me.name,
      links: { debtId: d.id }
    })
  );
  b.update(doc(db, 'debts', d.id), { status: 'open', disbursedEntryId: entryId });
  await b.commit();
  markDirty();
  await notify(me, 'debts', `تم صرف ${num(d.amount)} ${CURRENCY_LABEL[d.currency]}`, `${d.party} - ${d.reason}`, { link: 'finance' });
}

/** تسجيل سداد دين: لنا = سند قبض، علينا = سند صرف */
async function payDebt_(me: Me, d: Debt, p: Omit<DebtPayment, 'entryId' | 'by'>) {
  const n = (d.payments || []).length + 1;
  const entryId = `debt_${d.id}_${n}`;
  const payment: DebtPayment = { ...p, by: me.name, entryId, pending: true };
  const remaining = debtRemaining({ amount: d.amount, payments: [...(d.payments || []), payment] });
  await runTransaction(db, async (tx) => {
    const cRef = doc(db, 'counters', 'fin');
    const c = await tx.get(cRef);
    const field = d.direction === 'in' ? 'receipt' : 'payment';
    const number = c.exists() ? (c.data()[field] as number) : undefined;
    if (c.exists()) tx.update(cRef, { [field]: number! + 1 });
    tx.set(
      doc(db, 'fin_entries', entryId),
      makeEntry({
        type: d.direction === 'in' ? 'receipt' : 'payment',
        number,
        date: p.date,
        lines: simpleLines(d.direction === 'in' ? 'in' : 'out', p.cashAccount, d.account, p.amount, d.currency, {}, p.date),
        cashAccount: p.cashAccount,
        person: d.party,
        notes: `${d.direction === 'in' ? 'سداد دين' : 'سداد ما علينا'}: ${d.reason}${p.note ? ' - ' + p.note : ''}`,
        source: 'manual',
        status: 'draft',
        by: me.name,
        links: { debtId: d.id }
      })
    );
    tx.update(doc(db, 'debts', d.id), { payments: [...(d.payments || []), payment], status: remaining <= 0 ? 'closed' : 'open' });
  });
  markDirty();
  await notify(me, 'debts', `${d.direction === 'in' ? 'تحصيل' : 'سداد'} ${num(p.amount)} ${CURRENCY_LABEL[d.currency]}`, `${d.party} - ${d.reason}`, {
    link: 'finance',
  });
}

const deleteDebt_ = (id: string) => deleteDoc(doc(db, 'debts', id));

/* ======================= العملاء والطلبات ======================= */

async function saveCustomer_(me: Me, c: Partial<Customer> & { name: string }) {
  const { id, ...data } = c;
  if (id) await updateDoc(doc(db, 'customers', id), { ...JSON.parse(JSON.stringify(data)), updatedAt: nowISO() });
  else {
    const r = await addDoc(collection(db, 'customers'), { ...JSON.parse(JSON.stringify(data)), createdAt: nowISO(), createdBy: me.name });
    markDirty();
    return r.id;
  }
  markDirty();
  return id;
}

export const DEFAULT_SERVICES = [
  { name: 'اشتراك قوقل المدفوع', account: '4210005' },
  { name: 'اشتراك جيميناي', account: '4210005' },
  { name: 'اشتراك كانفا', account: '4210005' },
  { name: 'استشارة', account: '4210007' },
  { name: 'إعلان', account: '4210008' },
  { name: 'كتب ومطبوعات', account: '4210009' },
  { name: 'خدمة أخرى', account: '4210008' },
];

export const servicesOf = (s: Settings) => (s.services?.length ? s.services : DEFAULT_SERVICES);

async function addOrder_(
  me: Me,
  customer: Customer,
  o: { service: string; date: string; currency: FinCurrency; total: number; paid: number; method: string; notes?: string; courseId?: string; revenueAccount?: string },
  settings: Settings
) {
  const svc = servicesOf(settings).find((s) => s.name === o.service);
  const ref = doc(collection(db, 'orders'));
  const data: Omit<Order, 'id'> = {
    customerId: customer.id,
    customerName: customer.name,
    customerPhone: customer.phone || '',
    service: o.service,
    revenueAccount: o.revenueAccount || svc?.account || '4210008',
    ...(o.courseId ? { courseId: o.courseId } : {}),
    date: o.date,
    currency: o.currency,
    total: o.total,
    paid: 0,
    receipts: [],
    notes: o.notes || '',
    by: me.name,
    createdAt: nowISO(),
  };
  await setDoc(ref, data);
  markDirty();
  if (o.paid > 0) await addOrderReceipt(me, ref.id, o.paid, o.method, o.date, settings);
  return ref.id;
}

/** مبلغ مقبوض لطلب خدمة + سند قبض في المالية */
async function addOrderReceipt_(me: Me, orderId: string, amount: number, method: string, date: string, settings: Settings) {
  const linked = !!settings.financeEnabled && date > cutoffOf(settings);
  let order: Order | null = null;
  await runTransaction(db, async (tx) => {
    const oRef = doc(db, 'orders', orderId);
    const cRef = doc(db, 'counters', 'fin');
    const [oSnap, cSnap] = await Promise.all([tx.get(oRef), tx.get(cRef)]);
    const o = { id: orderId, ...oSnap.data() } as Order;
    order = o;
    const no = cSnap.exists() ? (cSnap.data().receipt as number) : undefined;
    if (cSnap.exists()) tx.update(cRef, { receipt: no! + 1 });
    const entryId = linked ? `order_${orderId}_${o.receipts.length + 1}` : undefined;
    let pending = false;
    if (linked && entryId) {
      const cash = cashAccountFor(method, settings);
      pending = true;
      tx.set(
        doc(db, 'fin_entries', entryId),
        makeEntry({
          type: 'receipt',
          number: no,
          date,
          lines: simpleLines('in', cash, o.revenueAccount || ACC.revProducts, amount, o.currency, {}, date),
          cashAccount: cash,
          person: o.customerName,
          notes: `${o.service}${o.notes ? ' - ' + o.notes : ''}`,
          source: 'service',
          status: pending ? 'draft' : 'posted',
          by: me.name,
          links: { orderId, customerId: o.customerId }
        })
      );
    }
    tx.update(oRef, {
      paid: (o.paid || 0) + amount,
      receipts: [...o.receipts, JSON.parse(JSON.stringify({ no, amount, date, method, entryId, payerName: o.customerName, ...(pending ? { pending: true } : {}) }))],
    });
  });
  markDirty();
  const o = order as unknown as Order;
  await notify(me, 'payments', `قبض ${num(amount)} ${CURRENCY_LABEL[o.currency]}`, `${o.customerName} - ${o.service}`, { link: 'customers' });
}

async function deleteOrder_(o: Order) {
  const b = writeBatch(db);
  for (const r of o.receipts) {
    if (r.entryId) {
      const { getDoc } = await import('firebase/firestore');
      if ((await getDoc(doc(db, 'fin_entries', r.entryId))).exists()) b.delete(doc(db, 'fin_entries', r.entryId));
    }
  }
  b.delete(doc(db, 'orders', o.id));
  await b.commit();
  markDirty();
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const createTask = logged('tasks', 'إنشاء مهمة', createTask_);
export const submitTask = logged('tasks', 'تسليم مهمة', submitTask_);
export const reviewTask = logged('tasks', 'مراجعة مهمة', reviewTask_);
export const deleteTask = logged('tasks', 'حذف مهمة', deleteTask_);
export const createDebt = logged('finance', 'إنشاء دين/سلفة', createDebt_);
export const disburseDebt = logged('finance', 'صرف دين/سلفة', disburseDebt_);
export const payDebt = logged('finance', 'سداد دين', payDebt_);
export const deleteDebt = logged('finance', 'حذف دين', deleteDebt_);
export const saveCustomer = logged('customers', 'حفظ عميل', saveCustomer_);
export const addOrder = logged('customers', 'إضافة طلب عميل', addOrder_);
export const addOrderReceipt = logged('customers', 'سند قبض لطلب', addOrderReceipt_);
export const deleteOrder = logged('customers', 'حذف طلب', deleteOrder_);
