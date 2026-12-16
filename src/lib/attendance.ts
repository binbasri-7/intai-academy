/**
 * حسابات البصمة والحضور (دوال خالصة قابلة للاختبار).
 * التوقيت المحلي: اليمن (UTC+3 بلا توقيت صيفي). كل الأوقات المخزنة وقت الخادم.
 *
 * القواعد المعتمدة (مستخلصة من أنظمة الحضور الشائعة):
 * - التأخير: إذا تجاوز أول دخول بداية الدوام بأكثر من دقائق السماح، تُحسب دقائق التأخير كاملة من بداية الدوام.
 * - الخروج المبكر: إذا كان آخر خروج قبل نهاية الدوام بأكثر من سماح الخروج، تُحسب الدقائق كاملة حتى نهاية الدوام.
 * - ساعات العمل: مجموع فترات (دخول ← خروج) الفعلية. الدخول المكرر يُهمل، والخروج بلا دخول «بصمة ناقصة».
 * - يوم انتهى بدخول بلا خروج: «بصمة خروج ناقصة» ولا تُحسب ساعاته حتى تُصحح بطلب تعتمده الإدارة.
 * - الغياب: يوم دوام مضى بلا أي بصمة وليس عطلة أو إجازة.
 * - الإضافي: ما زاد من ساعات العمل على ساعات الدوام المقررة في ذلك اليوم.
 */
import type { WorkSchedule } from './types';

export const TZ_OFFSET_MIN = 180;

export type PunchType = 'in' | 'out';
export type PunchMethod = 'webauthn' | 'device' | 'manual';

export interface Punch {
  id: string;
  uid: string;
  name?: string;
  type: PunchType;
  /** وقت الخادم */
  at?: { toMillis: () => number } | null;
  /** وقت الجهاز وقت الإرسال (للعرض فقط حتى يصل وقت الخادم) */
  clientAt?: number;
  day: string;
  method: PunchMethod;
  credId?: string | null;
  device?: string;
  geo?: { lat: number; lng: number; acc: number; dist?: number | null; outside?: boolean } | null;
  by?: string | null;
  reason?: string | null;
  requestId?: string | null;
  voided?: boolean;
  voidReason?: string;
  voidBy?: string;
}

export type DayKind = 'holiday' | 'leave' | 'sick' | 'mission';
export const DAY_KIND_LABEL: Record<DayKind, string> = { holiday: 'عطلة رسمية', leave: 'إجازة', sick: 'إجازة مرضية', mission: 'مهمة عمل' };

/** عطلة عامة (uid فارغ) أو إجازة شخص في يوم */
export interface DayMark {
  id: string;
  day: string;
  uid?: string | null;
  kind: DayKind;
  note?: string;
}

