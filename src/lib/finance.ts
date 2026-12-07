import type {
  AccountKind,
  Balances,
  Course,
  EntryLine,
  EntrySource,
  EntryType,
  FinAccount,
  FinCurrency,
  FinEntry,
  Settings,
} from './types';
import { nowISO } from './format';
import { BASE_CURRENCY, activeCurrencies, currencyOf, nameOf, toBase } from './currency';

/* ===================== ثوابت الحسابات ===================== */

/** أرقام الحسابات الأساسية التي يعتمد عليها النظام */
export const ACC = {
  /** الصندوق الرئيسي = حساب الأكاديمية في مصرف المشقاص (254304583) */
  mainBox: '1211001',
  /** صندوق النثريات = النقد */
  pettyBox: '1211003',
  // حسابات قديمة أُلغيت (المشقاص صار هو الصندوق الرئيسي)؛ تبقى للدمج فقط
  banksGroup: '1212',
  omqi: '12120001',
  mashqas: '12120002',
  exchange: '12510003',
  suspense: '12510004',
  partnerAhmed: '2520006',
  debtsIn: '12310002',
  debtsOut: '2210001',
  revInPerson: '4210003',
  revOnline: '4210004',
  revDiploma: '4210006',
  revProducts: '4210009',
} as const;

/** العملات المفعلة في دليل العملات (للأعمدة والاختيارات) */
export const finCurrencies = (): FinCurrency[] => activeCurrencies();
/** المفتاح الذي يُحفظ تحته المعادل بالسعودي في الأرصدة */
export const BASE_KEY = 'BASE';

export const KIND_LABEL: Record<AccountKind, string> = {
  asset: 'أصول',
  liability: 'خصوم',
  equity: 'حقوق ملكية',
  revenue: 'إيرادات',
  expense: 'مصروفات',
};

export const TYPE_LABEL: Record<EntryType, string> = {
  receipt: 'سند قبض',
  payment: 'سند صرف',
  journal: 'قيد بسيط',
  compound: 'قيد مزدوج',
  transfer: 'تحويل',
  exchange: 'مصارفة',
  opening: 'قيد افتتاحي',
};

export const SOURCE_LABEL: Record<EntrySource, string> = {
  archive: 'الأرشيف',
  manual: 'يدوي',
  course: 'دفعة دورة',
  sale: 'بيع منتج',
  service: 'خدمة عميل',
  bank: 'كشف مصرف',
  opening: 'افتتاحي',
};

/** نوع الحساب من رقمه (نفس ترقيم الدليل القديم) */
export function kindOf(num: string): AccountKind {
  if (num.startsWith('1')) return 'asset';
  if (num.startsWith('21') || num.startsWith('25')) return 'equity';
  if (num.startsWith('2')) return 'liability';
  if (num.startsWith('3')) return 'expense';
  return 'revenue';
}

