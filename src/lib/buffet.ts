/**
 * البوفيه: المخزون بمتوسط التكلفة المرجح، والجرد بالفترات، والمبيعات التقديرية، والفروق، والتمويل.
 * منطق خالص بلا قاعدة بيانات.
 */

export type BufMode = 'sale' | 'internal';

export interface BufItem {
  id: string;
  name: string;
  category: string;
  /** الوحدة الأساسية: حبة، كجم، لتر، كوب... */
  unit: string;
  /** عدد الخانات العشرية المسموحة (0 للقطع، 3 للوزن) */
  precision: number;
  /** اسم العبوة وعدد الوحدات فيها (كرتون = 24) */
  packName?: string;
  packSize?: number;
  mode: BufMode;
  /** تاريخ أسعار البيع: يسري كل سعر من تاريخه */
  prices: { from: string; price: number; by?: string }[];
  alert?: number;
  /** الكمية الحالية بالوحدة الأساسية */
  stock: number;
  /** متوسط التكلفة المرجح للوحدة */
  avgCost: number;
  active: boolean;
  createdAt?: string;
}

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const rq = (n: number, p: number) => {
  const f = 10 ** Math.max(0, p);
  return Math.round((n + Number.EPSILON) * f) / f;
};

/** هل الكمية صالحة لدقة الصنف؟ (القطع أعداد صحيحة) */
export function validQty(q: number, precision: number) {
  if (!isFinite(q) || q < 0) return false;
  return Math.abs(rq(q, precision) - q) < 1e-9;
}

/** سعر البيع الساري في تاريخ */
export function priceAt(item: Pick<BufItem, 'prices'>, at: string) {
  const p = [...(item.prices || [])].filter((x) => x.from <= at).sort((a, b) => b.from.localeCompare(a.from))[0];
  return p ? p.price : 0;
}

/** تغيّر السعر داخل الفترة (from, to] */
export function priceChangesIn(item: Pick<BufItem, 'prices'>, from: string, to: string) {
  return (item.prices || []).filter((p) => p.from > from && p.from <= to).sort((a, b) => a.from.localeCompare(b.from));
}

/** متوسط التكلفة المرجح بعد شراء */
export function weightedAvg(stock: number, avg: number, qty: number, totalCost: number) {
  const q = stock + qty;
  if (q <= 0) return qty > 0 ? totalCost / qty : avg;
  return (Math.max(0, stock) * avg + totalCost) / q;
}

export type ExceptionType = 'waste' | 'damage' | 'hospitality' | 'internal' | 'loss' | 'return';
export const EXCEPTION_LABEL: Record<ExceptionType, string> = {
  waste: 'هالك',
  damage: 'تالف',
  hospitality: 'ضيافة',
  internal: 'استهلاك داخلي',
  loss: 'فقد',
  return: 'مرتجع للمورد',
};

export interface CountLineInput {
  item: BufItem;
  /** رصيد البداية (من آخر جرد معتمد) */
  open: number;
  /** مشتريات الفترة */
  purchased: number;
  /** تكلفة مشتريات الفترة */
  purchasedCost: number;
  /** مبيعات مسجلة فرديا (اختياري) خُصمت من المخزون وقت تسجيلها */
  recordedQty: number;
  recordedAmount: number;
  /** المتبقي الفعلي: null = لم يُدخل (لا يعتبر صفرا) */
  actual: number | null;
  exceptions: { type: ExceptionType; qty: number; reason: string }[];
  /** متوسط التكلفة عند الجرد */
  avgCost: number;
  /** سعر البيع الساري (أو توزيع بين سعرين عند تغيره) */
  priceSplit: { price: number; qty: number }[] | null;
  price: number;
}

export interface CountLine {
  itemId: string;
  name: string;
  mode: BufMode;
  unit: string;
  open: number;
  purchased: number;
  available: number;
  actual: number | null;
  shortage: number;
  /** زيادة الفعلي عن الدفتري (تحتاج تحقق، لا تُعد بيعا سالبا) */
  excess: number;
  exceptionsQty: number;
  estSold: number;
  consumed: number;
  salesValue: number;
  costSold: number;
  costConsumed: number;
  costExceptions: number;
  costByType: Partial<Record<ExceptionType, number>>;
  remainingValue: number;
  recordedQty: number;
  recordedAmount: number;
  errors: string[];
}

