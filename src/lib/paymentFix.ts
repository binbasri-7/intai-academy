/**
 * فحص الدفعات قبل الحفظ، وتصحيح عملة حساب طالب ودفعاته وسنداتها.
 *
 * سبب وجوده: سُجلت دفعات 6,700 على حسابات عملتها «ريال سعودي» بينما سعر الدورة
 * 57 ر.س أو 6,700 ر.ي؛ فدخلت الإيرادات 6,700 ر.س بدل 6,700 ر.ي.
 * التصحيح يغير العملة فقط ويبقي المبلغ ورقم السند وحالته وصندوقه، ويعيد بناء أسطر القيد
 * (سطر الصندوق بالعملة الجديدة، وسطر الإيراد بما يعادله بالريال السعودي).
 */
import type { Account, Course, Currency, EntryLine, FinEntry, Payment } from './types';
import { simpleLines } from './finance';
import { num } from './format';

const CUR_NAME: Record<string, string> = { SAR: 'ريال سعودي', YER: 'ريال يمني' };

/** تحذيرات قبل تسجيل دفعة (لا تمنع، تطلب تأكيدا) */
export function paymentWarnings(p: { amount: number; date: string }, acc: { currency: Currency; price: number; discount: number; payments: Payment[] }, course: Pick<Course, 'priceSAR' | 'priceYER'>, today: string): string[] {
  const out: string[] = [];
  const a = Number(p.amount) || 0;
  const due = Math.max(0, (acc.price || 0) - (acc.discount || 0) - acc.payments.reduce((s, x) => s + (Number(x.amount) || 0), 0));
  if (acc.currency === 'SAR' && course.priceYER > 0 && a >= course.priceYER * 0.5 && a > (course.priceSAR || 0) * 5)
    out.push(`المبلغ ${num(a)} قريب من سعر الدورة بالريال اليمني (${num(course.priceYER)}) لكن عملة الحساب ريال سعودي. هل الدفعة بالريال اليمني؟ غيّر عملة الحساب أولا.`);
  else if (acc.currency === 'YER' && course.priceSAR > 0 && a === course.priceSAR && course.priceYER > a * 5)
    out.push(`المبلغ ${num(a)} يساوي سعر الدورة بالريال السعودي لكن عملة الحساب ريال يمني. تأكد من العملة.`);
  else if (due > 0 && a > due * 3) out.push(`المبلغ ${num(a)} ${CUR_NAME[acc.currency] || acc.currency} أكبر بكثير من المتبقي (${num(due)}).`);
  else if (due === 0 && acc.price > 0 && a > acc.price) out.push(`الحساب مسدد بالكامل، والمبلغ أكبر من سعر الدورة.`);
  if (p.date > today) out.push(`تاريخ الدفعة ${p.date} في المستقبل.`);
  return out;
}

/** حسابات يُشتبه أن عملتها خاطئة: عملتها SAR ودفعاتها بحجم سعر الدورة بالريال اليمني */
export function suspectAccounts(accounts: Account[], courses: Map<string, Pick<Course, 'priceSAR' | 'priceYER' | 'name'>>) {
  return accounts.filter((a) => {
    const c = courses.get(a.courseId);
    if (!c || a.currency !== 'SAR' || !(c.priceYER > 0)) return false;
    return (a.payments || []).some((p) => p.amount >= c.priceYER * 0.5 && p.amount > (c.priceSAR || 0) * 5);
  });
}

export interface CorrectionItem {
  paymentId?: string;
  index: number;
  amount: number;
  oldDate: string;
  newDate: string;
  entryId?: string;
  entryStatus?: string;
  entryNumber?: number;
  month?: string;
  newMonth?: string;
  /** شهر القيد أو شهره الجديد مقفل */
  locked: boolean;
  missingEntry: boolean;
  lines?: EntryLine[];
}

export interface CorrectionPlan {
  items: CorrectionItem[];
  blocked: string[];
  oldCurrency: Currency;
  newCurrency: Currency;
  oldPrice: number;
  newPrice: number;
  /** فرق الإيراد بالريال السعودي (القيود المعتمدة فقط): بالسالب = نقص الإيراد */
  postedBaseDelta: number;
}

/**
 * خطة التصحيح (خالصة). dateFixes: تواريخ جديدة لدفعات بعينها (مثل تاريخ مستقبلي خاطئ).
 * القيود في أشهر مقفلة لا تُعدل (يُطلب فتح الشهر أو قيد تسوية).
 */
export function planCorrection(
  acc: Account,
  entries: Map<string, FinEntry>,
  newCurrency: Currency,
  newPrice: number,
  lockedMonths: Set<string>,
  dateFixes: Record<string, string> = {}
): CorrectionPlan {
  const blocked: string[] = [];
  let postedBaseDelta = 0;
  const items = (acc.payments || []).map((p, index): CorrectionItem => {
    const key = p.id || String(index);
    const newDate = dateFixes[key] || p.date;
    const e = p.entryId ? entries.get(p.entryId) : undefined;
    const item: CorrectionItem = { paymentId: p.id, index, amount: p.amount, oldDate: p.date, newDate, entryId: p.entryId, locked: false, missingEntry: !!p.entryId && !e };
    if (!e) return item;
    item.entryStatus = e.status;
    item.entryNumber = e.number;
    item.month = e.month;
    item.newMonth = newDate.slice(0, 7);
    item.locked = lockedMonths.has(e.month) || lockedMonths.has(item.newMonth);
    if (item.locked) blocked.push(`السند ${e.number ?? e.id} في شهر مقفل (${e.month}${item.newMonth !== e.month ? ` → ${item.newMonth}` : ''})`);
    const cash = e.cashAccount || e.lines.find((l) => l.debit > 0)?.account || '';
    const counter = e.lines.find((l) => l.account !== cash)?.account || '';
    if (!cash || !counter) {
      blocked.push(`السند ${e.number ?? e.id} بأسطر غير متوقعة؛ صححه يدويا`);
      return item;
    }
    const names = Object.fromEntries(e.lines.map((l) => [l.account, l.accountName]));
    item.lines = simpleLines('in', cash, counter, p.amount, newCurrency, names, newDate);
    if (e.status === 'posted') {
      const oldBase = e.lines.find((l) => l.account === counter)?.base ?? 0;
      const newBase = item.lines.find((l) => l.account === counter)?.base ?? 0;
      postedBaseDelta += newBase - oldBase;
    }
    return item;
  });
  return { items, blocked, oldCurrency: acc.currency, newCurrency, oldPrice: acc.price, newPrice, postedBaseDelta: Math.round(postedBaseDelta * 100) / 100 };
}
