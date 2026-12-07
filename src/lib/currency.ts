/**
 * دليل العملات: العملة الأساسية الريال السعودي، ولكل عملة سجل أسعار بتواريخ سريانها
 * (سعر الوحدة بالريال السعودي). كل مبلغ في المالية يُسجل بعملته الأصلية ومعادله بالسعودي
 * وقت تسجيله، فلا تتأثر القيود القديمة بتغير الأسعار لاحقا.
 */

export interface RatePoint {
  /** تاريخ السريان YYYY-MM-DD */
  from: string;
  /** قيمة الوحدة الواحدة بالريال السعودي */
  rate: number;
}

export interface CurrencyDef {
  id: string;
  code: string;
  name: string;
  symbol: string;
  /** اسم الكسر (هللة، فلس، سنت) للمبلغ كتابة */
  sub: string;
  base?: boolean;
  /** من العملات الرئيسية الثلاث */
  main?: boolean;
  active: boolean;
  order: number;
  rates: RatePoint[];
}

export const BASE_CURRENCY = 'SAR';

export const DEFAULT_CURRENCIES: CurrencyDef[] = [
  { id: 'SAR', code: 'SAR', name: 'ريال سعودي', symbol: 'ر.س', sub: 'هللة', base: true, main: true, active: true, order: 1, rates: [{ from: '2000-01-01', rate: 1 }] },
  // سعر النظام المحاسبي السابق (410 ريال يمني للريال السعودي)؛ تُحدَّث من دليل العملات
  { id: 'YER', code: 'YER', name: 'ريال يمني', symbol: 'ر.ي', sub: 'فلس', main: true, active: true, order: 2, rates: [{ from: '2000-01-01', rate: 1 / 410 }] },
  { id: 'USD', code: 'USD', name: 'دولار أمريكي', symbol: '$', sub: 'سنت', main: true, active: true, order: 3, rates: [{ from: '2000-01-01', rate: 3.75 }] },
];

let registry: CurrencyDef[] = DEFAULT_CURRENCIES;
let version = 0;
const listeners = new Set<() => void>();
export const currenciesVersion = () => version;

/** يُستدعى عند تحميل دليل العملات من قاعدة البيانات */
export function setCurrencies(list: CurrencyDef[]) {
  const byCode = new Map(DEFAULT_CURRENCIES.map((c) => [c.code, c]));
  list.forEach((c) => byCode.set(c.code, { ...byCode.get(c.code), ...c }));
  registry = [...byCode.values()].sort((a, b) => a.order - b.order);
  version++;
  listeners.forEach((f) => f());
}
export const onCurrenciesChange = (f: () => void) => (listeners.add(f), () => listeners.delete(f));
export const allCurrencies = () => registry;
export const currencyOf = (code: string) => registry.find((c) => c.code === code);

/** العملات المفعلة مرتبة (للأعمدة والاختيارات) */
export const activeCurrencies = () => registry.filter((c) => c.active).map((c) => c.code);

export const symbolOf = (code: string) => currencyOf(code)?.symbol || code;
export const nameOf = (code: string) => currencyOf(code)?.name || code;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** قيمة الوحدة بالريال السعودي في تاريخ معين */
export function rateOf(code: string, date?: string): number {
  if (code === BASE_CURRENCY) return 1;
  const c = currencyOf(code);
  if (!c || !c.rates?.length) return 1;
  const d = date || new Date().toISOString().slice(0, 10);
  const sorted = [...c.rates].sort((a, b) => a.from.localeCompare(b.from));
  let rate = sorted[0].rate;
  for (const p of sorted) if (p.from <= d) rate = p.rate;
  return rate;
}

/** تحويل مبلغ إلى معادله بالريال السعودي */
export const toBase = (amount: number, code: string, date?: string) => r2((Number(amount) || 0) * rateOf(code, date));

/** تحويل من السعودي إلى عملة أخرى */
export const fromBase = (base: number, code: string, date?: string) => r2((Number(base) || 0) / rateOf(code, date));

/** نص السعر المفهوم: "1 ر.س = 410 ر.ي" أو "1 $ = 3.75 ر.س" */
export function rateText(code: string, date?: string) {
  if (code === BASE_CURRENCY) return 'العملة الأساسية';
  const r = rateOf(code, date);
  return r < 1
    ? `1 ${symbolOf(BASE_CURRENCY)} = ${r2(1 / r).toLocaleString('en-US')} ${symbolOf(code)}`
    : `1 ${symbolOf(code)} = ${r2(r).toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symbolOf(BASE_CURRENCY)}`;
}
