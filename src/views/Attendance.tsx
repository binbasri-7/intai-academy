import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { useSettings, useUsers } from '../lib/hooks';
import { can } from '../lib/roles';
import { saveSettings } from '../lib/api';
import { WEEKDAYS } from '../lib/format';
import { exportExcel, exportPdf, type Report } from '../lib/exporter';
import {
  DAY_KIND_LABEL,
  DEFAULT_SCHEDULE,
  STATUS_TEXT,
  dayReport,
  daysOfMonth,
  fmtMin,
  localDay,
  localTime,
  monthReport,
  nextPunchType,
  periodsText,
  punchMs,
  weekday,
  type AttRequest,
  type DayKind,
  type DayMark,
  type DayReport,
  type DayStatus,
  type Punch,
  type PunchType,
} from '../lib/attendance';
import {
  biometricAvailable,
  currentPosition,
  decideRequest,
  deleteDayMark,
  manualPunch,
  punch,
  registerDevice,
  removeDevice,
  requestCorrection,
  saveDayMark,
  saveSchedule,
  verifyBiometric,
  voidPunch,
  type AttDevice,
} from '../lib/attApi';
import type { UserProfile, WorkSchedule } from '../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Stat, Table, Tabs, Td, Textarea, confirmAction, cx, errorText, toast } from '../ui';

type Tab = 'me' | 'today' | 'month' | 'requests' | 'days' | 'schedules' | 'settings';

const STATUS_TONE: Record<DayStatus, 'gray' | 'blue' | 'green' | 'red' | 'amber'> = {
  off: 'gray',
  holiday: 'blue',
  leave: 'blue',
  future: 'gray',
  absent: 'red',
  present: 'green',
  partial: 'amber',
  ongoing: 'green',
  incomplete: 'amber',
};
const METHOD_LABEL: Record<string, string> = { webauthn: 'بصمة الجهاز', device: 'زر الجهاز', manual: 'يدوية (الإدارة)' };
const nowDay = () => localDay(Date.now());
const monthOf = (d: string) => d.slice(0, 7);
const clock = (m?: number) => (m === undefined ? '—' : fmtMin(Math.floor(m) % (24 * 60)));
const shiftText = (s?: WorkSchedule) => (s?.enabled ? `${s.days.map((d) => WEEKDAYS[d]).join('، ')} · ${periodsText(s)} · سماح ${s.graceMin} د` : 'لا يوجد دوام محدد');

export default function Attendance({ tab }: { tab?: string }) {
  const { profile } = useAuth();
  const admin = can.attendanceAdmin(profile?.role);
  const items: { key: Tab; label: string }[] = [{ key: 'me', label: 'بصمتي' }];
  if (admin)
    items.push(
      { key: 'today', label: 'حضور اليوم' },
      { key: 'month', label: 'التقرير الشهري' },
      { key: 'requests', label: 'طلبات التصحيح' },
      { key: 'days', label: 'العطل والإجازات' },
      { key: 'schedules', label: 'أوقات الدوام' },
      { key: 'settings', label: 'الإعدادات' }
    );
  const t = (items.some((i) => i.key === tab) ? tab : 'me') as Tab;
  return (
    <>
      <PageHeader title="البصمة والحضور" subtitle="حضور وانصراف كل موظف بحسابه، وحساب التأخير وساعات العمل آليًا" />
      {items.length > 1 && <Tabs value={t} onChange={(k) => (window.location.hash = `/attendance/${k}`)} items={items} />}
      <div className="mt-4">
        {t === 'me' && <MyAttendance />}
        {t === 'today' && <TodayBoard />}
        {t === 'month' && <MonthBoard />}
        {t === 'requests' && <Requests />}
        {t === 'days' && <DayMarks />}
        {t === 'schedules' && <Schedules />}
        {t === 'settings' && <AttSettings />}
      </div>
    </>
  );
}

/* ======================= بصمتي ======================= */

function useNow(ms = 15_000) {
  const [n, setN] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setN(Date.now()), ms);
    return () => clearInterval(i);
  }, [ms]);
  return n;
}

function useMonthData(month: string, uid?: string) {
  const days = daysOfMonth(month);
  const range: [string, any, any][] = [
    ['day', '>=', days[0]],
    ['day', '<=', days[days.length - 1]],
  ];
  const punches = useCollection<Punch>('att_punches', uid ? [['uid', uid], ...range] : range);
  const marks = useCollection<DayMark>('att_days', range);
  return { punches: punches.data, marks: marks.data, loading: punches.loading, error: punches.error };
}

