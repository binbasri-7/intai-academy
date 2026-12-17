/**
 * سجل العميل الموحد: تطبيع الأسماء والأرقام، والبحث عن المرشحين للربط.
 * لا يُدمج أي شخصين آليا: الدوال هنا تقترح فقط وتشرح سبب الترشيح.
 */

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** تحويل الأرقام العربية والفارسية إلى لاتينية */
export function latinDigits(s: string) {
  return (s || '').replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

/**
 * مفتاح مقارنة الهاتف: أرقام فقط، بلا رمز الدولة (967 اليمن، 966 السعودية) ولا الصفر الأول.
 * القيمة الأصلية تُحفظ كما هي؛ هذا للمقارنة فقط.
 */
export function phoneKey(raw?: string) {
  let p = latinDigits(raw || '').replace(/\D/g, '');
  if (!p) return '';
  if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('967') && p.length >= 12) p = p.slice(3);
  else if (p.startsWith('966') && p.length >= 12) p = p.slice(3);
  p = p.replace(/^0+/, '');
  return p.length >= 7 ? p : '';
}

/** الرقم الدولي لواتساب (يقبل الأرقام العربية) */
export function intlPhone(raw?: string) {
  const s = latinDigits(raw || '').trim();
  let p = s.replace(/[^\d+]/g, '');
  if (!p) return '';
  if (p.startsWith('+')) return p.slice(1);
  if (p.startsWith('00')) return p.slice(2);
  if (/^7\d{8}$/.test(p)) return '967' + p;
  if (/^05\d{8}$/.test(p)) return '966' + p.slice(1);
  if (/^5\d{8}$/.test(p)) return '966' + p;
  return p;
}

/** تطبيع الاسم للمقارنة: الهمزات والتاء المربوطة والياء والتشكيل والمسافات والألقاب الشائعة */
export function nameKey(s?: string) {
  return latinDigits(s || '')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[إأآٱا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ئ|ؤ/g, 'ء')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t && !TITLES.has(t))
    .join(' ');
}
const TITLES = new Set(['استاذ', 'الاستاذ', 'استاذه', 'الاستاذه', 'مهندس', 'المهندس', 'م', 'د', 'دكتور', 'الدكتور', 'شيخ', 'الشيخ', 'ا']);

const tokens = (s: string) => nameKey(s).split(' ').filter((t) => t.length > 1).map((t) => t.replace(/^ال/, ''));

/** تشابه الاسمين من 0 إلى 1 (نسبة الكلمات المشتركة مع مراعاة الترتيب الأول) */
export function nameSimilarity(a: string, b: string) {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.length || !y.length) return 0;
  if (x.join(' ') === y.join(' ')) return 1;
  const ys = new Set(y);
  const common = x.filter((t) => ys.has(t)).length;
  const base = common / Math.max(x.length, y.length);
  // الاسم الأول متطابق يرفع الثقة قليلا
  return Math.min(0.99, base + (x[0] === y[0] ? 0.1 : 0));
}

export interface PersonLike {
  id: string;
  name: string;
  phone?: string;
  whatsapp?: string;
  customerNo?: number;
  idNumber?: string;
}

export interface Candidate<T extends PersonLike = PersonLike> {
  person: T;
  score: number;
  /** أسباب الترشيح بالعربية */
  reasons: string[];
  /** تعارضات تمنع الربط الآلي */
  conflicts: string[];
  /** درجة الثقة */
  level: 'exact' | 'strong' | 'possible';
}

/**
 * يبحث عن المرشحين لنفس الشخص. الربط الآلي مسموح فقط عند "exact":
 * رقم العميل، أو (الهاتف نفسه والاسم نفسه)، أو رقم الهوية نفسه مع اسم متشابه.
 * الهاتف وحده أو الاسم وحده = ترشيح للمراجعة فقط.
 */
