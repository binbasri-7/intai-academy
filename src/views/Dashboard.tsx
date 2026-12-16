import { useMemo } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { can } from '../lib/roles';
import { go } from '../lib/hooks';
import { CURRENCY_LABEL, accountTotals, fmtDate, num, today, weekdayName } from '../lib/format';
import { useBalances, useDrafts, useFinAccounts, useFinMonths, useMonthEntries } from '../lib/finHooks';
import { BASE_KEY, baseOf, finCurrencies, monthName, prevMonth } from '../lib/finance';
import type { Account, Customer, Debt, FinCurrency, Student, Task } from '../lib/types';
import { Button, Card, Empty, PageHeader, Stat, cx } from '../ui';
import { useMyCourses } from './Courses';
import { periodTotals } from './finance/Finance';
import TasksPanel from './Tasks';
import Collections from './Collections';
import { useAuditRange, AuditTable } from './AuditLog';
import { STATUS_TEXT, dayReport, fmtMin, localDay, type DayMark, type Punch } from '../lib/attendance';
import { useUsers } from '../lib/hooks';
import type { UserProfile } from '../lib/types';

/** بصمتي اليوم */
function MyAttendanceCard({ me }: { me: UserProfile }) {
  const day = localDay(Date.now());
  const punches = useCollection<Punch>('att_punches', [['uid', me.id], ['day', day]]);
  const marks = useCollection<DayMark>('att_days', [['day', day]]);
  if (!me.schedule?.enabled) return null;
  const r = dayReport(me.schedule, day, punches.data, marks.data.filter((m) => !m.uid || m.uid === me.id), Date.now());
  return (
    <a href="#/attendance" className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-line bg-white p-4 hover:border-brand">
      <div>
        <div className="font-extrabold">بصمتي اليوم: {r.mark ? 'إجازة/عطلة' : r.shift ? (r.status === 'future' ? 'لم تبصم بعد' : STATUS_TEXT[r.status]) : 'ليس يوم دوام'}</div>
        <div className="text-sm text-muted">
          {r.firstIn !== undefined ? `الدخول ${fmtMin(Math.floor(r.firstIn))}` : `الدوام ${me.schedule.start} – ${me.schedule.end}`}
          {r.lateMin ? ` · تأخير ${r.lateMin} د` : ''}
          {r.workedMin ? ` · العمل ${fmtMin(r.workedMin)} س` : ''}
        </div>
      </div>
      <span className="text-sm font-bold text-brand">البصمة ‹</span>
    </a>
  );
}

/** حضور اليوم وآخر العمليات (الإدارة) */
function ManagerAttendanceCard() {
  const day = localDay(Date.now());
  const users = useUsers();
  const punches = useCollection<Punch>('att_punches', [['day', day]]);
  const marks = useCollection<DayMark>('att_days', [['day', day]]);
  const tracked = users.data.filter((u) => u.active && u.schedule?.enabled);
  const reps = tracked.map((u) => ({ u, r: dayReport(u.schedule, day, punches.data.filter((p) => p.uid === u.id), marks.data.filter((m) => !m.uid || m.uid === u.id), Date.now()) }));
  const due = reps.filter((x) => x.r.shift && !x.r.mark);
  if (!tracked.length) return null;
  return (
    <Card className="mb-6">
      <div className="flex items-center justify-between border-b border-line p-4">
        <div className="font-extrabold">حضور اليوم</div>
        <Button size="sm" variant="ghost" onClick={() => go('attendance/today')}>التفاصيل</Button>
      </div>
      <div className="grid gap-3 p-4 sm:grid-cols-4">
        <Stat label="عليهم دوام" value={due.length} />
        <Stat label="حضروا" value={due.filter((x) => x.r.pairs.length).length} />
        <Stat label="متأخرون" value={due.filter((x) => x.r.lateMin > 0).length} sub={due.filter((x) => x.r.lateMin > 0).map((x) => `${x.u.name.split(' ')[0]} ${x.r.lateMin}د`).join('، ')} />
        <Stat label="لم يبصموا" value={due.filter((x) => !x.r.pairs.length).length} sub={due.filter((x) => !x.r.pairs.length).map((x) => x.u.name.split(' ')[0]).join('، ')} />
      </div>
    </Card>
  );
}

