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

/* ===================== ثوابت الحسابات ===================== */

/** أرقام الحسابات الأساسية التي يعتمد عليها النظام */
export const ACC = {
  mainBox: '1211001',
  pettyBox: '1211003',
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

export const FIN_CURRENCIES: FinCurrency[] = ['SAR', 'YER', 'USD'];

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
  transfer: 'تحويل',
  exchange: 'مصارفة',
  journal: 'قيد يومية',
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
  { number: ACC.mainBox, name: 'الصندوق الرئيسي', parent: '1211', kind: 'asset', group: false, cash: 'box', active: true },
  { number: ACC.pettyBox, name: 'صندوق النثريات', parent: '1211', kind: 'asset', group: false, cash: 'box', active: true },
  { number: ACC.banksGroup, name: 'المصارف', parent: '121', kind: 'asset', group: true, active: true },
  { number: ACC.omqi, name: 'مصرف العمقي (أرشيف)', parent: ACC.banksGroup, kind: 'asset', group: false, cash: 'bank', active: false, note: 'كان التعامل عبره سابقا، وتحول إلى مصرف المشقاص' },
  { number: ACC.mashqas, name: 'مصرف المشقاص', parent: ACC.banksGroup, kind: 'asset', group: false, cash: 'bank', active: true, note: 'حساب الأكاديمية رقم 254304583' },
  { number: '125', name: 'حسابات مدينة اخرى', parent: '12', kind: 'asset', group: true, active: true },
  { number: '1251', name: 'حسابات وسيطة', parent: '125', kind: 'asset', group: true, active: true },
  { number: ACC.exchange, name: 'وسيط الصرافة (مركز العملات)', parent: '1251', kind: 'asset', group: false, active: true, note: 'يوازن عمليات بيع وشراء العملات؛ رصيده بكل عملة يمثل فرق المصارفة' },
  { number: ACC.suspense, name: 'فروقات وتسويات قيد المراجعة', parent: '1251', kind: 'asset', group: false, active: true, note: 'لكل مبلغ غير مصنف أو فرق جرد حتى يراجعه المحاسب' },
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

export const DEFAULT_METHOD_ACCOUNTS: Record<string, string> = {
  'نقدا': ACC.mainBox,
  'مصرف المشقاص': ACC.mashqas,
  'تحويل بنكي': ACC.mashqas,
  'أونلاين': ACC.mashqas,
  'الكريمي': ACC.mashqas,
};

export const DEFAULT_CUTOFF = '2026-11-16';

export const cutoffOf = (s: Settings) => s.cutoffDate || DEFAULT_CUTOFF;

export function cashAccountFor(method: string, s: Settings): string {
  return s.methodAccounts?.[method] || DEFAULT_METHOD_ACCOUNTS[method] || ACC.mainBox;
}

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
    .map((l) => ({ ...l, debit: round(l.debit || 0), credit: round(l.credit || 0), accountName: l.accountName || '' }));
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

/** فرق كل عملة (مدين - دائن). القيد السليم فرقه صفر لكل عملة */
export function imbalance(lines: EntryLine[]): Partial<Record<FinCurrency, number>> {
  const r: Partial<Record<FinCurrency, number>> = {};
  lines.forEach((l) => (r[l.currency] = round((r[l.currency] || 0) + (l.debit || 0) - (l.credit || 0))));
  Object.keys(r).forEach((k) => r[k as FinCurrency] === 0 && delete r[k as FinCurrency]);
  return r;
}

export const isBalanced = (lines: EntryLine[]) => Object.keys(imbalance(lines)).length === 0;

/** سند بسيط بطرفين: قبض (إلى الصندوق) أو صرف (من الصندوق) */
export function simpleLines(
  kind: 'in' | 'out',
  cash: string,
  counter: string,
  amount: number,
  currency: FinCurrency,
  names: Record<string, string> = {}
): EntryLine[] {
  const a = { account: cash, accountName: names[cash] || '', currency, debit: 0, credit: 0 };
  const b = { account: counter, accountName: names[counter] || '', currency, debit: 0, credit: 0 };
  if (kind === 'in') {
    a.debit = amount;
    b.credit = amount;
  } else {
    b.debit = amount;
    a.credit = amount;
  }
  return [a, b];
}

/** مصارفة: بيع عملة مقابل أخرى عبر حساب وسيط الصرافة، فتتوازن كل عملة وحدها */
export function exchangeLines(
  fromAcc: string,
  fromCur: FinCurrency,
  fromAmount: number,
  toAcc: string,
  toCur: FinCurrency,
  toAmount: number,
  names: Record<string, string> = {}
): EntryLine[] {
  const n = (a: string) => names[a] || '';
  return [
    { account: ACC.exchange, accountName: n(ACC.exchange), currency: fromCur, debit: fromAmount, credit: 0 },
    { account: fromAcc, accountName: n(fromAcc), currency: fromCur, debit: 0, credit: fromAmount },
    { account: toAcc, accountName: n(toAcc), currency: toCur, debit: toAmount, credit: 0 },
    { account: ACC.exchange, accountName: n(ACC.exchange), currency: toCur, debit: 0, credit: toAmount },
  ];
}

/* ===================== الأرصدة ===================== */

/** يضيف حركات القيود المعتمدة إلى الأرصدة (مدين - دائن) */
export function applyEntries(base: Balances, entries: Pick<FinEntry, 'lines' | 'status'>[]): Balances {
  const b: Balances = JSON.parse(JSON.stringify(base || {}));
  for (const e of entries) {
    if (e.status !== 'posted') continue;
    for (const l of e.lines) {
      const acc = (b[l.account] ||= {});
      acc[l.currency] = round((acc[l.currency] || 0) + (l.debit || 0) - (l.credit || 0));
    }
  }
  return b;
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

const CUR_WORDS: Record<FinCurrency, { one: string; many: string; sub: string }> = {
  SAR: { one: 'ريال سعودي', many: 'ريال سعودي', sub: 'هللة' },
  YER: { one: 'ريال يمني', many: 'ريال يمني', sub: 'فلس' },
  USD: { one: 'دولار أمريكي', many: 'دولار أمريكي', sub: 'سنت' },
};

/** المبلغ كتابة: "فقط ثلاثمائة ريال سعودي لا غير" */
export function amountInWords(amount: number, currency: FinCurrency): string {
  const whole = Math.floor(Math.abs(amount));
  const frac = Math.round((Math.abs(amount) - whole) * 100);
  const w = CUR_WORDS[currency];
  let s = `${numberToWords(whole)} ${w.many}`;
  if (frac) s += ` و${numberToWords(frac)} ${w.sub}`;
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