export function findCandidates<T extends PersonLike>(input: { name?: string; phone?: string; whatsapp?: string; customerNo?: number | string; idNumber?: string }, list: T[]): Candidate<T>[] {
  const no = Number(latinDigits(String(input.customerNo ?? '')).replace(/\D/g, '')) || 0;
  const phones = [phoneKey(input.phone), phoneKey(input.whatsapp)].filter(Boolean);
  const nk = nameKey(input.name);
  const idn = latinDigits(input.idNumber || '').replace(/\s/g, '');
  const out: Candidate<T>[] = [];
  for (const p of list) {
    const reasons: string[] = [];
    const conflicts: string[] = [];
    let score = 0;
    if (no && p.customerNo === no) {
      score += 100;
      reasons.push(`رقم العميل ${no}`);
    }
    const pPhones = [phoneKey(p.phone), phoneKey(p.whatsapp)].filter(Boolean);
    const samePhone = phones.some((x) => pPhones.includes(x));
    if (samePhone) {
      score += 45;
      reasons.push('نفس رقم الهاتف');
    }
    const sim = nk ? nameSimilarity(input.name || '', p.name) : 0;
    if (sim === 1) {
      score += 40;
      reasons.push('نفس الاسم');
    } else if (sim >= 0.6) {
      score += 20;
      reasons.push(`اسم متشابه (${Math.round(sim * 100)}%)`);
    }
    const pid = latinDigits(p.idNumber || '').replace(/\s/g, '');
    if (idn && pid) {
      if (idn === pid) {
        score += 50;
        reasons.push('نفس رقم الهوية');
      } else conflicts.push('رقم الهوية مختلف');
    }
    if (samePhone && nk && sim < 1) conflicts.push('نفس الهاتف باسم مختلف (قد يكون فردا آخر من العائلة أو رقما مشتركا)');
    if (sim === 1 && phones.length && pPhones.length && !samePhone) conflicts.push('نفس الاسم برقم هاتف مختلف');
    if (score < 20) continue;
    const exact = (no && p.customerNo === no) || (samePhone && sim === 1 && !conflicts.length) || (idn && idn === pid && sim >= 0.6);
    out.push({ person: p, score, reasons, conflicts, level: exact && !conflicts.length ? 'exact' : score >= 45 ? 'strong' : 'possible' });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** صفات العميل المتزامنة (تُستمد من تعاملاته) */
export type Trait = 'student' | 'buyer' | 'incubator' | 'services' | 'company';
export const TRAIT_LABEL: Record<Trait, string> = {
  student: 'طالب',
  buyer: 'مشتري منتجات',
  incubator: 'مشترك في الحاضنة',
  services: 'مستفيد من خدمات',
  company: 'جهة دافعة',
};

/**
 * بحث سريع للاختيار (ليس كشف تكرار): كل كلمة مكتوبة موجودة في الاسم (بداية كلمة)،
 * أو جزء من رقم الهاتف/الواتساب، أو رقم العميل. الأقرب أولا.
 */
export function searchPeople<T extends PersonLike>(q: string, list: T[], limit = 8): T[] {
  const raw = latinDigits(q || '').trim();
  if (!raw) return [];
  const digits = raw.replace(/\D/g, '');
  const onlyDigits = /^[\d\s+()-]+$/.test(raw);
  const qt = nameKey(raw).split(' ').filter(Boolean);
  const scored: { p: T; s: number }[] = [];
  for (const p of list) {
    let s = 0;
    if (onlyDigits && digits) {
      if (p.customerNo !== undefined && String(p.customerNo) === digits) s = 100;
      else if (digits.length >= 3 && [p.phone, p.whatsapp].some((x) => latinDigits(x || '').replace(/\D/g, '').includes(digits))) s = 60;
    } else if (qt.length) {
      const words = nameKey(p.name).split(' ');
      const strip = (t: string) => t.replace(/^ال/, '');
      const all = qt.every((t) => words.some((w) => w.startsWith(t) || strip(w).startsWith(strip(t))));
      if (all) s = 40 + (words[0]?.startsWith(qt[0]) ? 10 : 0) - words.length;
    }
    if (s > 0) scored.push({ p, s });
  }
  return scored.sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name, 'ar')).slice(0, limit).map((x) => x.p);
}