/**
 * سطر الجرد. المتاح = البداية + المشتريات - المبيعات المسجلة فرديا.
 * النقص = المتاح - الفعلي. للبيع: المبيعات التقديرية = النقص - الاستثناءات. للمجاني: كله استهلاك بالتكلفة.
 */
export function countLine(x: CountLineInput): CountLine {
  const p = x.item.precision;
  // المبيعات المسجلة فرديا خرجت من المخزون وقت تسجيلها فلا تدخل في النقص (تُحسب مرة واحدة)
  const available = rq(x.open + x.purchased - (x.recordedQty || 0), p);
  const errors: string[] = [];
  const exceptionsQty = rq(x.exceptions.reduce((s, e) => s + (e.qty || 0), 0), p);
  let shortage = 0;
  let excess = 0;
  if (x.actual === null || x.actual === undefined || (x.actual as any) === '') errors.push('أدخل المتبقي الفعلي (الخانة الفارغة لا تعتبر صفرا)');
  else {
    if (!validQty(x.actual, p)) errors.push(p ? `الكمية بدقة ${p} خانات` : 'الكمية للقطع عدد صحيح');
    const d = rq(available - x.actual, p);
    if (d >= 0) shortage = d;
    else excess = -d;
  }
  if (exceptionsQty > shortage + 1e-9) errors.push('الاستثناءات أكبر من النقص');
  x.exceptions.forEach((e) => {
    if (e.qty > 0 && !e.reason?.trim()) errors.push(`اكتب سبب ${EXCEPTION_LABEL[e.type]}`);
  });
  const cost = x.avgCost;
  const costByType: Partial<Record<ExceptionType, number>> = {};
  x.exceptions.forEach((e) => (costByType[e.type] = r2((costByType[e.type] || 0) + e.qty * cost)));
  const costExceptions = r2(exceptionsQty * cost);
  let estSold = 0;
  let consumed = 0;
  let salesValue = 0;
  if (x.item.mode === 'sale') {
    estSold = rq(Math.max(0, shortage - exceptionsQty), p);
    if (x.priceSplit && x.priceSplit.length) {
      const q = rq(x.priceSplit.reduce((s, y) => s + y.qty, 0), p);
      if (Math.abs(q - estSold) > 1e-9) errors.push(`توزيع الكمية بين السعرين (${q}) لا يساوي المبيعات التقديرية (${estSold})`);
      salesValue = r2(x.priceSplit.reduce((s, y) => s + y.qty * y.price, 0));
    } else salesValue = r2(estSold * x.price);
  } else consumed = rq(Math.max(0, shortage - exceptionsQty), p);
  return {
    itemId: x.item.id,
    name: x.item.name,
    mode: x.item.mode,
    unit: x.item.unit,
    open: x.open,
    purchased: x.purchased,
    available,
    actual: x.actual,
    shortage,
    excess,
    exceptionsQty,
    estSold,
    consumed,
    salesValue,
    costSold: r2(estSold * cost),
    costConsumed: r2(consumed * cost),
    costExceptions,
    costByType,
    remainingValue: r2((x.actual || 0) * cost),
    recordedQty: x.recordedQty,
    recordedAmount: x.recordedAmount,
    errors,
  };
}

export interface CountSummary {
  expected: number;
  /** المبيعات المسجلة فرديا (حُصلت وقت تسجيلها) */
  recorded: number;
  collected: number;
  /** الفرق = المحصل الفعلي - المتوقع (موجب زيادة، سالب عجز) */
  diff: number;
  costSold: number;
  costConsumed: number;
  costWaste: number;
  costHospitality: number;
  costReturns: number;
  costExceptions: number;
  /** المبيعات التقديرية من الجرد (دون المسجلة) */
  inferred: number;
  remainingValue: number;
  grossProfit: number;
  /** النقد الذي يدخل الصندوق عند الإقفال (المحصل غير المسجل سابقا) */
  cashIn: number;
  errors: string[];
  excessItems: string[];
}