/** حسابات أساسية تُضاف للدليل إن لم تكن موجودة */
export const BASE_ACCOUNTS: Omit<FinAccount, 'id'>[] = [
  { number: '1', name: 'الأصول', parent: null, kind: 'asset', group: true, active: true },
  { number: '12', name: 'الأصول المتداولة', parent: '1', kind: 'asset', group: true, active: true },
  { number: '121', name: 'الأموال الجاهزة', parent: '12', kind: 'asset', group: true, active: true },
  { number: '1211', name: 'الصناديق', parent: '121', kind: 'asset', group: true, active: true },
  { number: ACC.mainBox, name: 'الصندوق الرئيسي', parent: '1211', kind: 'asset', group: false, cash: 'box', active: true, note: 'حساب الأكاديمية في مصرف المشقاص رقم 254304583 (كان العمقي سابقا)' },
  { number: ACC.pettyBox, name: 'صندوق النثريات', parent: '1211', kind: 'asset', group: false, cash: 'box', active: true, note: 'النقد' },
  { number: '125', name: 'حسابات مدينة اخرى', parent: '12', kind: 'asset', group: true, active: true },
  { number: '1251', name: 'حسابات وسيطة', parent: '125', kind: 'asset', group: true, active: true },
  { number: ACC.exchange, name: 'وسيط الصرافة (مركز العملات)', parent: '1251', kind: 'asset', group: false, active: true, note: 'يوازن عمليات بيع وشراء العملات؛ رصيده بكل عملة يمثل فرق المصارفة' },
  { number: ACC.suspense, name: 'مبالغ معلقة قيد التثبيت', parent: '1251', kind: 'asset', group: false, active: true, note: 'المبالغ المستلمة بطريقة غير النقد والمشقاص، وغير المصنفة، حتى يثبتها المحاسب أو الإدارة' },
  { number: '123', name: 'المدينون', parent: '12', kind: 'asset', group: true, active: true },
  { number: '1231', name: 'مدينون أفراد', parent: '123', kind: 'asset', group: true, active: true },
  { number: ACC.debtsIn, name: 'ديون لنا (سلف وذمم مدينة)', parent: '1231', kind: 'asset', group: false, active: true, note: 'المبالغ المصروفة سلفا لأشخاص أو المستحقة لنا' },
  { number: '2', name: 'الخصوم', parent: null, kind: 'liability', group: true, active: true },
  { number: '22', name: 'الخصوم المتداولة', parent: '2', kind: 'liability', group: true, active: true },
  { number: '221', name: 'الدائنون', parent: '22', kind: 'liability', group: true, active: true },
  { number: ACC.debtsOut, name: 'ديون علينا (ذمم دائنة)', parent: '221', kind: 'liability', group: false, active: true },
  { number: '25', name: 'حقوق الشركاء', parent: '2', kind: 'equity', group: true, active: true },
  { number: '252', name: 'الحسابات الجارية للشركاء', parent: '25', kind: 'equity', group: true, active: true },
  { number: ACC.partnerAhmed, name: 'جاري الشريك احمد علي السقاف بن بصري', parent: '252', kind: 'equity', group: false, active: true },
  { number: '3', name: 'المصروفات', parent: null, kind: 'expense', group: true, active: true },
  { number: '4', name: 'الإيرادات', parent: null, kind: 'revenue', group: true, active: true },
  { number: '42', name: 'إيرادات أخرى ومختلفة', parent: '4', kind: 'revenue', group: true, active: true },
  { number: '421', name: 'ايرادات اخرى', parent: '42', kind: 'revenue', group: true, active: true },
  { number: ACC.revInPerson, name: 'ايرادات الدورات الحضورية', parent: '421', kind: 'revenue', group: false, active: true },
  { number: ACC.revOnline, name: 'ايرادات الدوارات اون لاين', parent: '421', kind: 'revenue', group: false, active: true },
  { number: ACC.revDiploma, name: 'ايراد منهج الدبلوم', parent: '421', kind: 'revenue', group: false, active: true },
  { number: ACC.revProducts, name: 'ايرادات بيع المنتجات', parent: '421', kind: 'revenue', group: false, active: true },
];

/**
 * أين يسقط المبلغ حسب طريقة الدفع:
 * النقد → صندوق النثريات، المشقاص → الصندوق الرئيسي، وأي طريقة أخرى → معلق حتى يثبته المحاسب أو الإدارة.
 */
export const DEFAULT_METHOD_ACCOUNTS: Record<string, string> = {
  'نقدا': ACC.pettyBox,
  'نقد': ACC.pettyBox,
  'المشقاص': ACC.mainBox,
  'مصرف المشقاص': ACC.mainBox,
};

export const DEFAULT_CUTOFF = '2026-11-16';

export const cutoffOf = (s: Settings) => s.cutoffDate || DEFAULT_CUTOFF;

export function cashAccountFor(method: string, s: Settings): string {
  const m = s.methodAccounts?.[method] || DEFAULT_METHOD_ACCOUNTS[method] || ACC.suspense;
  // الحسابات الملغاة (المشقاص القديم) تسقط في الصندوق الرئيسي
  return m === ACC.mashqas || m === ACC.omqi ? ACC.mainBox : m;
}

/** المبلغ معلق إذا لم تُعرف وجهته (طريقة دفع غير النقد والمشقاص) */
export const isPendingCash = (account?: string) => !account || account === ACC.suspense;

export function revenueAccountFor(c: Pick<Course, 'revenueAccount' | 'mode'>): string {
  return c.revenueAccount || (c.mode === 'أونلاين' ? ACC.revOnline : ACC.revInPerson);
}

/* ===================== بناء القيود ===================== */

const round = (n: number) => Math.round(n * 100) / 100;