function RecentAuditCard() {
  const day = localDay(Date.now());
  const q = useAuditRange(day, day);
  return (
    <Card className="mb-6">
      <div className="flex items-center justify-between border-b border-line p-4">
        <div className="font-extrabold">آخر العمليات اليوم</div>
        <Button size="sm" variant="ghost" onClick={() => go('audit')}>سجل العمليات</Button>
      </div>
      {q.data.length ? <AuditTable rows={q.data.slice(0, 8)} /> : <Empty>لا عمليات اليوم بعد</Empty>}
    </Card>
  );
}

/** أرصدة الصناديق والمصارف */
function FinanceCard() {
  const accounts = useFinAccounts();
  const { balances, loading } = useBalances();
  const cash = accounts.cash.filter((a) => a.active);
  if (!accounts.loading && !accounts.list.length) return null;
  return (
    <Card className="mb-6">
      <div className="flex items-center justify-between border-b border-line p-4">
        <div className="font-extrabold">أرصدة الصناديق</div>
        <Button size="sm" variant="ghost" onClick={() => go('finance')}>المالية</Button>
      </div>
      {loading ? (
        <Empty>جار الحساب…</Empty>
      ) : (
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          {cash.map((a) => (
            <div key={a.id} className="rounded-lg bg-paper p-3">
              <div className="text-sm font-bold text-muted">{a.name}</div>
              {finCurrencies().filter((c) => Math.abs(balances[a.id]?.[c] || 0) > 0.004).map((c) => (
                <div key={c} className={cx('text-lg font-extrabold', (balances[a.id]![c] || 0) < 0 && 'text-red-700')}>
                  <span className="ltr">{num(balances[a.id]![c])}</span> <span className="text-sm">{CURRENCY_LABEL[c]}</span>
                </div>
              ))}
              {!finCurrencies().some((c) => Math.abs(balances[a.id]?.[c] || 0) > 0.004) && <div className="text-muted">0</div>}
              {finCurrencies().filter((c) => c !== 'SAR' && Math.abs(balances[a.id]?.[c] || 0) > 0.004).length > 0 && (
                <div className="mt-1 text-xs text-muted">≈ {num(baseOf(balances[a.id]))} ر.س</div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** أداء الشهر الحالي ماليا */
function MonthCard() {
  const accounts = useFinAccounts();
  const m = today().slice(0, 7);
  const q = useMonthEntries(m);
  const t = useMemo(() => periodTotals(q.data, accounts.map), [q.data, accounts.map]);
  const rev = t.revenue[BASE_KEY] || 0;
  const exp = t.expense[BASE_KEY] || 0;
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-3">
      <Stat label={`الإيرادات - ${monthName(m)}`} value={<span className="text-lg text-emerald-700">{num(rev)} ر.س</span>} sub="بالمعادل السعودي" />
      <Stat label="المصروفات" value={<span className="text-lg text-red-700">{num(exp)} ر.س</span>} />
      <Stat label="صافي الربح" value={<span className={cx('text-lg', rev - exp < 0 && 'text-red-700')}>{num(rev - exp)} ر.س</span>} />
    </div>
  );
}

/** تنبيهات تحتاج إجراء */
function Alerts() {
  const { profile } = useAuth();
  const role = profile?.role;
  const manager = can.manageTasks(role);
  const fin = can.accounting(role);
  const drafts = useDrafts(fin);
  const debts = useCollection<Debt>('debts', [['status', 'requested']], can.viewDebts(role));
  const tasks = useCollection<Task>('tasks', [['status', 'submitted']], manager);
  const months = useFinMonths();
  const exchanges = drafts.data.filter((d) => d.type === 'exchange');
  const otherDrafts = drafts.data.length - exchanges.length;
  const lastMonth = prevMonth(today().slice(0, 7));
  const unlockedOld = fin && months.data.length > 0 && !months.map.get(lastMonth)?.locked && can.lockMonths(role);

  const items: { text: string; link: string; tone: string }[] = [];
  if (manager && exchanges.length) items.push({ text: `${exchanges.length} مصارفة بانتظار تأكيدك`, link: 'finance', tone: 'amber' });
  if (fin && can.postEntries(role) && otherDrafts) items.push({ text: `${otherDrafts} مبلغ/قيد بانتظار التثبيت`, link: 'finance', tone: 'amber' });
  if (debts.data.length && can.postEntries(role)) items.push({ text: `${debts.data.length} طلب صرف بانتظار المحاسب`, link: 'finance', tone: 'amber' });
  if (manager && tasks.data.length) items.push({ text: `${tasks.data.length} مهمة منجزة بانتظار مراجعتك`, link: '', tone: 'blue' });
  if (unlockedOld) items.push({ text: `لم يُقفل شهر ${monthName(lastMonth)} بعد`, link: 'finance', tone: 'gray' });
  if (!items.length) return null;
  return (
    <div className="mb-6 flex flex-wrap gap-2">
      {items.map((i) => (
        <button
          key={i.text}
          onClick={() => go(i.link)}
          className={cx(
            'rounded-lg border px-3 py-2 text-sm font-bold',
            i.tone === 'amber' && 'border-amber-300 bg-amber-50 text-amber-800',
            i.tone === 'blue' && 'border-brand bg-brand-soft text-brand-dark',
            i.tone === 'gray' && 'border-line bg-white text-ink-2'
          )}
        >
          {i.text}
        </button>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const { profile } = useAuth();
  const role = profile?.role;
  const staff = can.staff(role);
  const fees = can.fees(role);
  const manager = can.manageTasks(role);
  const { courses, enrollments, trainer } = useMyCourses();
  const students = useCollection<Student>('students', [], staff || role === 'accountant');
  const customers = useCollection<Customer>('customers', [], staff || role === 'accountant');
  const accounts = useCollection<Account>('accounts', [], fees);
  const t = today();
  const m = t.slice(0, 7);

  const counts = useMemo(() => {
    const mp = new Map<string, number>();
    enrollments.data.forEach((e) => mp.set(e.courseId, (mp.get(e.courseId) || 0) + 1));
    return mp;
  }, [enrollments.data]);

  const active = courses.data.filter((c) => c.status === 'open' || c.status === 'running');
  const todays = courses.data
    .filter((c) => c.status !== 'cancelled' && (c.sessionDates || []).includes(t))
    .map((c) => ({ c, day: c.sessionDates.indexOf(t) + 1 }));
  const upcoming = courses.data
    .filter((c) => c.status !== 'cancelled' && (c.sessionDates?.[0] || '') > t)
    .sort((a, b) => a.sessionDates[0].localeCompare(b.sessionDates[0]))
    .slice(0, 5);

  // تحصيل كل دورة حالية: المستحق والمدفوع بكل عملة
  const progress = useMemo(() => {
    const byCourse = new Map<string, { due: Partial<Record<FinCurrency, number>>; paid: Partial<Record<FinCurrency, number>> }>();
    accounts.data.forEach((a) => {
      const x = accountTotals(a);
      const p = byCourse.get(a.courseId) || { due: {}, paid: {} };
      p.due[a.currency] = (p.due[a.currency] || 0) + x.due;
      p.paid[a.currency] = (p.paid[a.currency] || 0) + x.paid;
      byCourse.set(a.courseId, p);
    });
    return byCourse;
  }, [accounts.data]);

  const newStudents = students.data.filter((s) => (s.createdAt || '').slice(0, 7) === m).length;
  const hour = new Date().getHours();

  return (
    <>
      <PageHeader
        title={`${hour < 12 ? 'صباح الخير' : 'مساء الخير'}، ${profile?.name.split(' ')[0] || ''}`}
        subtitle={`${weekdayName(t)} ${fmtDate(t)}`}
      />

      <Alerts />

      {profile && can.attendance(role) && <MyAttendanceCard me={profile} />}
      {can.attendanceAdmin(role) && <ManagerAttendanceCard />}
      {can.audit(role) && <RecentAuditCard />}

      <a href="#/guide" className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-line bg-white p-4 hover:border-brand">
        <div>
          <div className="font-extrabold">دليل الاستخدام</div>
          <div className="text-sm text-muted">خطوات مختصرة لمهامك حسب صلاحيتك، وأسئلة شائعة ورسائل الخطأ</div>
        </div>
        <span className="text-sm font-bold text-brand">فتح ‹</span>
      </a>

      {(staff || role === 'accountant') && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="الطلاب" value={num(students.data.length)} sub={newStudents ? `${newStudents} جديد هذا الشهر` : undefined} />
          <Stat label="الدورات الحالية" value={num(active.length)} sub={`${num(active.reduce((s, c) => s + (counts.get(c.id) || 0), 0))} طالب مسجل`} />
          <Stat label="العملاء" value={num(customers.data.length)} sub={`${customers.data.filter((c) => c.type !== 'فرد').length} جهة`} />
          <Stat label="كل الدورات" value={num(courses.data.length)} sub={`${courses.data.filter((c) => c.status === 'done').length} منتهية`} />
        </div>
      )}

      {can.accounting(role) && role !== 'ai_agent' && <MonthCard />}
      {can.accounting(role) && <FinanceCard />}

      <TasksPanel />

      {(staff || role === 'accountant') && <Collections limit={8} title="المطلوب تحصيله (من عليهم مبالغ)" />}

      {fees && active.length > 0 && (
        <Card className="mb-6">
          <div className="border-b border-line p-4 font-extrabold">الدورات الحالية والتحصيل</div>
          <div className="divide-y divide-line">
            {active.map((c) => {
              const p = progress.get(c.id);
              const n = counts.get(c.id) || 0;
              return (
                <button key={c.id} onClick={() => go(`courses/${c.id}`)} className="block w-full p-4 text-right hover:bg-paper/50">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold">{c.name}</span>
                      <span className="mr-2 text-sm text-muted">
                        {n}{c.seats ? ` / ${c.seats}` : ''} طالب{c.customerName ? ` · ${c.customerName}` : ''}{c.trainerName ? ` · ${c.trainerName}` : ''}
                      </span>
                    </div>
                    <div className="text-sm">
                      {p
                        ? finCurrencies().filter((cur) => (p.due[cur] || 0) > 0).map((cur) => (
                            <span key={cur} className="mr-3">
                              {num(p.paid[cur])} / {num(p.due[cur])} {CURRENCY_LABEL[cur]}
                            </span>
                          ))
                        : <span className="text-muted">لا رسوم</span>}
                    </div>
                  </div>
                  {p &&
                    finCurrencies().filter((cur) => (p.due[cur] || 0) > 0).map((cur) => {
                      const pct = Math.min(100, Math.round(((p.paid[cur] || 0) / (p.due[cur] || 1)) * 100));
                      return (
                        <div key={cur} className="mt-2 h-2 overflow-hidden rounded-full bg-paper">
                          <div className={cx('h-full rounded-full', pct >= 100 ? 'bg-emerald-500' : 'bg-brand')} style={{ width: `${pct}%` }} />
                        </div>
                      );
                    })}
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {role !== 'ai_agent' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <div className="border-b border-line p-4 font-extrabold">دورات اليوم</div>
            {todays.length === 0 ? (
              <Empty>لا توجد أيام تدريبية اليوم.</Empty>
            ) : (
              <div className="divide-y divide-line">
                {todays.map(({ c, day }) => (
                  <div key={c.id} className="flex items-center justify-between gap-3 p-4">
                    <div>
                      <div className="font-bold">{c.name}</div>
                      <div className="text-sm text-muted">
                        اليوم {day} من {c.sessionDates.length}
                        {c.time && ` · ${c.time}`}
                        {!trainer && c.trainerName && ` · ${c.trainerName}`}
                      </div>
                    </div>
                    {role !== 'accountant' && <Button size="sm" onClick={() => go(`courses/${c.id}`)}>التحضير</Button>}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <div className="border-b border-line p-4 font-extrabold">{trainer ? 'دوراتي الحالية' : 'تبدأ قريبا'}</div>
            {(trainer ? active : upcoming).length === 0 ? (
              <Empty>لا توجد دورات.</Empty>
            ) : (
              <div className="divide-y divide-line">
                {(trainer ? active : upcoming).map((c) => (
                  <button key={c.id} onClick={() => go(`courses/${c.id}`)} className="flex w-full items-center justify-between gap-3 p-4 text-right hover:bg-paper/50">
                    <div>
                      <div className="font-bold">{c.name}</div>
                      <div className="text-sm text-muted">
                        تبدأ {fmtDate(c.sessionDates[0])} · {counts.get(c.id) || 0} طالب
                      </div>
                    </div>
                    <span className="text-sm font-bold text-brand">فتح</span>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
      {manager && <p className="mt-6 text-center text-xs text-muted">تظهر هنا التنبيهات والمهام والتحصيل والأداء المالي للشهر الحالي.</p>}
    </>
  );
}
