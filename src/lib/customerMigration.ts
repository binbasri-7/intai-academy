/**
 * ترحيل الطلاب إلى سجل العميل الموحد: معاينة ثم تنفيذ على دفعات مع سجل للتراجع.
 * - لا يُدمج آليا شخصان لمجرد تشابه الاسم أو الهاتف: الحالات المشتبهة تحتاج قرارا صريحا.
 * - لا تُنسب مبيعات قديمة لعميل بالاسم فقط.
 * - المطابقة قبل/بعد: عدد التسجيلات وأرصدة الرسوم لكل عملة لا تتغير.
 * - إعادة التشغيل لا تُنشئ مكررا (معرفات ثابتة cust_s_{studentId} وتخطي المرتبط).
 */
import type { Account, Customer, Enrollment, Sale, Student } from './types';
import { findCandidates, nameKey, phoneKey, type Candidate } from './people';
import { accountTotals } from './format';

export type PlanKind = 'linked' | 'exact' | 'suspected' | 'new';
export interface PlanRow {
  student: Student;
  kind: PlanKind;
  /** العميل المقترح للربط (للمطابق) */
  target?: string;
  candidates: Candidate<Customer & { pseudo?: boolean }>[];
  enrollments: number;
}
export type Decision = { action: 'link'; customerId: string } | { action: 'new' } | { action: 'skip' };

export interface Recon {
  students: number;
  customers: number;
  enrollments: number;
  enrollmentsLinked: number;
  /** لكل عملة: المستحق والمدفوع والمتبقي */
  fees: Record<string, { due: number; paid: number; remaining: number }>;
}

export const newCustomerId = (studentId: string) => `cust_s_${studentId}`;

export function reconcile(students: Student[], customers: Customer[], enrollments: Enrollment[], accounts: Account[]): Recon {
  const fees: Recon['fees'] = {};
  accounts.forEach((a) => {
    const t = accountTotals(a);
    const f = (fees[a.currency] ||= { due: 0, paid: 0, remaining: 0 });
    f.due += t.due;
    f.paid += t.paid;
    f.remaining += t.remaining;
  });
  Object.values(fees).forEach((f) => {
    f.due = Math.round(f.due * 100) / 100;
    f.paid = Math.round(f.paid * 100) / 100;
    f.remaining = Math.round(f.remaining * 100) / 100;
  });
  return {
    students: students.length,
    customers: customers.length,
    enrollments: enrollments.length,
    enrollmentsLinked: enrollments.filter((e) => e.customerId).length,
    fees,
  };
}

export function buildPlan(students: Student[], customers: Customer[], enrollments: Enrollment[]) {
  const cust = new Map(customers.map((c) => [c.id, c]));
  const enrBy = new Map<string, number>();
  enrollments.forEach((e) => enrBy.set(e.studentId, (enrBy.get(e.studentId) || 0) + 1));
  // تجمع العملاء + سجلات افتراضية لما سيُنشأ (لاكتشاف تكرار الطلاب فيما بينهم)
  const pool: (Customer & { pseudo?: boolean })[] = [...customers];
  const rows: PlanRow[] = [];
  const sorted = [...students].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  for (const s of sorted) {
    const enr = enrBy.get(s.id) || 0;
    if (s.customerId && cust.has(s.customerId)) {
      rows.push({ student: s, kind: 'linked', target: s.customerId, candidates: [], enrollments: enr });
      continue;
    }
    // سبق إنشاؤه في تشغيل سابق (معرف ثابت)
    const fixed = cust.get(newCustomerId(s.id));
    if (fixed) {
      rows.push({ student: s, kind: 'exact', target: fixed.id, candidates: [], enrollments: enr });
      continue;
    }
    const cands = findCandidates({ name: s.name, phone: s.phone, whatsapp: s.whatsapp, idNumber: s.idNumber }, pool).slice(0, 4);
    const exact = cands.find((c) => c.level === 'exact' && !c.person.pseudo);
    if (exact) rows.push({ student: s, kind: 'exact', target: exact.person.id, candidates: cands, enrollments: enr });
    else if (cands.length) rows.push({ student: s, kind: 'suspected', candidates: cands, enrollments: enr });
    else rows.push({ student: s, kind: 'new', candidates: [], enrollments: enr });
    if (!exact)
      pool.push({
        id: newCustomerId(s.id),
        name: s.name,
        phone: s.phone,
        whatsapp: s.whatsapp,
        idNumber: s.idNumber,
        type: 'فرد',
        createdAt: s.createdAt,
        pseudo: true,
      });
  }
  return rows;
}

/** القرار الافتراضي: المرتبط يبقى، المطابق يُربط، المشتبه والجديد يُنشأ لهما عميل مستقل (حتى يقرر المراجع غير ذلك) */
export function defaultDecision(r: PlanRow): Decision {
  if (r.kind === 'linked') return { action: 'skip' };
  if (r.kind === 'exact' && r.target) return { action: 'link', customerId: r.target };
  return { action: 'new' };
}

/** التسجيلات التي تشير لطالب غير موجود، والمبيعات غير المرتبطة بعميل (تُعرض فقط ولا تُنسب بالاسم) */
export function orphans(students: Student[], enrollments: Enrollment[], sales: Sale[]) {
  const ids = new Set(students.map((s) => s.id));
  return {
    missingStudents: enrollments.filter((e) => !ids.has(e.studentId)),
    unlinkedSales: sales.filter((s) => !s.customerId),
  };
}

/** حقول الطالب التي تُنقل إلى العميل (لا يُستبدل حقل موجود في العميل) */
export function mergeFields(c: Partial<Customer>, s: Student) {
  const out: Record<string, string> = {};
  (['phone', 'whatsapp', 'gender', 'city', 'idNumber', 'qualification', 'notes'] as const).forEach((k) => {
    const v = (s as any)[k];
    if (v && !(c as any)[k]) out[k] = v;
  });
  if (!c.phoneKey && (out.phone || c.phone)) out.phoneKey = phoneKey(out.phone || c.phone);
  if (!c.nameKey) out.nameKey = nameKey(c.name || s.name);
  return out;
}