export interface EntryDraft {
  id?: string;
  type: EntryType;
  number?: number;
  date: string;
  lines: EntryLine[];
  cashAccount?: string;
  person?: string;
  notes?: string;
  ref?: string;
  source: EntrySource;
  status: 'posted' | 'draft';
  by: string;
  archiveSAR?: number;
  links?: FinEntry['links'];
  createdAt?: string;
}

/** يكمل الحقول المشتقة للقيد (الشهر، الحسابات، العملات، المبلغ الرئيسي) */
export function makeEntry(d: EntryDraft): Omit<FinEntry, 'id'> {
  const lines = d.lines
    .filter((l) => round(l.debit) !== 0 || round(l.credit) !== 0)
    .map((l) => {
      const debit = round(l.debit || 0);
      const credit = round(l.credit || 0);
      const base = l.base !== undefined && l.base !== null ? round(Math.abs(l.base)) : toBase(debit || credit, l.currency, d.date);
      const out = { ...l, debit, credit, base, accountName: l.accountName || '' };
      if (out.note === undefined) delete out.note;
      return out;
    });
  const currencies = [...new Set(lines.map((l) => l.currency))];
  const cashLine = d.cashAccount ? lines.find((l) => l.account === d.cashAccount) : undefined;
  const main = cashLine || lines[0];
  const amount = cashLine
    ? cashLine.debit || cashLine.credit
    : lines.filter((l) => l.currency === main?.currency).reduce((s, l) => s + l.debit, 0);
  const out: Omit<FinEntry, 'id'> = {
    type: d.type,
    date: d.date,
    month: d.date.slice(0, 7),
    lines,
    accounts: [...new Set(lines.map((l) => l.account))],
    currencies,
    amount: round(amount),
    currency: (main?.currency || 'SAR') as FinCurrency,
    baseAmount: round(lines.filter((l) => l.debit).reduce((t, l) => t + (l.base || 0), 0)),
    source: d.source,
    status: d.status,
    by: d.by,
    createdAt: d.createdAt || nowISO(),
  };
  if (d.number !== undefined) out.number = d.number;
  if (d.cashAccount) out.cashAccount = d.cashAccount;
  if (d.person) out.person = d.person;
  if (d.notes) out.notes = d.notes;
  if (d.ref) out.ref = d.ref;
  if (d.archiveSAR !== undefined) out.archiveSAR = d.archiveSAR;
  if (d.links) out.links = d.links;
  return out;
}

/** المعادل بالسعودي لسطر (المحفوظ، أو يُحسب بسعر تاريخ القيد للقيود القديمة) */
export const lineBase = (l: EntryLine, date?: string) =>
  l.base !== undefined && l.base !== null ? Math.abs(l.base) : toBase(l.debit || l.credit, l.currency, date);

/** فرق القيد بالعملة الأساسية (مدين - دائن). القيد السليم فرقه صفر */
export function imbalance(lines: EntryLine[], date?: string): number {
  return round(lines.reduce((t, l) => t + (l.debit ? lineBase(l, date) : 0) - (l.credit ? lineBase(l, date) : 0), 0));
}

export const isBalanced = (lines: EntryLine[], date?: string) => Math.abs(imbalance(lines, date)) < 0.01;

/** القيد مصارفة إذا تحرك صندوق بعملتين مختلفتين (يحتاج تأكيد الإدارة) */
export function isExchange(lines: EntryLine[], cashIds: Set<string>) {
  const cur = new Set(lines.filter((l) => cashIds.has(l.account)).map((l) => l.currency));
  return cur.size > 1;
}

/**
 * سند قبض/صرف بطرفين: الصندوق بعملة المبلغ الأصلية، والحساب المقابل يسقط بالريال السعودي
 * (معادل المبلغ بسعر يوم السند). إذا كان المبلغ بالسعودي فالطرفان بالسعودي.
 */
export function simpleLines(
  kind: 'in' | 'out',
  cash: string,
  counter: string,
  amount: number,
  currency: FinCurrency,
  names: Record<string, string> = {},
  date?: string
): EntryLine[] {
  const base = toBase(amount, currency, date);
  const a: EntryLine = { account: cash, accountName: names[cash] || '', currency, debit: 0, credit: 0, base };
  const b: EntryLine = { account: counter, accountName: names[counter] || '', currency: BASE_CURRENCY, debit: 0, credit: 0, base };
  if (kind === 'in') {
    a.debit = amount;
    b.credit = base;
  } else {
    b.debit = base;
    a.credit = amount;
  }
  return [a, b];
}

