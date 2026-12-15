/**
 * منع تكرار الاستيراد: هوية المصدر، المرجع الموثوق، والبصمة المستقرة، والتصنيف.
 * منطق خالص: لا يكتب شيئا.
 */
import { hashKey } from './finance';
import { latinDigits, nameKey, phoneKey } from './people';

/** هوية المصدر مستقلة عن الصندوق (تبقى ثابتة حتى لو دُمج الحساب في الرئيسي) */
export function sourceKey(source: string, account: string, currency: string) {
  return `${nameKey(source).replace(/\s+/g, '_') || 'src'}|${latinDigits(account || '').replace(/\D/g, '') || '-'}|${currency.toUpperCase()}`;
}

/** تطبيع المرجع: يحفظ الأصفار الأولى ويزيل المسافات فقط */
export function normRef(ref?: string) {
  return latinDigits(String(ref ?? ''))
    .trim()
    .replace(/\s+/g, '')
    .replace(/[٫]/g, '.')
    .toUpperCase();
}

/** المرجع موثوق إذا كان فيه 4 أرقام على الأقل وليس قيمة عامة */
export function trustedRef(ref?: string) {
  const r = normRef(ref);
  if (!r) return false;
  if (/^[-0.]+$/.test(r)) return false;
  return (r.match(/\d/g) || []).length >= 4;
}

export const normDesc = (s?: string) => nameKey(s).replace(/\d{6,}/g, '#');

export interface ImportRowLike {
  date: string;
  dir: 'in' | 'out';
  amount: number;
  currency: string;
  ref?: string;
  person?: string;
  partyNo?: string;
  desc?: string;
}

/** مفتاح القفل الذري للحركة: المرجع الموثوق، وإلا البصمة */
export function lockKey(src: string, r: ImportRowLike) {
  if (trustedRef(r.ref)) return `ref_${hashKey(`${src}|${normRef(r.ref)}`)}`;
  const fp = [src, r.dir, r.currency, Math.round(r.amount * 100), r.date, nameKey(r.person), phoneKey(r.partyNo) || latinDigits(r.partyNo || '').replace(/\D/g, ''), normDesc(r.desc)].join('|');
  return `fp_${hashKey(fp)}`;
}

/** فرق الأيام بين تاريخين */
export const dayDiff = (a: string, b: string) => Math.round(Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);

export const addDays = (d: string, n: number) => {
  const t = new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000);
  return t.toISOString().slice(0, 10);
};

/** تشابه نصين بعد التطبيع (نسبة الكلمات المشتركة) */
export function textSimilarity(a?: string, b?: string) {
  const x = new Set(normDesc(a).split(' ').filter((t) => t.length > 1));
  const y = new Set(normDesc(b).split(' ').filter((t) => t.length > 1));
  if (!x.size || !y.size) return 0;
  let c = 0;
  x.forEach((t) => y.has(t) && c++);
  return c / Math.max(x.size, y.size);
}

export interface ExistingMove {
  id: string;
  date: string;
  dir: 'in' | 'out';
  amount: number;
  currency: string;
  ref?: string;
  person?: string;
  desc?: string;
  /** المصدر الأصلي للاستيراد (إن وُجد) */
  importSource?: string;
  /** مرتبط مسبقا بحركة مستوردة */
  bankLinked?: string;
  source?: string;
  label?: string;
}

export interface Classified {
  status: 'new' | 'duplicate' | 'conflict' | 'possible' | 'out_of_range' | 'invalid';
  reason: string;
  /** المرشح المطابق أو المشابه */
  match?: ExistingMove;
  /** هل يمكن ربطه بالموجود دون قيد جديد */
  linkable?: boolean;
}

/**
 * تصنيف سطر مقابل الحركات الموجودة.
 * - نفس المصدر والمرجع الموثوق: مكرر (أو تعارض إذا اختلف المبلغ/الاتجاه/التاريخ).
 * - بلا مرجع: البصمة نفسها = مكرر؛ تقارب ±days مع نفس الطرف والمبلغ والاتجاه والعملة والبيان = مكرر محتمل.
 * - مرجعان مختلفان موثوقان: لا يُعتبر تكرارا ولا يُحذف شيء.
 * - حركة يدوية/دفعة مسجلة بنفس المبلغ والاتجاه والعملة خلال ±days = محتمل، قابل للربط دون قيد جديد.
 */
export function classify(row: ImportRowLike, src: string, existing: ExistingMove[], range: { from: string; to: string }, days = 3): Classified {
  if (row.date < range.from || row.date > range.to) return { status: 'out_of_range', reason: `خارج النطاق المختار (${range.from} - ${range.to})` };
  const rRef = trustedRef(row.ref) ? normRef(row.ref) : '';
  for (const e of existing) {
    if (e.importSource !== src || !e.ref) continue;
    if (rRef && trustedRef(e.ref) && normRef(e.ref) === rRef) {
      const same = e.dir === row.dir && Math.abs(e.amount - row.amount) < 0.005 && e.currency === row.currency;
      if (same) return { status: 'duplicate', reason: `مستورد سابقا بنفس المرجع ${row.ref}${e.date !== row.date ? ` (بتاريخ ${e.date})` : ''}`, match: e };
      return { status: 'conflict', reason: `المرجع ${row.ref} موجود سابقا بمبلغ/اتجاه مختلف: يُعزل للمراجعة`, match: e };
    }
  }
  const near = existing.filter(
    (e) => e.dir === row.dir && e.currency === row.currency && Math.abs(e.amount - row.amount) < 0.005 && dayDiff(e.date, row.date) <= days
  );
  for (const e of near) {
    if (e.importSource === src && e.ref && rRef && trustedRef(e.ref) && normRef(e.ref) !== rRef) continue; // مرجعان مختلفان موثوقان
    const sameParty = !!row.person && !!e.person && nameKey(row.person) === nameKey(e.person);
    const descSim = textSimilarity(row.desc, e.desc);
    if (e.importSource === src && !rRef && !(e.ref && trustedRef(e.ref))) {
      if (e.date === row.date && (sameParty || descSim >= 0.99) && normDesc(row.desc) === normDesc(e.desc))
        return { status: 'duplicate', reason: 'نفس البصمة: المصدر والاتجاه والعملة والمبلغ والتاريخ والطرف والبيان', match: e };
      if (sameParty || descSim >= 0.6) return { status: 'possible', reason: `مكرر محتمل: نفس الطرف والمبلغ والاتجاه خلال ${dayDiff(e.date, row.date)} يوم`, match: e };
    }
    if (e.source && e.source !== 'bank' && !e.bankLinked)
      return { status: 'possible', reason: `مسجل في النظام: ${e.label || e.person || ''} (${e.date})`, match: e, linkable: true };
  }
  return { status: 'new', reason: '' };
}
