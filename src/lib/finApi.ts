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
export async function createEntry(d: EntryDraft, profile: { name: string; role: Role }): Promise<string> {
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

export async function updateEntry(e: FinEntry, d: EntryDraft, profile: { name: string; role: Role }) {
  const { by, agent } = actor(profile);
  const data = makeEntry({ ...d, number: e.number, by: e.by, createdAt: e.createdAt, status: agent ? 'draft' : d.status, source: e.source });
  await setDoc(doc(db, 'fin_entries', e.id), { ...data, updatedAt: nowISO(), ...(agent ? {} : { editedBy: by }) });
  markDirty();
}

/** اعتماد مسودة: تأخذ رقمها المتسلسل إن لم يكن لها رقم */
export async function approveEntry(id: string, by: string) {
  await runTransaction(db, async (tx) => {
    const eRef = doc(db, 'fin_entries', id);
    const cRef = doc(db, 'counters', 'fin');
    const [e, c] = await Promise.all([tx.get(eRef), tx.get(cRef)]);
    const data = e.data() as FinEntry;
    const patch: Record<string, any> = { status: 'posted', approvedBy: by, updatedAt: nowISO() };
    if (!data.number && c.exists()) {
      const f = counterField(data.type);
      patch.number = c.data()[f];
      tx.update(cRef, { [f]: (c.data()[f] as number) + 1 });
    }
    tx.update(eRef, patch);
  });
  markDirty();
}

export async function deleteEntry(id: string) {
  await deleteDoc(doc(db, 'fin_entries', id));
  markDirty();
}

/* ---------- دليل الحسابات ---------- */
export async function saveFinAccount(a: Omit<FinAccount, 'id'>) {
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
export async function lockMonth(m: string, by: string) {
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
export async function unlockMonth(m: string, lockedMonths: string[]) {
  const b = writeBatch(db);
  lockedMonths.filter((x) => x >= m).forEach((x) => b.update(doc(db, 'fin_months', x), { locked: false }));
  await b.commit();
  markDirty();
}

/* ---------- كتابة جماعية (الترحيل والاستيراد) ---------- */

/** يكتب القيود الناقصة فقط (المعرفات الموجودة تُتجاهل) — آمن للتكرار */
export async function writeEntries(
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
