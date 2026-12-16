/**
 * البوفيه — طبقة البيانات. صندوق البوفيه منفصل تماما: تحصيلاته ومشترياته لا تسقط في الصندوق الرئيسي
 * أو النثريات ولو كانت نقدا. التمويل من الأكاديمية مستحق على البوفيه (يُلغى في التقارير المجمعة).
 * كل الأثر المالي قيود معلقة للمحاسب.
 */
import { collection, doc, getDocs, query, runTransaction, where, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { nowISO } from './format';
import { ACC, makeEntry } from './finance';
import { applyBoxMove, r2, rq, validQty, weightedAvg, type BoxMove, type BoxState, type BufItem, type CountLineInput, type CountSummary } from './buffet';
import { markDirty } from './session';
import type { EntryLine } from './types';
import { logged } from './audit';

type Me = { id: string; name: string };
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-5);
const clean = <T,>(o: T) => JSON.parse(JSON.stringify(o)) as T;
const STATE = () => doc(db, 'buf_state', 'main');
export const BUF_CUR = 'YER';

export interface BufState extends BoxState {
  lastCountId?: string;
  lastCountTo?: string;
  currency: string;
}

export interface PurchaseLine {
  itemId: string;
  name: string;
  qty: number;
  unitsPerPack?: number;
  packs?: number;
  totalCost: number;
  unitCost: number;
}
export interface BufPurchase {
  id: string;
  date: string;
  supplier?: string;
  invoiceNo?: string;
  attachmentId?: string;
  lines: PurchaseLine[];
  total: number;
  funding: 'cash' | 'academy';
  by: string;
  createdAt: string;
  entryIds: string[];
}
export interface BufCount {
  id: string;
  from: string;
  to: string;
  prevId: string | null;
  status: 'draft' | 'confirmed' | 'reversed';
  inputs: Omit<CountLineInput, 'item'>[] & { itemId?: string }[];
  collected: number | null;
  excessResolved: Record<string, string>;
  summary?: CountSummary;
  by: string;
  confirmedBy?: string;
  confirmedAt?: string;
  entryId?: string;
  updatedAt: string;
}
export interface BufMove {
  id: string;
  kind: BoxMove | 'sale';
  amount: number;
  before: BoxState;
  after: BoxState;
  reason?: string;
  ref?: string;
  entryIds: string[];
  by: string;
  at: string;
}

const L = (account: string, debit: number, credit: number, note?: string): EntryLine => ({ account, accountName: '', currency: BUF_CUR, debit: r2(debit), credit: r2(credit), ...(note ? { note } : {}) });

/* ===================== الأصناف ===================== */

async function saveItem_(me: Me, it: Omit<BufItem, 'id' | 'stock' | 'avgCost'> & { id?: string }) {
  if (!it.name.trim()) throw new Error('اسم الصنف');
  const ref = it.id ? doc(db, 'buf_items', it.id) : doc(collection(db, 'buf_items'));
  await runTransaction(db, async (tx) => {
    const ex = await tx.get(ref);
    const base = ex.exists() ? ex.data() : { stock: 0, avgCost: 0, createdAt: nowISO() };
    tx.set(ref, clean({ ...base, ...it, id: undefined, updatedBy: me.name, updatedAt: nowISO() }));
  });
  markDirty();
}

/** تغيير سعر البيع بتاريخ سريان (يُحفظ التاريخ ولا يُعدل السابق) */
async function addPrice_(me: Me, item: BufItem, from: string, price: number) {
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'buf_items', item.id);
    const s = (await tx.get(ref)).data() as BufItem;
    tx.update(ref, { prices: [...(s.prices || []).filter((p) => p.from !== from), { from, price, by: me.name }] });
  });
}

/* ===================== المرفقات (بلا Storage: صورة مضغوطة) ===================== */

export async function compressImage(file: File, max = 1200): Promise<string> {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  let q = 0.7;
  let data = c.toDataURL('image/jpeg', q);
  while (data.length > 700_000 && q > 0.3) data = c.toDataURL('image/jpeg', (q -= 0.15));
  if (data.length > 900_000) throw new Error('الصورة كبيرة جدا');
  return data;
}

/* ===================== المشتريات ===================== */