export function countSummary(lines: CountLine[], collected: number | null, excessResolved: Record<string, string> = {}): CountSummary {
  const errors = lines.flatMap((l) => l.errors.map((e) => `${l.name}: ${e}`));
  if (collected === null || collected === undefined || isNaN(collected)) errors.push('اكتب إجمالي المحصّل للفترة (يمكن أن يكون صفرا)');
  const excessItems = lines.filter((l) => l.excess > 0).map((l) => l.itemId);
  excessItems.forEach((id) => {
    if (!excessResolved[id]?.trim()) errors.push(`${lines.find((l) => l.itemId === id)!.name}: الفعلي أكبر من الدفتري. اكتب سبب الزيادة للتحقق`);
  });
  const sum = (f: (l: CountLine) => number) => r2(lines.reduce((s, l) => s + f(l), 0));
  const inferred = sum((l) => l.salesValue);
  const recorded = sum((l) => l.recordedAmount);
  const expected = r2(inferred + recorded);
  const col = collected || 0;
  const costSold = sum((l) => l.costSold);
  const costConsumed = sum((l) => l.costConsumed + (l.costByType.internal || 0));
  const costHospitality = sum((l) => l.costByType.hospitality || 0);
  const costWaste = sum((l) => (l.costByType.waste || 0) + (l.costByType.damage || 0) + (l.costByType.loss || 0));
  const costReturns = sum((l) => l.costByType.return || 0);
  return {
    expected,
    recorded,
    collected: col,
    diff: r2(col - expected),
    costSold,
    costConsumed,
    costWaste,
    costHospitality,
    costReturns,
    costExceptions: sum((l) => l.costExceptions),
    inferred,
    remainingValue: sum((l) => l.remainingValue),
    grossProfit: r2(inferred + recorded - costSold),
    cashIn: r2(col - recorded),
    errors,
    excessItems,
  };
}

/* ===================== صندوق البوفيه والتمويل ===================== */

export type BoxMove =
  /** شراء مدفوع من نقد البوفيه */
  | 'purchase_cash'
  /** شراء سددته الأكاديمية مباشرة (تمويل مستحق، لا يُخصم آليا من صندوق عام) */
  | 'purchase_funded'
  /** تحصيل مبيعات عند الجرد أو بيع مسجل */
  | 'collect'
  /** عهدة نقدية من صندوق عام إلى البوفيه (تحويل داخلي يزيد النقد والمستحق) */
  | 'custody'
  /** سداد تمويل للأكاديمية (ينقص النقد والمستحق معا، ليس مصروفا) */
  | 'repay'
  /** قرار تسوية التمويل من الإدارة (ينقص المستحق دون نقد) */
  | 'waive'
  /** تصحيح موثق */
  | 'correction';

export interface BoxState {
  cash: number;
  funding: number;
}

/** أثر الحركة على نقد البوفيه والتمويل المستحق للأكاديمية */
export function applyBoxMove(s: BoxState, kind: BoxMove, amount: number): BoxState & { error?: string } {
  const a = r2(amount);
  if (!(a > 0) && kind !== 'correction') return { ...s, error: 'المبلغ يجب أن يكون أكبر من صفر' };
  switch (kind) {
    case 'purchase_cash':
      if (a > s.cash + 1e-9) return { ...s, error: `نقد البوفيه ${s.cash} لا يكفي. اختر تمويل الأكاديمية أو أضف عهدة` };
      return { cash: r2(s.cash - a), funding: s.funding };
    case 'purchase_funded':
      return { cash: s.cash, funding: r2(s.funding + a) };
    case 'collect':
      return { cash: r2(s.cash + a), funding: s.funding };
    case 'custody':
      return { cash: r2(s.cash + a), funding: r2(s.funding + a) };
    case 'repay':
      if (a > s.cash + 1e-9) return { ...s, error: 'نقد البوفيه لا يكفي للسداد' };
      if (a > s.funding + 1e-9) return { ...s, error: 'المبلغ أكبر من التمويل المستحق' };
      return { cash: r2(s.cash - a), funding: r2(s.funding - a) };
    case 'waive':
      if (a > s.funding + 1e-9) return { ...s, error: 'المبلغ أكبر من التمويل المستحق' };
      return { cash: s.cash, funding: r2(s.funding - a) };
    case 'correction':
      return { cash: r2(s.cash + a), funding: s.funding };
  }
}

/** صافي نشاط البوفيه = النقد - التمويل المستحق (يكون سالبا ما دام التمويل لم يُغطّ) */
export const netActivity = (s: BoxState) => r2(s.cash - s.funding);