export interface AttRequest {
  id: string;
  uid: string;
  name: string;
  day: string;
  type: PunchType;
  time: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

export const DEFAULT_SCHEDULE: WorkSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', end: '14:00', graceMin: 10, earlyGraceMin: 0 };

/* ---------- الوقت ---------- */
const pad = (n: number) => String(n).padStart(2, '0');
export const punchMs = (p: Pick<Punch, 'at' | 'clientAt'>) => (p.at && typeof p.at.toMillis === 'function' ? p.at.toMillis() : p.clientAt || 0);
const local = (ms: number) => new Date(ms + TZ_OFFSET_MIN * 60_000);
export function localDay(ms: number) {
  const d = local(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
/** دقائق منذ منتصف الليل بالتوقيت المحلي */
export function localMinutes(ms: number) {
  const d = local(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}
export const localTime = (ms: number) => {
  const d = local(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
export const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const fmtMin = (m: number) => {
  const v = Math.round(m);
  return `${Math.floor(v / 60)}:${pad(v % 60)}`;
};
/** وقت محلي (يوم + HH:MM) إلى ملّي ثانية UTC */
export function localToMs(day: string, hhmm: string) {
  const [y, mo, d] = day.split('-').map(Number);
  return Date.UTC(y, mo - 1, d) + toMin(hhmm) * 60_000 - TZ_OFFSET_MIN * 60_000;
}
export const weekday = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
export function daysOfMonth(month: string) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${pad(i + 1)}`);
}

/** دوام يوم معين أو null إن لم يكن يوم عمل */
export function shiftFor(s: WorkSchedule | undefined, day: string): { start: number; end: number } | null {
  if (!s?.enabled) return null;
  if (s.since && day < s.since) return null;
  const wd = weekday(day);
  if (!s.days.includes(wd)) return null;
  const o = s.perDay?.[String(wd)];
  const start = toMin(o?.start || s.start);
  let end = toMin(o?.end || s.end);
  if (end <= start) end += 24 * 60;
  return { start, end };
}

/* ---------- اليوم ---------- */
export type DayStatus = 'off' | 'holiday' | 'leave' | 'future' | 'absent' | 'present' | 'ongoing' | 'incomplete';
export const STATUS_TEXT: Record<DayStatus, string> = {
  off: 'ليس يوم دوام',
  holiday: 'عطلة',
  leave: 'إجازة/مهمة',
  future: 'لم يأتِ بعد',
  absent: 'غائب',
  present: 'حاضر',
  ongoing: 'في الدوام الآن',
  incomplete: 'بصمة ناقصة',
};

export interface DayReport {
  day: string;
  status: DayStatus;
  shift: { start: number; end: number } | null;
  mark?: DayMark;
  firstIn?: number;
  lastOut?: number;
  pairs: { in: number; out?: number }[];
  workedMin: number;
  scheduledMin: number;
  lateMin: number;
  earlyMin: number;
  overtimeMin: number;
  /** عدد البصمات الناقصة (خروج بلا دخول، أو دخول بلا خروج في يوم انتهى) */
  missing: number;
  outsideCount: number;
}

/**
 * تقرير يوم واحد.
 * @param punches بصمات الشخص في ذلك اليوم (أي ترتيب، الملغاة تُهمل)
 * @param nowMs الوقت الحالي (لتمييز اليوم الجاري والمستقبل)
 */
export function dayReport(schedule: WorkSchedule | undefined, day: string, punches: Punch[], marks: DayMark[], nowMs: number): DayReport {
  const shift = shiftFor(schedule, day);
  const mark = marks.find((m) => m.day === day && m.uid) || marks.find((m) => m.day === day && !m.uid);
  const list = punches.filter((p) => !p.voided && punchMs(p) > 0).sort((a, b) => punchMs(a) - punchMs(b));
  const today = localDay(nowMs);
  const isPast = day < today;
  const nowLocal = day === today ? localMinutes(nowMs) : day < today ? 48 * 60 : -1;

  const pairs: { in: number; out?: number }[] = [];
  let missing = 0;
  let open: { in: number; out?: number } | null = null;
  for (const p of list) {
    const t = localMinutes(punchMs(p)) + (localDay(punchMs(p)) > day ? 24 * 60 : 0);
    if (p.type === 'in') {
      if (open) continue; // دخول مكرر
      open = { in: t };
      pairs.push(open);
    } else {
      if (!open) {
        missing++; // خروج بلا دخول
        continue;
      }
      open.out = t;
      open = null;
    }
  }
  if (open && isPast) missing++;

  let workedMin = 0;
  for (const pr of pairs) {
    if (pr.out !== undefined) workedMin += pr.out - pr.in;
    else if (!isPast && day === today) workedMin += Math.max(0, nowLocal - pr.in);
  }
  const firstIn = pairs[0]?.in;
  const closed = pairs.filter((p) => p.out !== undefined);
  const lastOut = closed.length ? closed[closed.length - 1].out : undefined;
  const scheduledMin = shift ? shift.end - shift.start : 0;
  const outsideCount = list.filter((p) => p.geo?.outside).length;

  const base: DayReport = { day, status: 'off', shift, mark, firstIn, lastOut, pairs, workedMin, scheduledMin: 0, lateMin: 0, earlyMin: 0, overtimeMin: 0, missing, outsideCount };

  if (!shift) {
    // يوم ليس دواما: ما عُمل فيه إضافي كله
    const st: DayStatus = !pairs.length ? 'off' : open && day === today ? 'ongoing' : missing ? 'incomplete' : 'present';
    return { ...base, status: st, workedMin: Math.round(workedMin), overtimeMin: st === 'ongoing' ? 0 : Math.round(workedMin) };
  }
  if (mark) {
    const st: DayStatus = mark.kind === 'holiday' ? 'holiday' : 'leave';
    return { ...base, status: st, workedMin: Math.round(workedMin), overtimeMin: Math.round(workedMin) };
  }
  if (!pairs.length) {
    if (day > today || (day === today && nowLocal < shift.end)) return { ...base, status: 'future', scheduledMin };
    return { ...base, status: missing ? 'incomplete' : 'absent', scheduledMin };
  }
  const grace = schedule?.graceMin || 0;
  const earlyGrace = schedule?.earlyGraceMin || 0;
  const lateRaw = (firstIn as number) - shift.start;
  const lateMin = lateRaw > grace ? Math.round(lateRaw) : 0;
  let earlyMin = 0;
  const stillIn = !!open;
  if (!stillIn && lastOut !== undefined) {
    const e = shift.end - lastOut;
    earlyMin = e > earlyGrace ? Math.round(e) : 0;
  }
  const finished = !stillIn || isPast;
  const overtimeMin = finished ? Math.max(0, Math.round(workedMin - scheduledMin)) : 0;
  let status: DayStatus = 'present';
  if (stillIn && day === today) status = 'ongoing';
  else if (missing) status = 'incomplete';
  return { ...base, status, scheduledMin, lateMin, earlyMin: status === 'incomplete' ? 0 : earlyMin, overtimeMin, workedMin: Math.round(workedMin) };
}

/* ---------- الشهر ---------- */
export interface MonthSummary {
  workdays: number;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  lateMin: number;
  earlyDays: number;
  earlyMin: number;
  workedMin: number;
  scheduledMin: number;
  overtimeMin: number;
  missing: number;
  leaveDays: number;
  holidays: number;
  outside: number;
  /** نسبة الالتزام: أيام الحضور ÷ أيام الدوام المستحقة حتى الآن */
  rate: number;
}

export function summarize(days: DayReport[]): MonthSummary {
  const s: MonthSummary = { workdays: 0, presentDays: 0, absentDays: 0, lateDays: 0, lateMin: 0, earlyDays: 0, earlyMin: 0, workedMin: 0, scheduledMin: 0, overtimeMin: 0, missing: 0, leaveDays: 0, holidays: 0, outside: 0, rate: 0 };
  for (const d of days) {
    if (d.shift && d.status !== 'future') {
      if (d.status === 'holiday') s.holidays++;
      else if (d.status === 'leave') s.leaveDays++;
      else {
        s.workdays++;
        s.scheduledMin += d.scheduledMin;
      }
    }
    if (d.shift && !d.mark && d.pairs.length && d.status !== 'future') s.presentDays++;
    if (d.status === 'absent') s.absentDays++;
    if (d.lateMin) {
      s.lateDays++;
      s.lateMin += d.lateMin;
    }
    if (d.earlyMin) {
      s.earlyDays++;
      s.earlyMin += d.earlyMin;
    }
    s.workedMin += d.workedMin;
    s.overtimeMin += d.overtimeMin;
    s.missing += d.missing;
    s.outside += d.outsideCount;
  }
  s.rate = s.workdays ? Math.round((s.presentDays / s.workdays) * 100) : 0;
  return s;
}

/** تقرير شهر لشخص: punches كل بصماته (تُوزع على الأيام حسب وقت الخادم) */
export function monthReport(schedule: WorkSchedule | undefined, month: string, punches: Punch[], marks: DayMark[], nowMs: number) {
  const byDay = new Map<string, Punch[]>();
  for (const p of punches) {
    const ms = punchMs(p);
    if (!ms) continue;
    const d = localDay(ms);
    // دخول بعد منتصف الليل لدوام ليلي يبقى ليومه؛ هنا نوزع بحسب يوم البصمة
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(p);
  }
  const days = daysOfMonth(month).map((d) => dayReport(schedule, d, byDay.get(d) || [], marks, nowMs));
  return { days, summary: summarize(days) };
}

/** المسافة بالمتر بين نقطتين */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000;
  const toR = (x: number) => (x * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat);
  const dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** نوع البصمة التالية المتوقعة: دخول إن لم يكن داخلا */
export function nextPunchType(todayPunches: Punch[]): PunchType {
  const list = todayPunches.filter((p) => !p.voided).sort((a, b) => punchMs(a) - punchMs(b));
  const last = list[list.length - 1];
  return last?.type === 'in' ? 'out' : 'in';
}
