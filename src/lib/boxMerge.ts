/**
 * دمج حسابي المشقاص (12120002) والعمقي (12120001) في الصندوق الرئيسي (1211001) بأمان:
 * - القيود في الأشهر المفتوحة: تُعاد سطورها إلى الصندوق الرئيسي مع حفظ الحساب الأصلي (origAccount).
 * - القيود في الأشهر المقفلة: لا تُلمس؛ يُنشأ قيد تسوية موثق واحد لكل عملة في شهر مفتوح
 *   ينقل رصيدها المتراكم إلى الصندوق الرئيسي.
 * - التحويلات الداخلية (بين الصندوق الرئيسي والمشقاص/العمقي) تُعلَّم لأنها تصبح حركة داخلية.
 * - لا حذف لأي قيد (بما فيها القيود الافتتاحية). التنفيذ المتكرر لا يكرر شيئا.
 * منطق نقي قابل للاختبار.
 */
import type { EntryLine, FinEntry } from './types';

export const OLD_BOXES = ['12120002', '12120001'];
export const MAIN_BOX = '1211001';

export interface MergeRewrite {
  id: string;
  date: string;
  month: string;
  status: string;
  before: EntryLine[];
  after: EntryLine[];
  internal: boolean;
  cashAccountChange: boolean;
}

export interface MergePlan {
  rewrites: MergeRewrite[];
  /** أرصدة الأشهر المقفلة لكل عملة (مدين − دائن) تُنقل بقيد تسوية */
  lockedBalances: Record<string, number>;
  lockedEntries: number;
  lockedMonths: string[];
  alreadyMerged: number;
  /** أرصدة الحسابين قبل الدمج لكل عملة (المثبت فقط) */
  before: Record<string, number>;
  /** رصيد الصندوق الرئيسي قبل وبعد الدمج (المثبت فقط، شاملا التسوية) */
  mainBefore: Record<string, number>;
  mainAfter: Record<string, number>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const isOld = (a: string) => OLD_BOXES.includes(a);

function add(m: Record<string, number>, k: string, v: number) {
  m[k] = r2((m[k] || 0) + v);
}

export function adjustmentId(currency: string) {
  return `adj_boxmerge_${currency}`;
}

export function planBoxMerge(entries: FinEntry[], lockedMonths: Set<string>): MergePlan {
  const plan: MergePlan = { rewrites: [], lockedBalances: {}, lockedEntries: 0, lockedMonths: [], alreadyMerged: 0, before: {}, mainBefore: {}, mainAfter: {} };
  const lm = new Set<string>();
  for (const e of entries) {
    if (e.id.startsWith('adj_boxmerge_')) {
      plan.alreadyMerged++;
      continue;
    }
    const posted = e.status === 'posted';
    for (const l of e.lines) {
      if (!posted) continue;
      if (isOld(l.account)) add(plan.before, l.currency, l.debit - l.credit);
      if (l.account === MAIN_BOX) add(plan.mainBefore, l.currency, l.debit - l.credit);
    }
    if (!e.lines.some((l) => isOld(l.account))) continue;
    if (e.status === 'rejected') continue;
    if (lockedMonths.has(e.month)) {
      plan.lockedEntries++;
      lm.add(e.month);
      if (posted) for (const l of e.lines) if (isOld(l.account)) add(plan.lockedBalances, l.currency, l.debit - l.credit);
      continue;
    }
    const after = e.lines.map((l) => (isOld(l.account) ? { ...l, account: MAIN_BOX, accountName: 'الصندوق الرئيسي', origAccount: l.account } : l));
    // تحويل داخلي: بعد الدمج يصبح الطرفان الصندوق الرئيسي بنفس العملة
    const internal = e.lines.some((l) => l.account === MAIN_BOX) && after.every((l) => l.account === MAIN_BOX);
    plan.rewrites.push({ id: e.id, date: e.date, month: e.month, status: e.status, before: e.lines, after, internal, cashAccountChange: !!e.cashAccount && isOld(e.cashAccount) });
  }
  plan.lockedMonths = [...lm].sort();
  // رصيد الصندوق الرئيسي بعد الدمج = قبله + كل رصيد الحسابين القديمين (المفتوح بإعادة التوجيه، والمقفل بالتسوية)
  const cur = new Set([...Object.keys(plan.mainBefore), ...Object.keys(plan.before)]);
  for (const c of cur) plan.mainAfter[c] = r2((plan.mainBefore[c] || 0) + (plan.before[c] || 0));
  return plan;
}

/** سطور قيد التسوية لعملة: ينقل الرصيد المقفل من الحساب القديم إلى الصندوق الرئيسي */
export function adjustmentLines(entries: FinEntry[], lockedMonths: Set<string>, currency: string): EntryLine[] {
  const per: Record<string, number> = {};
  for (const e of entries) {
    if (e.status !== 'posted' || !lockedMonths.has(e.month)) continue;
    for (const l of e.lines) if (isOld(l.account) && l.currency === currency) add(per, l.account, l.debit - l.credit);
  }
  const lines: EntryLine[] = [];
  let total = 0;
  for (const [acc, bal] of Object.entries(per)) {
    if (!bal) continue;
    total = r2(total + bal);
    // عكس رصيد الحساب القديم
    lines.push({ account: acc, accountName: '', currency: currency as EntryLine['currency'], debit: bal < 0 ? -bal : 0, credit: bal > 0 ? bal : 0, origAccount: acc });
  }
  if (total) lines.push({ account: MAIN_BOX, accountName: 'الصندوق الرئيسي', currency: currency as EntryLine['currency'], debit: total > 0 ? total : 0, credit: total < 0 ? -total : 0 });
  return lines;
}

/** هل صار رصيد الحسابين القديمين صفرا في المثبت (شرط إيقافهما) */
export function oldBoxesCleared(entries: FinEntry[]) {
  const bal: Record<string, number> = {};
  for (const e of entries) if (e.status === 'posted') for (const l of e.lines) if (isOld(l.account)) add(bal, `${l.account}|${l.currency}`, l.debit - l.credit);
  const left = Object.entries(bal).filter(([, v]) => Math.abs(v) > 0.005);
  const pending = entries.filter((e) => e.status === 'draft' && e.lines.some((l) => isOld(l.account))).length;
  return { cleared: !left.length && !pending, left, pending };
}