/**
 * شراء (فاتورة بعدة أصناف): يزيد المخزون مرة واحدة ويحدّث متوسط التكلفة المرجح.
 * الدفع من نقد البوفيه أو تموله الأكاديمية مباشرة. الشراء بتاريخ داخل فترة جرد معتمدة يُمنع (يتطلب إعادة تسوية).
 */
async function addPurchase_(me: Me, p: Omit<BufPurchase, 'id' | 'by' | 'createdAt' | 'entryIds' | 'total'>, attachment?: string, opId = rid()) {
  if (!p.lines.length) throw new Error('أضف صنفا واحدا على الأقل');
  const ref = doc(db, 'buf_purchases', `pur_${opId}`);
  const total = r2(p.lines.reduce((a, l) => a + l.totalCost, 0));
  await runTransaction(db, async (tx) => {
    if ((await tx.get(ref)).exists()) return;
    const st = await tx.get(STATE());
    const state = (st.exists() ? st.data() : { cash: 0, funding: 0, currency: BUF_CUR }) as BufState;
    if (state.lastCountTo && p.date <= state.lastCountTo) throw new Error(`التاريخ داخل فترة جرد معتمدة (حتى ${state.lastCountTo}). يتطلب إعادة تسوية من مخوّل.`);
    const items = await Promise.all(p.lines.map((l) => tx.get(doc(db, 'buf_items', l.itemId))));
    const kind: BoxMove = p.funding === 'cash' ? 'purchase_cash' : 'purchase_funded';
    const after = applyBoxMove(state, kind, total);
    if (after.error) throw new Error(after.error);
    // المخزون ومتوسط التكلفة (الصنف الواحد قد يتكرر في الفاتورة)
    const agg = new Map<string, { stock: number; avg: number; precision: number }>();
    items.forEach((s, i) => {
      if (!s.exists()) throw new Error(`الصنف ${p.lines[i].name} غير موجود`);
      if (!agg.has(s.id)) agg.set(s.id, { stock: s.data().stock || 0, avg: s.data().avgCost || 0, precision: s.data().precision || 0 });
    });
    p.lines.forEach((l) => {
      const a = agg.get(l.itemId)!;
      if (!(l.qty > 0) || !validQty(l.qty, a.precision)) throw new Error(`كمية ${l.name} غير صحيحة`);
      a.avg = weightedAvg(a.stock, a.avg, l.qty, l.totalCost);
      a.stock = rq(a.stock + l.qty, a.precision);
    });
    agg.forEach((a, id) => tx.update(doc(db, 'buf_items', id), { stock: a.stock, avgCost: a.avg }));
    const entryIds: string[] = [];
    const desc = `مشتريات البوفيه${p.invoiceNo ? ` فاتورة ${p.invoiceNo}` : ''}${p.supplier ? ` - ${p.supplier}` : ''}`;
    if (p.funding === 'cash') {
      const id = `buf_pur_${opId}`;
      entryIds.push(id);
      tx.set(doc(db, 'fin_entries', id), makeEntry({ type: 'payment', date: p.date, lines: [L(ACC.buffetStock, total, 0), L(ACC.buffetBox, 0, total)], cashAccount: ACC.buffetBox, notes: desc, source: 'buffet', status: 'draft', by: me.name, links: { bufId: ref.id } }));
    } else {
      // البوفيه: مخزون مقابل تمويل مستحق للأكاديمية
      const a = `buf_pur_${opId}_b`;
      // الأكاديمية: مستحق على البوفيه مقابل صندوق عام يحدده المحاسب عند التثبيت
      const h = `buf_pur_${opId}_h`;
      entryIds.push(a, h);
      tx.set(doc(db, 'fin_entries', a), makeEntry({ type: 'journal', date: p.date, lines: [L(ACC.buffetStock, total, 0), L(ACC.buffetFunding, 0, total)], notes: `${desc} (دفعته الأكاديمية)`, source: 'buffet', status: 'draft', by: me.name, links: { bufId: ref.id } }));
      tx.set(doc(db, 'fin_entries', h), makeEntry({ type: 'payment', date: p.date, lines: [L(ACC.buffetDue, total, 0), L(ACC.suspense, 0, total)], cashAccount: ACC.suspense, notes: `${desc}: دفعته الأكاديمية عن البوفيه (اختر الصندوق)`, source: 'buffet', status: 'draft', by: me.name, links: { bufId: ref.id } }));
    }
    if (attachment) {
      const att = doc(db, 'buf_attachments', `att_${opId}`);
      tx.set(att, { data: attachment, purchaseId: ref.id, by: me.name, at: nowISO() });
    }
    tx.set(ref, clean({ ...p, total, attachmentId: attachment ? `att_${opId}` : undefined, by: me.name, createdAt: nowISO(), entryIds }));
    tx.set(STATE(), { ...state, cash: after.cash, funding: after.funding });
    tx.set(doc(db, 'buf_moves', `mv_pur_${opId}`), { kind, amount: total, before: { cash: state.cash, funding: state.funding }, after: { cash: after.cash, funding: after.funding }, ref: ref.id, entryIds, by: me.name, at: nowISO() });
  });
  markDirty();
}

