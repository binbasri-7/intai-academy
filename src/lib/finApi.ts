import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { AI_BY } from './roles';
import type { Balances, EntryType, FinAccount, FinEntry, Role } from './types';
import { applyEntries, BASE_ACCOUNTS, makeEntry, prevMonth, type EntryDraft } from './finance';
import { nowISO } from './format';
import { markDirty } from './session';

const counterField = (t: EntryType): 'receipt' | 'payment' | 'journal' =>
  t === 'receipt' ? 'receipt' : t === 'payment' ? 'payment' : 'journal';

/** من ينفذ العملية: الوكيل الذكي يُسجل دائما باسم "ذكاء اصطناعي" ومسودة */
export function actor(profile: { name: string; role: Role }) {
  const agent = profile.role === 'ai_agent';
  return { by: agent ? AI_BY : profile.name, agent };
}

/** إنشاء سند/قيد جديد برقم متسلسل حسب نوعه */
async function createEntry_(d: EntryDraft, profile: { name: string; role: Role }): Promise<string> {
  const { by, agent } = actor(profile);
  const id = d.id || doc(collection(db, 'fin_entries')).id;
  await runTransaction(db, async (tx) => {
    const cRef = doc(db, 'counters', 'fin');
    const c = agent ? null : await tx.get(cRef);
    let number = d.number;
    // الوكيل الذكي لا يحجز أرقاما؛ يأخذ القيد رقمه عند الاعتماد
    if (number === undefined && c && c.exists()) {
      const f = counterField(d.type);
      number = c.data()[f] as number;
      tx.update(cRef, { [f]: number + 1 });
    }
    tx.set(
      doc(db, 'fin_entries', id),
      makeEntry({ ...d, number, by, status: agent ? 'draft' : d.status, source: d.source || 'manual' })
    );
  });
  markDirty();
  return id;
}

async function updateEntry_(e: FinEntry, d: EntryDraft, profile: { name: string; role: Role }) {
  const { by, agent } = actor(profile);
  const data = makeEntry({ ...d, number: e.number, by: e.by, createdAt: e.createdAt, status: agent ? 'draft' : d.status, source: e.source });
  await setDoc(doc(db, 'fin_entries', e.id), { ...data, updatedAt: nowISO(), ...(agent ? {} : { editedBy: by }) });
  markDirty();
}

/** مرجع المصدر التشغيلي للقيد (الدفعة/البيعة/الطلب/الدين) */
function sourceRef(links: FinEntry['links']) {
  const l = links || {};
  if (l.enrollmentId) return { ref: doc(db, 'accounts', l.enrollmentId), field: 'payments' as const };
  if (l.saleId) return { ref: doc(db, 'sales', l.saleId), field: 'receipts' as const };
  if (l.orderId) return { ref: doc(db, 'orders', l.orderId), field: 'receipts' as const };
  if (l.debtId) return { ref: doc(db, 'debts', l.debtId), field: 'payments' as const };
  return null;
}

/**
 * تثبيت قيد معلق (مسودة) باعتماد صريح من المحاسب أو الإدارة أو نائب المدير: يأخذ رقمه المتسلسل
 * إن لم يكن له رقم، ويمكن تحديد الصندوق. يُحدَّث نفس المرجع (لا يُنشأ سند جديد) ويُزال وسم "معلق"
 * من الدفعة/البيعة/الطلب/الدين الأصلي.
 */
async function approveEntry_(id: string, by: string, opts?: { cashAccount?: string }) {
  await runTransaction(db, async (tx) => {
    const eRef = doc(db, 'fin_entries', id);
    const cRef = doc(db, 'counters', 'fin');
    const [e, c] = await Promise.all([tx.get(eRef), tx.get(cRef)]);
    if (!e.exists()) throw new Error('القيد غير موجود');
    const data = e.data() as FinEntry;
    if (data.status === 'posted') return; // آمن للتكرار (نقرتان أو جهازان)
    if (data.status === 'rejected') throw new Error('القيد مرفوض. أعد فتحه للمعالجة أولا.');
    const src = sourceRef(data.links);
    const srcSnap = src ? await tx.get(src.ref) : null;

    const patch: Record<string, any> = { status: 'posted', approvedBy: by, approvedAt: nowISO(), updatedAt: nowISO() };
    if (!data.number && c.exists()) {
      const f = counterField(data.type);
      patch.number = c.data()[f];
      tx.update(cRef, { [f]: (c.data()[f] as number) + 1 });
    }
    if (opts?.cashAccount && data.cashAccount && opts.cashAccount !== data.cashAccount) {
      patch.lines = data.lines.map((l) => (l.account === data.cashAccount ? { ...l, account: opts.cashAccount!, accountName: '' } : l));
      patch.accounts = [...new Set((patch.lines as FinEntry['lines']).map((l) => l.account))];
      patch.cashAccount = opts.cashAccount;
    }
    tx.update(eRef, patch);

    if (src && srcSnap?.exists()) {
      const d = srcSnap.data() as any;
      tx.update(src.ref, {
        [src.field]: (d[src.field] || []).map((p: any) =>
          p.entryId === id ? { ...p, pending: false, rejected: false, ...(patch.number && src.field === 'payments' && 'receiptNo' in p ? { receiptNo: p.receiptNo || patch.number } : {}) } : p
        ),
      });
    }
  });
  markDirty();
}