function MyAttendance() {
  const { profile } = useAuth();
  const settings = useSettings();
  const me = profile!;
  const now = useNow();
  const day = localDay(now);
  const [month, setMonth] = useState(monthOf(day));
  const data = useMonthData(month, me.id);
  const todayData = useMonthData(monthOf(day), me.id);
  const devices = useCollection<AttDevice>('att_devices', [['uid', me.id]]);
  const myReqs = useCollection<AttRequest>('att_requests', [['uid', me.id]]);
  const [bio, setBio] = useState<boolean | null>(null);
  const [busy, setBusy] = useState('');
  const [reqOpen, setReqOpen] = useState(false);
  useEffect(() => {
    biometricAvailable().then(setBio);
  }, []);

  const todayPunches = todayData.punches.filter((p) => localDay(punchMs(p) || now) === day);
  const myMarks = (ms: DayMark[]) => ms.filter((m) => !m.uid || m.uid === me.id);
  const today = dayReport(me.schedule, day, todayPunches, myMarks(todayData.marks), now);
  const next: PunchType = nextPunchType(todayPunches);
  const last = [...todayPunches].filter((p) => !p.voided).sort((a, b) => punchMs(b) - punchMs(a))[0];
  const tooSoon = !!last && now - punchMs(last) < 60_000;
  const report = useMemo(() => monthReport(me.schedule, month, data.punches.filter((p) => !p.voided), myMarks(data.marks), now), [data.punches, data.marks, month, now, me.schedule]);
  const s = report.summary;
  const needBio = !!me.schedule?.requireBiometric;
  const [showDev, setShowDev] = useState(false);
  const credIds = devices.data.map((d) => d.id);

  const doPunch = async (type: PunchType) => {
    setBusy(type);
    try {
      let method: 'webauthn' | 'device' = 'device';
      let credId: string | null = null;
      if (credIds.length && bio) {
        credId = await verifyBiometric(credIds);
        method = 'webauthn';
      } else if (needBio) {
        throw new Error(credIds.length ? 'هذا الجهاز لا يدعم البصمة؛ استخدم جهازك المسجل أو اطلب تصحيحًا' : 'سجّل بصمة جهازك أولا من الزر أدناه');
      }
      const a = settings.attendance;
      const geo = a?.geofence || a?.requireLocation ? await currentPosition() : null;
      await punch({ id: me.id, name: me.name }, { type, method, credId, geo }, a);
      toast(type === 'in' ? 'سُجلت بصمة الحضور' : 'سُجلت بصمة الانصراف');
    } catch (e: any) {
      toast(e?.name === 'NotAllowedError' ? 'أُلغيت البصمة أو انتهت مهلتها' : errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const addDevice = async () => {
    setBusy('dev');
    try {
      await registerDevice({ id: me.id, name: me.name, username: me.username }, '');
      toast('سُجلت بصمة هذا الجهاز لحسابك');
    } catch (e: any) {
      toast(e?.name === 'NotAllowedError' ? 'أُلغي التسجيل أو انتهت مهلته' : e?.name === 'InvalidStateError' ? 'هذا الجهاز مسجل مسبقًا' : errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <Card className="mb-6 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-sm font-bold text-muted">{WEEKDAYS[weekday(day)]} {day}</div>
            <div className="ltr text-right text-4xl font-extrabold">{localTime(now)}</div>
            <div className="mt-1 text-sm text-ink-2">دوامك: {shiftText(me.schedule)}</div>
            {today.shift && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge tone={STATUS_TONE[today.status]}>{STATUS_TEXT[today.status]}</Badge>
                {today.lateMin > 0 && <Badge tone="red">تأخير {today.lateMin} د</Badge>}
                {today.firstIn !== undefined && <span className="text-sm">الدخول {clock(today.firstIn)}</span>}
                {today.workedMin > 0 && <span className="text-sm">العمل {fmtMin(today.workedMin)} س</span>}
              </div>
            )}
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-64">
            <Button className="py-4 text-lg" disabled={!!busy || tooSoon || next !== 'in'} busy={busy === 'in'} onClick={() => doPunch('in')}>
              بصمة حضور
            </Button>
            <Button className="py-4 text-lg" variant="dark" disabled={!!busy || tooSoon || next !== 'out'} busy={busy === 'out'} onClick={() => doPunch('out')}>
              بصمة انصراف
            </Button>
            {tooSoon && <div className="text-center text-xs text-muted">انتظر دقيقة بين بصمتين</div>}
            <div className="text-center text-xs text-muted">بصمة الانصراف لا تُخرجك من النظام</div>
          </div>
        </div>
        {todayPunches.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3 text-sm">
            {[...todayPunches].sort((a, b) => punchMs(a) - punchMs(b)).map((p) => (
              <span key={p.id} className={cx('rounded-md bg-paper px-2 py-1', p.voided && 'line-through opacity-50')}>
                {p.type === 'in' ? 'حضور' : 'انصراف'} {localTime(punchMs(p))} · {METHOD_LABEL[p.method]}
                {p.geo?.outside ? ' · خارج المقر' : ''}
              </span>
            ))}
          </div>
        )}
      </Card>

      {needBio || devices.data.length > 0 || showDev ? (
      <Card className="mb-6 p-4">
        <div className="mb-2 font-extrabold">بصمة الجهاز</div>
        <p className="mb-3 text-sm text-ink-2">
          سجّل جهازك مرة واحدة، وبعدها يطلب منك الجهاز بصمة الإصبع أو الوجه (أو رمز القفل إن لم تكن البصمة مضبوطة) عند كل حضور وانصراف. البصمة لا تخرج من جهازك ولا تُحفظ في النظام؛ يُحفظ فقط معرف المفتاح.
          {bio === false && <b className="text-red-700"> هذا المتصفح/الجهاز لا يدعم البصمة.</b>}
          {needBio && <b> الإدارة تشترط البصمة الحيوية لحسابك.</b>}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {devices.data.map((d) => (
            <span key={d.id} className="flex items-center gap-2 rounded-md border border-line px-2 py-1 text-sm">
              {d.name} <span className="text-xs text-muted">{d.createdAt.slice(0, 10)}</span>
              <button className="text-xs text-red-700" onClick={async () => (await confirmAction('حذف بصمة هذا الجهاز؟')) && removeDevice(d.id).catch((e) => toast(errorText(e), true))}>
                حذف
              </button>
            </span>
          ))}
          <Button size="sm" variant="outline" busy={busy === 'dev'} disabled={bio === false} onClick={addDevice}>
            تسجيل بصمة هذا الجهاز
          </Button>
        </div>
      </Card>
      ) : (
        <div className="mb-6 text-sm text-muted">
          الحضور بالزر مباشرة.{' '}
          <button className="font-bold text-brand underline" onClick={() => setShowDev(true)}>تسجيل بصمة الجهاز (اختياري)</button>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-extrabold">ملخص الشهر</h2>
        <div className="flex gap-2">
          <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" />
          <Button size="sm" variant="outline" onClick={() => setReqOpen(true)}>طلب تصحيح بصمة</Button>
        </div>
      </div>
      <SummaryStats s={s} />
      <Card className="mb-6">
        <DaysTable days={report.days} punches={data.punches} />
      </Card>

      {myReqs.data.length > 0 && (
        <Card className="mb-6">
          <div className="border-b border-line p-4 font-extrabold">طلباتي</div>
          <Table head={['اليوم', 'النوع', 'الوقت', 'السبب', 'الحالة']}>
            {[...myReqs.data].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((r) => (
              <tr key={r.id}>
                <Td>{r.day}</Td>
                <Td>{r.type === 'in' ? 'حضور' : 'انصراف'}</Td>
                <Td className="ltr">{r.time}</Td>
                <Td>{r.reason}</Td>
                <Td>{r.status === 'pending' ? <Badge tone="amber">معلق</Badge> : r.status === 'approved' ? <Badge tone="green">مقبول</Badge> : <Badge tone="red">مرفوض{r.note ? `: ${r.note}` : ''}</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      {reqOpen && <RequestForm onClose={() => setReqOpen(false)} />}
    </>
  );
}

function SummaryStats({ s }: { s: ReturnType<typeof monthReport>['summary'] }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
      <Stat label="أيام الدوام" value={s.workdays} sub={`حضور ${s.presentDays} · غياب ${s.absentDays}${s.partialDays ? ` · غياب فترة ${s.partialDays}` : ""}`} />
      <Stat label="ساعات العمل" value={fmtMin(s.workedMin)} sub={`المقرر ${fmtMin(s.scheduledMin)}`} />
      <Stat label="التأخير" value={`${s.lateMin} د`} sub={`${s.lateDays} يوم`} />
      <Stat label="الخروج المبكر" value={`${s.earlyMin} د`} sub={`${s.earlyDays} يوم`} />
      <Stat label="الإضافي" value={fmtMin(s.overtimeMin)} sub={`بصمات ناقصة ${s.missing}`} />
      <Stat label="الالتزام" value={`${s.rate}%`} sub={`إجازات ${s.leaveDays} · عطل ${s.holidays}`} />
    </div>
  );
}

function DaysTable({ days, punches, onVoid }: { days: DayReport[]; punches: Punch[]; onVoid?: (p: Punch) => void }) {
  const shown = days.filter((d) => d.status !== 'off' || d.pairs.length);
  if (!shown.length) return <Empty>لا توجد أيام دوام في هذا الشهر</Empty>;
  const byDay = (day: string) => punches.filter((p) => localDay(punchMs(p)) === day).sort((a, b) => punchMs(a) - punchMs(b));
  return (
    <Table head={['اليوم', 'الحالة', 'الدخول', 'الخروج', 'العمل', 'تأخير', 'مبكر', 'إضافي', 'البصمات']}>
      {shown.map((d) => (
        <tr key={d.day}>
          <Td className="whitespace-nowrap">{WEEKDAYS[weekday(d.day)]} {d.day.slice(5)}</Td>
          <Td>
            <Badge tone={STATUS_TONE[d.status]}>{d.mark ? DAY_KIND_LABEL[d.mark.kind] : STATUS_TEXT[d.status]}</Badge>
          </Td>
          <Td className="ltr">{clock(d.firstIn)}</Td>
          <Td className="ltr">{clock(d.lastOut)}</Td>
          <Td className="ltr">{d.workedMin ? fmtMin(d.workedMin) : '—'}</Td>
          <Td className={cx(d.lateMin > 0 && 'font-bold text-red-700')}>{d.lateMin || '—'}</Td>
          <Td className={cx(d.earlyMin > 0 && 'font-bold text-amber-700')}>{d.earlyMin || '—'}</Td>
          <Td>{d.overtimeMin ? fmtMin(d.overtimeMin) : '—'}</Td>
          <Td className="text-xs">
            {byDay(d.day).map((p) => (
              <span key={p.id} className={cx('ml-2 inline-block', p.voided && 'line-through opacity-50')} title={p.reason || p.voidReason || ''}>
                {p.type === 'in' ? 'ح' : 'ص'} {localTime(punchMs(p))}
                {p.method === 'manual' ? '*' : ''}
                {onVoid && !p.voided && (
                  <button className="mr-1 text-red-700" onClick={() => onVoid(p)}>
                    إلغاء
                  </button>
                )}
              </span>
            ))}
          </Td>
        </tr>
      ))}
    </Table>
  );
}

function RequestForm({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const [day, setDay] = useState(nowDay());
  const [type, setType] = useState<PunchType>('in');
  const [time, setTime] = useState('08:00');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const limit = settings.attendance?.requestDays ?? 7;
  const submit = async () => {
    const age = (Date.parse(nowDay()) - Date.parse(day)) / 86400000;
    if (age < 0) return toast('لا يمكن طلب تصحيح ليوم قادم', true);
    if (age > limit) return toast(`طلبات التصحيح تقبل خلال ${limit} أيام فقط`, true);
    setBusy(true);
    try {
      await requestCorrection({ id: profile!.id, name: profile!.name }, { day, type, time, reason });
      toast('أُرسل الطلب للإدارة');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="طلب تصحيح بصمة" onClose={onClose} footer={<Button busy={busy} onClick={submit}>إرسال الطلب</Button>}>
      <p className="mb-3 text-sm text-muted">للبصمة المنسية أو عند تعطل الجهاز. تعتمدها الإدارة فتُضاف كبصمة يدوية بسببها.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="اليوم"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <Field label="النوع">
          <Select value={type} onChange={(e) => setType(e.target.value as PunchType)}>
            <option value="in">حضور</option>
            <option value="out">انصراف</option>
          </Select>
        </Field>
        <Field label="الوقت"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label="السبب" className="mt-3"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

/* ======================= حضور اليوم (الإدارة) ======================= */

function useStaff() {
  const users = useUsers();
  return users.data.filter((u) => u.active && u.role !== 'ai_agent').sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

function TodayBoard() {
  const { profile } = useAuth();
  const now = useNow(30_000);
  const day = localDay(now);
  const staff = useStaff();
  const punches = useCollection<Punch>('att_punches', [['day', day]]);
  const marks = useCollection<DayMark>('att_days', [['day', day]]);
  const [manual, setManual] = useState<UserProfile | null>(null);
  const rows = staff.map((u) => {
    const ps = punches.data.filter((p) => p.uid === u.id);
    return { u, r: dayReport(u.schedule, day, ps, marks.data.filter((m) => !m.uid || m.uid === u.id), now), ps };
  });
  const tracked = rows.filter((x) => x.u.schedule?.enabled);
  const count = (st: DayStatus[]) => tracked.filter((x) => st.includes(x.r.status)).length;
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="في الدوام الآن" value={count(['ongoing'])} />
        <Stat label="حضروا وانصرفوا" value={count(['present'])} />
        <Stat label="متأخرون اليوم" value={tracked.filter((x) => x.r.lateMin > 0).length} />
        <Stat label="لم يبصموا" value={tracked.filter((x) => x.r.shift && !x.r.mark && !x.r.pairs.length).length} sub="من عليهم دوام اليوم" />
      </div>
      <Card>
        <Table head={['الموظف', 'الدوام اليوم', 'الحالة', 'الدخول', 'التأخير', 'الخروج', 'العمل', '']}>
          {rows.map(({ u, r }) => (
            <tr key={u.id}>
              <Td className="font-bold">{u.name}</Td>
              <Td className="ltr">{r.shift ? r.shift.periods.map((p) => `${clock(p.start)}–${clock(p.end)}`).join(' ، ') : '—'}</Td>
              <Td>{u.schedule?.enabled ? <Badge tone={STATUS_TONE[r.status]}>{r.mark ? DAY_KIND_LABEL[r.mark.kind] : r.status === 'future' && r.shift ? 'لم يبصم بعد' : STATUS_TEXT[r.status]}</Badge> : <Badge>بلا دوام</Badge>}</Td>
              <Td className="ltr">{clock(r.firstIn)}</Td>
              <Td className={cx(r.lateMin > 0 && 'font-bold text-red-700')}>{r.lateMin ? `${r.lateMin} د` : '—'}</Td>
              <Td className="ltr">{clock(r.lastOut)}</Td>
              <Td className="ltr">{r.workedMin ? fmtMin(r.workedMin) : '—'}</Td>
              <Td className="text-left">
                <Button size="sm" variant="ghost" onClick={() => setManual(u)}>بصمة يدوية</Button>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {manual && <ManualForm user={manual} by={profile!} onClose={() => setManual(null)} />}
    </>
  );
}

function ManualForm({ user, by, onClose, day0 }: { user: UserProfile; by: UserProfile; onClose: () => void; day0?: string }) {
  const [day, setDay] = useState(day0 || nowDay());
  const [type, setType] = useState<PunchType>('in');
  const [time, setTime] = useState(user.schedule?.start || '08:00');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await manualPunch({ id: by.id, name: by.name }, { id: user.id, name: user.name }, day, time, type, reason);
      toast('أُضيفت البصمة اليدوية');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`بصمة يدوية: ${user.name}`} onClose={onClose} footer={<Button busy={busy} onClick={submit}>حفظ</Button>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="اليوم"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <Field label="النوع">
          <Select value={type} onChange={(e) => setType(e.target.value as PunchType)}>
            <option value="in">حضور</option>
            <option value="out">انصراف</option>
          </Select>
        </Field>
        <Field label="الوقت"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label="السبب (يظهر في التقرير وسجل العمليات)" className="mt-3"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

/* ======================= التقرير الشهري ======================= */

function MonthBoard() {
  const { profile } = useAuth();
  const settings = useSettings();
  const now = useNow(60_000);
  const [month, setMonth] = useState(monthOf(localDay(now)));
  const staff = useStaff().filter((u) => u.schedule?.enabled);
  const data = useMonthData(month);
  const [open, setOpen] = useState<UserProfile | null>(null);
  const rows = staff.map((u) => ({
    u,
    rep: monthReport(u.schedule, month, data.punches.filter((p) => p.uid === u.id && !p.voided), data.marks.filter((m) => !m.uid || m.uid === u.id), now),
  }));
  const report = (): Report => ({
    title: `تقرير الحضور الشهري ${month}`,
    info: [['الشهر', month], ['أعده', profile!.name]],
    headers: ['الموظف', 'أيام الدوام', 'الحضور', 'الغياب', 'غياب فترة', 'أيام التأخير', 'دقائق التأخير', 'دقائق الخروج المبكر', 'ساعات العمل', 'الساعات المقررة', 'الإضافي', 'بصمات ناقصة', 'إجازات', 'الالتزام %'],
    rows: rows.map(({ u, rep: { summary: s } }) => [u.name, s.workdays, s.presentDays, s.absentDays, s.partialDays, s.lateDays, s.lateMin, s.earlyMin, fmtMin(s.workedMin), fmtMin(s.scheduledMin), fmtMin(s.overtimeMin), s.missing, s.leaveDays, s.rate]),
    orientation: 'landscape',
    filename: `حضور_${month}`,
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" />
        <Button size="sm" variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
        <Button size="sm" variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
        <span className="text-xs text-muted">التأخير والخروج المبكر يُحسبان لكل فترة على حدة، والاستراحة بين الفترتين لا تُحسب</span>
      </div>
      <Card>
        {!rows.length ? (
          <Empty>لا يوجد موظفون لهم دوام محدد. حدد الدوام من تبويب «أوقات الدوام».</Empty>
        ) : (
          <Table head={['الموظف', 'أيام الدوام', 'حضور', 'غياب', 'تأخير', 'خروج مبكر', 'ساعات العمل', 'الإضافي', 'ناقصة', 'الالتزام', '']}>
            {rows.map(({ u, rep: { summary: s } }) => (
              <tr key={u.id}>
                <Td className="font-bold">{u.name}</Td>
                <Td>{s.workdays}</Td>
                <Td>{s.presentDays}</Td>
                <Td className={cx(s.absentDays > 0 && 'font-bold text-red-700')}>{s.absentDays}{s.partialDays ? <span className="text-xs text-amber-700"> +{s.partialDays} فترة</span> : null}</Td>
                <Td>{s.lateMin} د <span className="text-xs text-muted">({s.lateDays} يوم)</span></Td>
                <Td>{s.earlyMin} د</Td>
                <Td className="ltr">{fmtMin(s.workedMin)}</Td>
                <Td className="ltr">{fmtMin(s.overtimeMin)}</Td>
                <Td>{s.missing || '—'}</Td>
                <Td>{s.rate}%</Td>
                <Td className="text-left"><Button size="sm" variant="ghost" onClick={() => setOpen(u)}>التفاصيل</Button></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && <PersonMonth user={open} month={month} punches={data.punches.filter((p) => p.uid === open.id)} marks={data.marks.filter((m) => !m.uid || m.uid === open.id)} onClose={() => setOpen(null)} />}
    </>
  );
}

function PersonMonth({ user, month, punches, marks, onClose }: { user: UserProfile; month: string; punches: Punch[]; marks: DayMark[]; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const now = Date.now();
  const rep = monthReport(user.schedule, month, punches.filter((p) => !p.voided), marks, now);
  const [manual, setManual] = useState(false);
  const onVoid = async (p: Punch) => {
    const reason = window.prompt('سبب إلغاء البصمة؟');
    if (!reason) return;
    try {
      await voidPunch({ id: profile!.id, name: profile!.name }, p.id, reason);
      toast('أُلغيت البصمة');
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  const report = (): Report => ({
    title: `كشف حضور ${user.name} — ${month}`,
    info: [['الموظف', user.name], ['الدوام', shiftText(user.schedule)], ['الشهر', month]],
    headers: ['اليوم', 'الحالة', 'الدخول', 'الخروج', 'العمل', 'تأخير (د)', 'مبكر (د)', 'إضافي'],
    rows: rep.days.filter((d) => d.status !== 'off' || d.pairs.length).map((d) => [d.day, d.mark ? DAY_KIND_LABEL[d.mark.kind] : STATUS_TEXT[d.status], clock(d.firstIn), clock(d.lastOut), d.workedMin ? fmtMin(d.workedMin) : '', d.lateMin || '', d.earlyMin || '', d.overtimeMin ? fmtMin(d.overtimeMin) : '']),
    totals: ['الإجمالي', `حضور ${rep.summary.presentDays} / ${rep.summary.workdays}`, '', '', fmtMin(rep.summary.workedMin), rep.summary.lateMin, rep.summary.earlyMin, fmtMin(rep.summary.overtimeMin)],
    filename: `حضور_${user.name}_${month}`,
  });
  return (
    <Modal title={`${user.name} — ${month}`} onClose={onClose} wide footer={
      <>
        <Button variant="outline" onClick={() => setManual(true)}>بصمة يدوية</Button>
        <Button variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
        <Button variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
      </>
    }>
      <div className="mb-2 text-sm text-muted">{shiftText(user.schedule)} — * بصمة يدوية</div>
      <SummaryStats s={rep.summary} />
      <DaysTable days={rep.days} punches={punches} onVoid={onVoid} />
      {manual && <ManualForm user={user} by={profile!} onClose={() => setManual(false)} />}
    </Modal>
  );
}

/* ======================= طلبات التصحيح ======================= */

function Requests() {
  const { profile } = useAuth();
  const reqs = useCollection<AttRequest>('att_requests', [['status', 'pending']]);
  const [busy, setBusy] = useState('');
  const decide = async (r: AttRequest, ok: boolean) => {
    const note = ok ? '' : window.prompt('سبب الرفض؟') || '';
    setBusy(r.id);
    try {
      await decideRequest({ id: profile!.id, name: profile!.name }, r, ok, note);
      toast(ok ? 'اعتُمد الطلب وأضيفت البصمة' : 'رُفض الطلب');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  return (
    <Card>
      {!reqs.data.length ? (
        <Empty>لا توجد طلبات معلقة</Empty>
      ) : (
        <Table head={['الموظف', 'اليوم', 'النوع', 'الوقت', 'السبب', 'أُرسل', '']}>
          {[...reqs.data].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => (
            <tr key={r.id}>
              <Td className="font-bold">{r.name}</Td>
              <Td>{r.day}</Td>
              <Td>{r.type === 'in' ? 'حضور' : 'انصراف'}</Td>
              <Td className="ltr">{r.time}</Td>
              <Td>{r.reason}</Td>
              <Td className="text-xs">{r.createdAt.slice(0, 16).replace('T', ' ')}</Td>
              <Td className="whitespace-nowrap text-left">
                <Button size="sm" busy={busy === r.id} onClick={() => decide(r, true)}>اعتماد</Button>{' '}
                <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => decide(r, false)}>رفض</Button>
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

/* ======================= العطل والإجازات ======================= */

function DayMarks() {
  const { profile } = useAuth();
  const staff = useStaff();
  const [month, setMonth] = useState(monthOf(nowDay()));
  const { marks } = useMonthData(month);
  const [day, setDay] = useState(nowDay());
  const [to, setTo] = useState('');
  const [uid, setUid] = useState('');
  const [kind, setKind] = useState<DayKind>('holiday');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (kind !== 'holiday' && !uid) return toast('اختر الموظف للإجازة', true);
    setBusy(true);
    try {
      const end = to && to > day ? to : day;
      for (let d = day; d <= end; ) {
        await saveDayMark({ id: profile!.id, name: profile!.name }, { day: d, uid: kind === 'holiday' ? null : uid, kind, note, name: staff.find((u) => u.id === uid)?.name });
        const dt = new Date(d + 'T12:00:00Z');
        dt.setUTCDate(dt.getUTCDate() + 1);
        d = dt.toISOString().slice(0, 10);
      }
      toast('تم الحفظ');
      setNote('');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Card className="mb-6 p-4">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="النوع">
            <Select value={kind} onChange={(e) => setKind(e.target.value as DayKind)}>
              {Object.entries(DAY_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="الموظف">
            <Select value={kind === 'holiday' ? '' : uid} disabled={kind === 'holiday'} onChange={(e) => setUid(e.target.value)}>
              <option value="">{kind === 'holiday' ? 'الجميع' : 'اختر'}</option>
              {staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          </Field>
          <Field label="من"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label="إلى (اختياري)"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="ملاحظة"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="flex items-end"><Button busy={busy} onClick={add}>إضافة</Button></div>
        </div>
      </Card>
      <div className="mb-3"><Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" /></div>
      <Card>
        {!marks.length ? <Empty>لا توجد عطل أو إجازات في هذا الشهر</Empty> : (
          <Table head={['اليوم', 'النوع', 'الموظف', 'ملاحظة', '']}>
            {[...marks].sort((a, b) => a.day.localeCompare(b.day)).map((m: DayMark & { name?: string }) => (
              <tr key={m.id}>
                <Td>{m.day}</Td>
                <Td>{DAY_KIND_LABEL[m.kind]}</Td>
                <Td>{m.uid ? m.name || m.uid : 'الجميع'}</Td>
                <Td>{m.note}</Td>
                <Td className="text-left"><Button size="sm" variant="ghost" onClick={() => deleteDayMark(m.id).catch((e) => toast(errorText(e), true))}>حذف</Button></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

/* ======================= أوقات الدوام ======================= */

function Schedules() {
  const staff = useStaff();
  const [edit, setEdit] = useState<UserProfile | null>(null);
  return (
    <>
      <Card>
        <Table head={['الموظف', 'الدوام', 'البصمة الحيوية', '']}>
          {staff.map((u) => (
            <tr key={u.id}>
              <Td className="font-bold">{u.name}</Td>
              <Td className="text-sm">{shiftText(u.schedule)}</Td>
              <Td>{u.schedule?.requireBiometric ? <Badge tone="blue">مشروطة</Badge> : '—'}</Td>
              <Td className="text-left"><Button size="sm" variant="ghost" onClick={() => setEdit(u)}>تعديل</Button></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {edit && <ScheduleModal user={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

export function ScheduleModal({ user, onClose }: { user: UserProfile; onClose: () => void }) {
  // دوام محفوظ يبقى كما هو (فترة أو فترتان)؛ الجديد يبدأ بالافتراضي: فترتان
  const [s, setS] = useState<WorkSchedule>(user.schedule ? { ...DEFAULT_SCHEDULE, start2: '', end2: '', since: nowDay(), ...user.schedule } : { ...DEFAULT_SCHEDULE, since: nowDay() });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<WorkSchedule>) => setS((o) => ({ ...o, ...p }));
  const toggleDay = (d: number) => set({ days: s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d].sort() });
  const two = !!(s.start2 && s.end2);
  const setPer = (d: number, k: 'start' | 'end' | 'start2' | 'end2', v: string) => {
    const per = { ...(s.perDay || {}) };
    const cur = per[String(d)] || { start: s.start, end: s.end, start2: s.start2 || '', end2: s.end2 || '' };
    per[String(d)] = { ...cur, [k]: v };
    set({ perDay: per });
  };
  const setEvening = (d: number, start2: string, end2: string) => {
    const per = { ...(s.perDay || {}) };
    const cur = per[String(d)] || { start: s.start, end: s.end };
    per[String(d)] = { ...cur, start2, end2 };
    set({ perDay: per });
  };
  const clearPer = (d: number) => {
    const per = { ...(s.perDay || {}) };
    delete per[String(d)];
    set({ perDay: per });
  };
  const save = async () => {
    if (s.enabled && !s.days.length) return toast('اختر أيام الدوام', true);
    if (two && s.start2! < s.end) return toast('الفترة المسائية يجب أن تبدأ بعد نهاية الصباحية', true);
    setBusy(true);
    try {
      await saveSchedule(user.id, s);
      toast('حُفظ الدوام');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`أوقات دوام: ${user.name}`} onClose={onClose} wide footer={<Button busy={busy} onClick={save}>حفظ</Button>}>
      <label className="mb-3 flex items-center gap-2 font-bold">
        <input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> يتابع حضوره بالبصمة
      </label>
      <div className="mb-3 flex flex-wrap gap-2">
        {WEEKDAYS.map((w, i) => (
          <button key={i} onClick={() => toggleDay(i)} className={cx('rounded-lg border px-3 py-1.5 text-sm font-bold', s.days.includes(i) ? 'border-brand bg-brand-soft text-brand' : 'border-line text-muted')}>
            {w}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Field label={two ? 'بداية الفترة الصباحية' : 'بداية الدوام'}><Input type="time" value={s.start} onChange={(e) => set({ start: e.target.value })} /></Field>
        <Field label={two ? 'نهاية الفترة الصباحية' : 'نهاية الدوام'}><Input type="time" value={s.end} onChange={(e) => set({ end: e.target.value })} /></Field>
        {two && <Field label="بداية الفترة المسائية"><Input type="time" value={s.start2} onChange={(e) => set({ start2: e.target.value })} /></Field>}
        {two && <Field label="نهاية الفترة المسائية"><Input type="time" value={s.end2} onChange={(e) => set({ end2: e.target.value })} /></Field>}
        <Field label="سماح التأخير (دقيقة)"><Input type="number" min={0} value={s.graceMin} onChange={(e) => set({ graceMin: Math.max(0, +e.target.value || 0) })} /></Field>
        <Field label="سماح الخروج المبكر"><Input type="number" min={0} value={s.earlyGraceMin || 0} onChange={(e) => set({ earlyGraceMin: Math.max(0, +e.target.value || 0) })} /></Field>
        <Field label="بداية المتابعة"><Input type="date" value={s.since || ''} onChange={(e) => set({ since: e.target.value })} /></Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm font-bold">
        <input type="checkbox" checked={two} onChange={(e) => set(e.target.checked ? { start2: s.start2 || '16:30', end2: s.end2 || '20:00' } : { start2: '', end2: '' })} /> دوام بفترتين (صباحية ومسائية) — الاستراحة بينهما لا تُحسب
      </label>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={!!s.requireBiometric} onChange={(e) => set({ requireBiometric: e.target.checked })} /> اشتراط بصمة الجهاز (لا يُقبل الزر العادي)
      </label>
      <div className="mt-4 text-sm font-bold">أوقات مختلفة ليوم معين (اختياري)</div>
      <div className="mt-2 grid gap-2">
        {s.days.map((d) => {
          const o = s.perDay?.[String(d)];
          return (
            <div key={d} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-20 font-bold">{WEEKDAYS[d]}</span>
              <div className="w-28"><Input type="time" value={o?.start || s.start} onChange={(e) => setPer(d, 'start', e.target.value)} /></div>
              <div className="w-28"><Input type="time" value={o?.end || s.end} onChange={(e) => setPer(d, 'end', e.target.value)} /></div>
              {two && (o ? o.start2 && o.end2 : true) && (
                <>
                  <span className="text-muted">ثم</span>
                  <div className="w-28"><Input type="time" value={o ? o.start2 : s.start2} onChange={(e) => setPer(d, 'start2', e.target.value)} /></div>
                  <div className="w-28"><Input type="time" value={o ? o.end2 : s.end2} onChange={(e) => setPer(d, 'end2', e.target.value)} /></div>
                  <button className="text-xs text-muted underline" onClick={() => setEvening(d, '', '')}>بلا مسائية</button>
                </>
              )}
              {two && o && !(o.start2 && o.end2) && (
                <button className="text-xs text-brand underline" onClick={() => setEvening(d, s.start2 || '', s.end2 || '')}>إضافة مسائية</button>
              )}
              {o && <button className="text-xs text-red-700" onClick={() => clearPer(d)}>كالمعتاد</button>}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/* ======================= الإعدادات ======================= */

function AttSettings() {
  const settings = useSettings();
  const a = settings.attendance || {};
  const [lat, setLat] = useState(a.geofence?.lat?.toString() || '');
  const [lng, setLng] = useState(a.geofence?.lng?.toString() || '');
  const [radius, setRadius] = useState(a.geofence?.radius?.toString() || '150');
  const [requireLocation, setReq] = useState(!!a.requireLocation);
  const [openAfterLogin, setOpen] = useState(a.openAfterLogin ?? true);
  const [requestDays, setDays] = useState(String(a.requestDays ?? 7));
  const [busy, setBusy] = useState(false);
  const here = async () => {
    const p = await currentPosition();
    if (!p) return toast('تعذر تحديد الموقع', true);
    setLat(p.lat.toFixed(6));
    setLng(p.lng.toFixed(6));
    toast(`تم أخذ الموقع الحالي (دقة ${p.acc} م)`);
  };
  const save = async () => {
    setBusy(true);
    try {
      const geofence = lat && lng ? { lat: +lat, lng: +lng, radius: Math.max(20, +radius || 150) } : null;
      await saveSettings({ ...settings, attendance: { geofence, requireLocation: requireLocation && !!geofence, openAfterLogin, requestDays: Math.max(1, +requestDays || 7) } });
      toast('حُفظت إعدادات البصمة');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4">
      <label className="mb-3 flex items-center gap-2 text-sm font-bold">
        <input type="checkbox" checked={openAfterLogin} onChange={(e) => setOpen(e.target.checked)} /> فتح صفحة البصمة مباشرة بعد تسجيل الدخول (لمن عليه دوام اليوم ولم يبصم)
      </label>
      <div className="mb-2 font-extrabold">نطاق المقر (اختياري)</div>
      <p className="mb-3 text-sm text-muted">يسجل موقع كل بصمة ويعلّم البصمة خارج النطاق. عند تفعيل «اشتراط الموقع» تُرفض البصمة خارج المقر أو دون إذن الموقع.</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="خط العرض"><Input className="ltr" value={lat} onChange={(e) => setLat(e.target.value)} /></Field>
        <Field label="خط الطول"><Input className="ltr" value={lng} onChange={(e) => setLng(e.target.value)} /></Field>
        <Field label="نصف القطر (متر)"><Input type="number" value={radius} onChange={(e) => setRadius(e.target.value)} /></Field>
        <div className="flex items-end"><Button variant="outline" onClick={here}>موقعي الآن</Button></div>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={requireLocation} onChange={(e) => setReq(e.target.checked)} /> اشتراط الموقع داخل النطاق
      </label>
      <Field label="مهلة طلبات التصحيح (أيام)" className="mt-3 max-w-xs"><Input type="number" min={1} value={requestDays} onChange={(e) => setDays(e.target.value)} /></Field>
      <div className="mt-4"><Button busy={busy} onClick={save}>حفظ</Button></div>
    </Card>
  );
}