/* ===================== حركات الصندوق ===================== */

/**
 * عهدة من صندوق عام، سداد تمويل للأكاديمية، أو تسوية تمويل (الإدارة).
 * العهدة والسداد تحويلات داخلية متوازنة بانتظار الاعتماد، وليست إيرادا أو مصروفا.
 */
async function boxMove_(me: Me, kind: 'custody' | 'repay' | 'waive', amount: number, reason: string, opId = rid()) {
  if (!reason.trim()) throw new Error('البيان/السبب إلزامي');
  const mRef = doc(db, 'buf_moves', `mv_${kind}_${opId}`);
  await runTransaction(db, async (tx) => {
    if ((await tx.get(mRef)).exists()) return;
    const st = await tx.get(STATE());
    const state = (st.exists() ? st.data() : { cash: 0, funding: 0, currency: BUF_CUR }) as BufState;
    const after = applyBoxMove(state, kind, amount);
    if (after.error) throw new Error(after.error);
    const date = nowISO().slice(0, 10);
    const ids: string[] = [];
    const put = (id: string, type: 'journal' | 'receipt' | 'payment', lines: EntryLine[], notes: string, cashAccount?: string) => {
      ids.push(id);
      tx.set(doc(db, 'fin_entries', id), makeEntry({ type, date, lines, cashAccount, notes, source: 'buffet', status: 'draft', by: me.name, links: { bufId: mRef.id } }));
    };
    if (kind === 'custody') {
      put(`buf_${opId}_b`, 'receipt', [L(ACC.buffetBox, amount, 0), L(ACC.buffetFunding, 0, amount)], `عهدة للبوفيه: ${reason}`, ACC.buffetBox);
      put(`buf_${opId}_h`, 'payment', [L(ACC.buffetDue, amount, 0), L(ACC.suspense, 0, amount)], `عهدة للبوفيه من صندوق عام (اختر الصندوق): ${reason}`, ACC.suspense);
    } else if (kind === 'repay') {
      put(`buf_${opId}_b`, 'payment', [L(ACC.buffetFunding, amount, 0), L(ACC.buffetBox, 0, amount)], `سداد تمويل البوفيه للأكاديمية: ${reason}`, ACC.buffetBox);
      put(`buf_${opId}_h`, 'receipt', [L(ACC.suspense, amount, 0), L(ACC.buffetDue, 0, amount)], `استلام سداد تمويل البوفيه (اختر الصندوق): ${reason}`, ACC.suspense);
    } else {
      put(`buf_${opId}_w`, 'journal', [L(ACC.buffetFunding, amount, 0), L(ACC.buffetDue, 0, amount)], `تسوية تمويل البوفيه بقرار الإدارة: ${reason}`);
    }
    tx.set(STATE(), { ...state, cash: after.cash, funding: after.funding });
    tx.set(mRef, { kind, amount, before: { cash: state.cash, funding: state.funding }, after: { cash: after.cash, funding: after.funding }, reason, entryIds: ids, by: me.name, at: nowISO() });
  });
  markDirty();
}