/**
 * رفض قيد معلق بسبب إلزامي: لا يُحذف الأصل، ويُوسم المصدر التشغيلي "مرفوض" مع السبب
 * ليظهر للإدارة والمالك للمعالجة (تصحيح ثم إعادة فتح، أو حذف من الإدارة).
 */
async function rejectEntry_(id: string, by: string, reason: string) {
  if (!reason.trim()) throw new Error('سبب الرفض إلزامي');
  await runTransaction(db, async (tx) => {
    const eRef = doc(db, 'fin_entries', id);
    const e = await tx.get(eRef);
    if (!e.exists()) throw new Error('القيد غير موجود');
    const data = e.data() as FinEntry;
    if (data.status !== 'draft') throw new Error('يُرفض القيد المعلق فقط');
    const src = sourceRef(data.links);
    const srcSnap = src ? await tx.get(src.ref) : null;
    tx.update(eRef, { status: 'rejected', rejectedBy: by, rejectedAt: nowISO(), rejectReason: reason.trim(), updatedAt: nowISO() });
    if (src && srcSnap?.exists()) {
      const d = srcSnap.data() as any;
      tx.update(src.ref, { [src.field]: (d[src.field] || []).map((p: any) => (p.entryId === id ? { ...p, rejected: true, rejectReason: reason.trim() } : p)) });
    }
  });
  markDirty();
}

/** إعادة قيد مرفوض إلى المعلق بعد معالجته */
async function reopenEntry_(id: string, by: string) {
  await runTransaction(db, async (tx) => {
    const eRef = doc(db, 'fin_entries', id);
    const e = await tx.get(eRef);
    const data = e.data() as FinEntry;
    if (data.status !== 'rejected') return;
    const src = sourceRef(data.links);
    const srcSnap = src ? await tx.get(src.ref) : null;
    tx.update(eRef, { status: 'draft', reopenedBy: by, updatedAt: nowISO() });
    if (src && srcSnap?.exists()) {
      const d = srcSnap.data() as any;
      tx.update(src.ref, { [src.field]: (d[src.field] || []).map((p: any) => (p.entryId === id ? { ...p, rejected: false, pending: true } : p)) });
    }
  });
  markDirty();
}

async function deleteEntry_(id: string) {
  await deleteDoc(doc(db, 'fin_entries', id));
  markDirty();
}

/* ---------- دليل الحسابات ---------- */
async function saveFinAccount_(a: Omit<FinAccount, 'id'>) {
  await setDoc(doc(db, 'fin_accounts', a.number), { ...a });
  markDirty();
}

/** يضيف الحسابات الأساسية الناقصة فقط (لا يغير الموجود) */
export async function ensureBaseAccounts(existing: Set<string>) {
  const missing = BASE_ACCOUNTS.filter((a) => !existing.has(a.number));
  if (!missing.length) return 0;
  const b = writeBatch(db);
  missing.forEach((a) => b.set(doc(db, 'fin_accounts', a.number), a));
  await b.commit();
  return missing.length;
}

export async function ensureCounters(init: { receipt: number; payment: number; journal: number }) {
  const ref = doc(db, 'counters', 'fin');
  const s = await getDoc(ref);
  if (!s.exists()) await setDoc(ref, init);
  else {
    // لا ننقص العداد أبدا
    const cur = s.data() as typeof init;
    const next = {
      receipt: Math.max(cur.receipt || 0, init.receipt),
      payment: Math.max(cur.payment || 0, init.payment),
      journal: Math.max(cur.journal || 0, init.journal),
    };
    if (next.receipt !== cur.receipt || next.payment !== cur.payment || next.journal !== cur.journal) await setDoc(ref, next);
  }
}

/* ---------- إقفال الأشهر ---------- */

/**
 * إقفال شهر: يحسب أرصدة الإقفال التراكمية = إقفال الشهر السابق + قيود هذا الشهر المعتمدة.
 * يشترط أن يكون الشهر السابق مقفلا، أو ألا توجد قيود قبله.
 */