/* ===================== الأرصدة ===================== */

/** يضيف حركات القيود المعتمدة إلى الأرصدة (مدين - دائن) */
export function applyEntries(base: Balances, entries: Pick<FinEntry, 'lines' | 'status' | 'date'>[]): Balances {
  const b: Balances = JSON.parse(JSON.stringify(base || {}));
  for (const e of entries) {
    if (e.status !== 'posted') continue;
    for (const l of e.lines) {
      const acc = (b[l.account] ||= {});
      acc[l.currency] = round((acc[l.currency] || 0) + (l.debit || 0) - (l.credit || 0));
      const lb = lineBase(l, e.date);
      acc[BASE_KEY] = round((acc[BASE_KEY] || 0) + (l.debit ? lb : -lb));
    }
  }
  return b;
}

/** المعادل بالسعودي لرصيد (إن لم يُحفظ في أرصدة إقفال قديمة يُحسب بسعر التاريخ) */
export function baseOf(v: Record<string, number> | undefined, date?: string) {
  if (!v) return 0;
  if (v[BASE_KEY] !== undefined) return v[BASE_KEY];
  return round(Object.entries(v).reduce((t, [c, x]) => t + toBase(x, c, date), 0));
}

/** يجمع أرصدة الحسابات الفرعية في آبائها */
export function rollUp(bal: Balances, accounts: FinAccount[]): Balances {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: Balances = {};
  Object.entries(bal).forEach(([id, cur]) => {
    let a: FinAccount | undefined = byId.get(id);
    let key: string | null = id;
    while (key) {
      const t = (out[key] ||= {});
      Object.entries(cur).forEach(([c, v]) => (t[c as FinCurrency] = round((t[c as FinCurrency] || 0) + (v || 0))));
      key = a?.parent || null;
      a = key ? byId.get(key) : undefined;
    }
  });
  return out;
}

/** الرصيد بالإشارة الطبيعية للحساب (الإيراد والخصوم موجبة عند الدائن) */
export function natural(kind: AccountKind, v: number) {
  return kind === 'asset' || kind === 'expense' ? v : -v;
}

export function prevMonth(m: string) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}

export function monthName(m: string) {
  const names = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const [y, mo] = m.split('-').map(Number);
  return `${names[mo - 1]} ${y}`;
}

/* ===================== المبلغ كتابة ===================== */

const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 20) parts.push(ONES[r]);
    else {
      const o = r % 10;
      const t = Math.floor(r / 10);
      parts.push(o ? `${ONES[o]} و${TENS[t]}` : TENS[t]);
    }
  }
  return parts.join(' و');
}

function scale(n: number, one: string, two: string, few: string, many: string) {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${below1000(n)} ${few}`;
  return `${below1000(n)} ${many}`;
}

/** تحويل عدد صحيح إلى كلمات عربية */
export function numberToWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'صفر';
  const parts: string[] = [];
  const billions = Math.floor(n / 1e9);
  const millions = Math.floor((n % 1e9) / 1e6);
  const thousands = Math.floor((n % 1e6) / 1e3);
  const rest = n % 1000;
  if (billions) parts.push(scale(billions, 'مليار', 'ملياران', 'مليارات', 'مليار'));
  if (millions) parts.push(scale(millions, 'مليون', 'مليونان', 'ملايين', 'مليون'));
  if (thousands) parts.push(scale(thousands, 'ألف', 'ألفان', 'آلاف', 'ألف'));
  if (rest) parts.push(below1000(rest));
  return parts.join(' و');
}

/** المبلغ كتابة: "فقط ثلاثمائة ريال سعودي لا غير" */
export function amountInWords(amount: number, currency: FinCurrency): string {
  const whole = Math.floor(Math.abs(amount));
  const frac = Math.round((Math.abs(amount) - whole) * 100);
  let s = `${numberToWords(whole)} ${nameOf(currency)}`;
  if (frac) s += ` و${numberToWords(frac)} ${currencyOf(currency)?.sub || 'جزء'}`;
  return `فقط ${s} لا غير`;
}

/* ===================== أدوات عامة ===================== */

export function hashKey(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1b873593;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2654435761);
  }
  return ((h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)).slice(0, 14);
}

export const accountLabel = (a?: Pick<FinAccount, 'number' | 'name'>) => (a ? `${a.number} - ${a.name}` : '');