/** بيع مسجل فرديا (اختياري): يخرج من المخزون فورا، ويُحسب في الجرد مرة واحدة */
async function recordSale_(me: Me, item: BufItem, qty: number, amount: number, opId = rid()) {
  const mRef = doc(db, 'buf_moves', `mv_sale_${opId}`);
  await runTransaction(db, async (tx) => {
    if ((await tx.get(mRef)).exists()) return;
    const [st, it] = await Promise.all([tx.get(STATE()), tx.get(doc(db, 'buf_items', item.id))]);
    const state = (st.exists() ? st.data() : { cash: 0, funding: 0, currency: BUF_CUR }) as BufState;
    const cur = it.data() as BufItem;
    if (!validQty(qty, cur.precision) || qty <= 0 || qty > cur.stock + 1e-9) throw new Error('الكمية غير صحيحة أو أكبر من المخزون');
    const after = applyBoxMove(state, 'collect', amount);
    const date = nowISO().slice(0, 10);
    const id = `buf_sale_${opId}`;
    const cost = r2(qty * cur.avgCost);
    tx.set(doc(db, 'fin_entries', id), makeEntry({ type: 'compound', date, lines: [L(ACC.buffetBox, amount, 0), L(ACC.revBuffet, 0, amount), L(ACC.buffetCogs, cost, 0), L(ACC.buffetStock, 0, cost)], cashAccount: ACC.buffetBox, notes: `بيع بوفيه مسجل: ${cur.name} × ${qty}`, source: 'buffet', status: 'draft', by: me.name, links: { bufId: mRef.id } }));
    tx.update(it.ref, { stock: rq(cur.stock - qty, cur.precision) });
    tx.set(STATE(), { ...state, cash: after.cash, funding: after.funding });
    tx.set(mRef, { kind: 'sale', itemId: item.id, qty, amount, date, before: { cash: state.cash, funding: state.funding }, after: { cash: after.cash, funding: after.funding }, entryIds: [id], by: me.name, at: nowISO() });
  });
  markDirty();
}

/* ===================== الجرد ===================== */

async function saveCountDraft_(me: Me, c: Omit<BufCount, 'by' | 'updatedAt' | 'status'> & { status?: BufCount['status'] }) {
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'buf_counts', c.id);
    const ex = await tx.get(ref);
    if (ex.exists() && ex.data().status !== 'draft') throw new Error('الجرد معتمد ولا يُعدل. التصحيح بعكس موثق.');
    tx.set(ref, clean({ ...c, status: 'draft', by: me.name, updatedAt: nowISO() }));
  });
}

/**
 * اعتماد الجرد: يقفل الفترة، يحدّث المخزون للفعلي مرة واحدة، يضيف المحصل لنقد البوفيه،
 * وينشئ قيد تسوية معلقا للمحاسب. إعادة الاعتماد لا تكرر شيئا (الحالة confirmed).
 */