async function lockMonth_(m: string, by: string) {
  const prev = prevMonth(m);
  const prevSnap = await getDoc(doc(db, 'fin_months', prev));
  let base: Balances = {};
  if (prevSnap.exists() && prevSnap.data().locked) base = prevSnap.data().closing || {};
  else {
    const before = await getDocs(query(collection(db, 'fin_entries'), where('month', '<', m)));
    if (!before.empty) throw new Error(`يجب إقفال الشهر السابق (${prev}) أولا.`);
  }
  const entries = await getDocs(query(collection(db, 'fin_entries'), where('month', '==', m)));
  const list = entries.docs.map((d) => d.data() as FinEntry);
  const drafts = list.filter((e) => e.status === 'draft').length;
  if (drafts) throw new Error(`في هذا الشهر ${drafts} مسودة غير معتمدة. اعتمدها أو احذفها قبل الإقفال.`);
  const closing = applyEntries(base, list);
  await setDoc(doc(db, 'fin_months', m), { locked: true, lockedBy: by, lockedAt: nowISO(), closing });
  markDirty();
}

/** فتح شهر يفتح معه كل الأشهر التي بعده (لأن أرصدتها مبنية عليه) */
async function unlockMonth_(m: string, lockedMonths: string[]) {
  const b = writeBatch(db);
  lockedMonths.filter((x) => x >= m).forEach((x) => b.update(doc(db, 'fin_months', x), { locked: false }));
  await b.commit();
  markDirty();
}

/* ---------- كتابة جماعية (الترحيل والاستيراد) ---------- */

/** يكتب القيود الناقصة فقط (المعرفات الموجودة تُتجاهل) — آمن للتكرار */
async function writeEntries_(
  items: { id: string; data: Omit<FinEntry, 'id'> }[],
  existingIds: Set<string>,
  onProgress?: (done: number, total: number) => void
) {
  const todo = items.filter((i) => !existingIds.has(i.id));
  let done = 0;
  const CHUNK = 8;
  for (let i = 0; i < todo.length; i += CHUNK) {
    await Promise.all(
      todo.slice(i, i + CHUNK).map(async (it) => {
        await setDoc(doc(db, 'fin_entries', it.id), it.data);
        done++;
      })
    );
    onProgress?.(done, todo.length);
  }
  markDirty();
  return { written: done, skipped: items.length - todo.length };
}

export async function existingEntryIds(filter?: [string, string]) {
  const q = filter ? query(collection(db, 'fin_entries'), where(filter[0], '==', filter[1])) : collection(db, 'fin_entries');
  const s = await getDocs(q);
  return new Set(s.docs.map((d) => d.id));
}

/** حجز مجموعة أرقام متسلسلة للسندات (للاستيراد الجماعي) */
export async function reserveNumbers(need: { receipt: number; payment: number; journal: number }) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, 'counters', 'fin');
    const s = await tx.get(ref);
    if (!s.exists()) return null;
    const c = s.data() as { receipt: number; payment: number; journal: number };
    tx.update(ref, { receipt: c.receipt + need.receipt, payment: c.payment + need.payment, journal: c.journal + need.journal });
    return { ...c };
  });
}

/* ---------- دليل العملات ---------- */
import type { CurrencyDef } from './currency';
import { logged } from './audit';

async function saveCurrency_(c: CurrencyDef) {
  const { id, ...data } = c;
  await setDoc(doc(db, 'currencies', id || c.code), JSON.parse(JSON.stringify({ ...data, updatedAt: nowISO() })));
  markDirty();
}

export async function seedCurrencies(list: CurrencyDef[]) {
  const b = writeBatch(db);
  list.forEach(({ id, ...c }) => b.set(doc(db, 'currencies', id), c));
  await b.commit();
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const createEntry = logged('finance', 'إنشاء قيد', createEntry_);
export const updateEntry = logged('finance', 'تعديل قيد', updateEntry_);
export const approveEntry = logged('finance', 'اعتماد قيد', approveEntry_);
export const rejectEntry = logged('finance', 'رفض قيد', rejectEntry_);
export const reopenEntry = logged('finance', 'إعادة فتح قيد', reopenEntry_);
export const deleteEntry = logged('finance', 'حذف قيد', deleteEntry_);
export const saveFinAccount = logged('finance', 'حفظ حساب في الدليل', saveFinAccount_);
export const lockMonth = logged('finance', 'إقفال شهر', lockMonth_);
export const unlockMonth = logged('finance', 'فتح شهر مقفل', unlockMonth_);
export const writeEntries = logged('finance', 'كتابة قيود دفعة واحدة', writeEntries_);
export const saveCurrency = logged('finance', 'حفظ عملة', saveCurrency_);
