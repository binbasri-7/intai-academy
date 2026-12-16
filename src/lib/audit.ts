/**
 * سجل العمليات: كل عملية مهمة (دخول، خروج، بصمة، مال، تسجيل، تعديل...) تُكتب في audit_log
 * بوقت الخادم. إضافة فقط: لا تعديل ولا حذف (القواعد تمنع ذلك). تقرؤه الإدارة ونائب المدير.
 * الكتابة لا تعطل العملية الأصلية إن فشلت.
 */
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { auth, db } from './firebase';

export type AuditArea = 'auth' | 'attendance' | 'finance' | 'students' | 'courses' | 'customers' | 'incubator' | 'buffet' | 'users' | 'settings' | 'migration' | 'tasks' | 'other';

export const AREA_LABEL: Record<AuditArea, string> = {
  auth: 'الدخول والخروج',
  attendance: 'البصمة والحضور',
  finance: 'المالية',
  students: 'الطلاب والدفعات',
  courses: 'الدورات',
  customers: 'العملاء',
  incubator: 'حاضنة الأعمال',
  buffet: 'البوفيه',
  users: 'المستخدمون',
  settings: 'الإعدادات',
  migration: 'الترحيل والتصحيح',
  tasks: 'المهام',
  other: 'أخرى',
};

let actor: { name: string; role: string } = { name: '', role: '' };
export function setAuditActor(a: { name: string; role: string } | null) {
  actor = a || { name: '', role: '' };
}

const clean = (o: unknown) => JSON.parse(JSON.stringify(o ?? null));

export function deviceLabel() {
  if (typeof navigator === 'undefined') return '';
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'جهاز';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : '';
  return `${os}${br ? ' · ' + br : ''}`;
}

/** تسجيل عملية (لا ينتظر ولا يرمي خطأ) */
export function audit(area: AuditArea, action: string, details?: Record<string, unknown>, target?: string) {
  const u = auth.currentUser;
  if (!u) return Promise.resolve();
  return addDoc(collection(db, 'audit_log'), {
    at: serverTimestamp(),
    uid: u.uid,
    name: actor.name,
    role: actor.role,
    area,
    action,
    target: target || null,
    details: clean(details || {}),
    device: deviceLabel(),
  }).then(
    () => undefined,
    () => undefined
  );
}

const KEYS = ['id', 'name', 'title', 'amount', 'currency', 'price', 'status', 'date', 'number', 'accountId', 'studentId', 'courseId', 'customerId', 'memberId', 'sessionId', 'seatId', 'spaceId', 'method', 'reason', 'total', 'qty', 'role', 'username', 'month', 'kind', 'memo', 'description'];

function short(v: unknown): unknown {
  if (typeof v === 'string') return v.length > 120 ? v.slice(0, 120) + '…' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return `${v.length} عنصر`;
  return undefined;
}

/** ملخص صغير لوسائط الدالة: القيم البسيطة وبعض الحقول المعروفة من الكائنات */
export function summarizeArgs(args: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  args.forEach((a, i) => {
    if (a === undefined || a === null) return;
    const s = short(a);
    if (s !== undefined) {
      out[`a${i + 1}`] = s;
      return;
    }
    if (typeof a === 'object') {
      const o = a as Record<string, unknown>;
      // كائن المستخدم الحالي (المنفّذ) لا يُلخَّص: الاسم والمعرف مسجلان أصلًا
      if ('role' in o && 'id' in o && Object.keys(o).length <= 4) return;
      for (const k of KEYS) {
        const v = short((a as Record<string, unknown>)[k]);
        if (v !== undefined && !(k in out)) out[k] = v;
      }
    }
  });
  return out;
}

/** يغلف دالة كتابة: بعد نجاحها تسجَّل العملية في سجل العمليات */
export function logged<A extends unknown[], R>(area: AuditArea, action: string, fn: (...a: A) => Promise<R>) {
  return async (...a: A): Promise<R> => {
    const r = await fn(...a);
    const target = typeof a[0] === 'string' ? (a[0] as string) : undefined;
    void audit(area, action, summarizeArgs(a), target);
    return r;
  };
}