async function confirmCount_(me: Me, c: BufCount, summary: CountSummary) {
  if (summary.errors.length) throw new Error(summary.errors[0]);
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'buf_counts', c.id);
    const [ex, st] = await Promise.all([tx.get(ref), tx.get(STATE())]);
    if (ex.exists() && ex.data().status === 'confirmed') return;
    const state = (st.exists() ? st.data() : { cash: 0, funding: 0, currency: BUF_CUR }) as BufState;
    if ((state.lastCountId || null) !== (c.prevId || null)) throw new Error('اعتُمد جرد آخر لهذه الفترة. حدّث الصفحة وابدأ من الجرد الأخير.');
    const items = await Promise.all(c.inputs.map((x: any) => tx.get(doc(db, 'buf_items', x.itemId))));
    items.forEach((s, i) => {
      const inp: any = c.inputs[i];
      tx.update(s.ref, { stock: inp.actual });
    });
    const after = summary.cashIn > 0 ? applyBoxMove(state, 'collect', summary.cashIn) : { ...state };
    const stockOut = r2(summary.costSold + summary.costConsumed + summary.costWaste + summary.costHospitality + summary.costReturns);
    const lines: EntryLine[] = [];
    if (summary.cashIn > 0) lines.push(L(ACC.buffetBox, summary.cashIn, 0, 'المحصل عند الجرد'));
    if (summary.diff < 0) lines.push(L(ACC.buffetShort, -summary.diff, 0, 'عجز تحصيل'));
    if (summary.diff > 0) lines.push(L(ACC.buffetExcess, 0, summary.diff, 'زيادة تحصيل'));
    if (summary.inferred > 0) lines.push(L(ACC.revBuffet, 0, summary.inferred, 'مبيعات تقديرية من الجرد'));
    if (summary.costSold > 0) lines.push(L(ACC.buffetCogs, summary.costSold, 0));
    if (summary.costConsumed > 0) lines.push(L(ACC.buffetConsumed, summary.costConsumed, 0));
    if (summary.costWaste + summary.costReturns > 0) lines.push(L(ACC.buffetWaste, summary.costWaste + summary.costReturns, 0));
    if (summary.costHospitality > 0) lines.push(L(ACC.hospitality, summary.costHospitality, 0));
    if (stockOut > 0) lines.push(L(ACC.buffetStock, 0, stockOut));
    const entryId = `buf_count_${c.id}`;
    if (lines.length) tx.set(doc(db, 'fin_entries', entryId), makeEntry({ type: 'compound', date: c.to, lines, cashAccount: summary.cashIn > 0 ? ACC.buffetBox : undefined, notes: `تسوية جرد البوفيه ${c.from} - ${c.to}`, source: 'buffet', status: 'draft', by: me.name, links: { bufId: c.id } }));
    tx.set(ref, clean({ ...c, status: 'confirmed', summary, entryId: lines.length ? entryId : undefined, confirmedBy: me.name, confirmedAt: nowISO(), updatedAt: nowISO() }));
    tx.set(STATE(), { ...state, cash: after.cash, funding: after.funding, lastCountId: c.id, lastCountTo: c.to });
    if (summary.cashIn > 0) tx.set(doc(db, 'buf_moves', `mv_count_${c.id}`), { kind: 'collect', amount: summary.cashIn, before: { cash: state.cash, funding: state.funding }, after: { cash: after.cash, funding: after.funding }, ref: c.id, entryIds: [entryId], by: me.name, at: nowISO() });
  });
  markDirty();
}

/** المشتريات والمبيعات المسجلة في الفترة لكل صنف */
export async function periodMoves(fromExclusive: string | undefined, to: string) {
  const pq = fromExclusive ? query(collection(db, 'buf_purchases'), where('date', '>', fromExclusive)) : collection(db, 'buf_purchases');
  const sq = fromExclusive ? query(collection(db, 'buf_moves'), where('kind', '==', 'sale')) : query(collection(db, 'buf_moves'), where('kind', '==', 'sale'));
  const [ps, ss] = await Promise.all([getDocs(pq), getDocs(sq)]);
  const purchased = new Map<string, { qty: number; cost: number }>();
  ps.docs.forEach((d) => {
    const p = d.data() as BufPurchase;
    if (p.date > to) return;
    p.lines.forEach((l) => {
      const x = purchased.get(l.itemId) || { qty: 0, cost: 0 };
      purchased.set(l.itemId, { qty: x.qty + l.qty, cost: x.cost + l.totalCost });
    });
  });
  const sold = new Map<string, { qty: number; amount: number }>();
  ss.docs.forEach((d) => {
    const m = d.data() as any;
    if ((fromExclusive && m.date <= fromExclusive) || m.date > to) return;
    const x = sold.get(m.itemId) || { qty: 0, amount: 0 };
    sold.set(m.itemId, { qty: x.qty + m.qty, amount: x.amount + m.amount });
  });
  return { purchased, sold };
}

async function deleteDraftCount_(id: string) {
  const b = writeBatch(db);
  b.delete(doc(db, 'buf_counts', id));
  await b.commit();
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const saveItem = logged('buffet', 'حفظ صنف', saveItem_);
export const addPrice = logged('buffet', 'تعديل سعر صنف', addPrice_);
export const addPurchase = logged('buffet', 'تسجيل مشتريات', addPurchase_);
export const boxMove = logged('buffet', 'حركة صندوق البوفيه', boxMove_);
export const recordSale = logged('buffet', 'تسجيل مبيعات', recordSale_);
export const saveCountDraft = logged('buffet', 'حفظ جرد (مسودة)', saveCountDraft_);
export const confirmCount = logged('buffet', 'تأكيد جرد', confirmCount_);
export const deleteDraftCount = logged('buffet', 'حذف جرد مسودة', deleteDraftCount_);
