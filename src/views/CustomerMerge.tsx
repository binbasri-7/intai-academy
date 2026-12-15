import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { buildPlan, defaultDecision, orphans, reconcile, type Decision, type PlanKind, type Recon } from '../lib/customerMigration';
import { applyCustomerPlan, listCustomerRuns, rollbackCustomerRun, type MigrationLog } from '../lib/customerMigrationApply';
import { downloadBackup } from '../lib/backup';
import { fmtDate, num } from '../lib/format';
import type { Account, Customer, Enrollment, Sale, Student } from '../lib/types';
import { Badge, Button, Card, Empty, Select, Table, Td, Tabs, errorText, toast } from '../ui';

const KIND_LABEL: Record<PlanKind, string> = {
  linked: 'مرتبط مسبقا',
  exact: 'مطابق (يُربط)',
  suspected: 'مشتبه (يحتاج قرارا)',
  new: 'جديد (يُنشأ عميل)',
};

function ReconBox({ title, r }: { title: string; r: Recon }) {
  return (
    <Card className="p-4 text-sm">
      <div className="mb-2 font-extrabold">{title}</div>
      <div>الطلاب: {r.students} · العملاء: {r.customers}</div>
      <div>التسجيلات: {r.enrollments} (المرتبطة بعميل: {r.enrollmentsLinked})</div>
      {Object.entries(r.fees).map(([cur, f]) => (
        <div key={cur}>
          رسوم {cur}: المستحق {num(f.due)} · المدفوع {num(f.paid)} · المتبقي {num(f.remaining)}
        </div>
      ))}
    </Card>
  );
}

/** توحيد العملاء: معاينة الربط بين الطلاب والعملاء ثم التنفيذ مع سجل تراجع (الإدارة فقط) */
export default function CustomerMerge() {
  const { profile } = useAuth();
  const students = useCollection<Student>('students');
  const customers = useCollection<Customer>('customers');
  const enrollments = useCollection<Enrollment>('enrollments');
  const accounts = useCollection<Account>('accounts');
  const sales = useCollection<Sale>('sales');
  const [tab, setTab] = useState<PlanKind | 'orphans' | 'runs'>('suspected');
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [backedUp, setBackedUp] = useState(false);
  const [busy, setBusy] = useState('');
  const [runs, setRuns] = useState<MigrationLog[]>([]);
  const [before, setBefore] = useState<Recon | null>(null);
  const loading = students.loading || customers.loading || enrollments.loading || accounts.loading;

  const plan = useMemo(() => (loading ? [] : buildPlan(students.data, customers.data, enrollments.data)), [loading, students.data, customers.data, enrollments.data]);
  const recon = useMemo(() => reconcile(students.data, customers.data, enrollments.data, accounts.data), [students.data, customers.data, enrollments.data, accounts.data]);
  const orph = useMemo(() => orphans(students.data, enrollments.data, sales.data), [students.data, enrollments.data, sales.data]);
  const dec = (sid: string) => decisions[sid] || defaultDecision(plan.find((r) => r.student.id === sid)!);
  const counts = useMemo(() => {
    const c: Record<PlanKind, number> = { linked: 0, exact: 0, suspected: 0, new: 0 };
    plan.forEach((r) => c[r.kind]++);
    return c;
  }, [plan]);
  const willCreate = plan.filter((r) => r.kind !== 'linked' && dec(r.student.id).action === 'new').length;
  const willLink = plan.filter((r) => r.kind !== 'linked' && dec(r.student.id).action === 'link').length;

  const loadRuns = () => listCustomerRuns().then(setRuns).catch(() => {});
  useEffect(() => {
    loadRuns();
  }, []);

  const backup = async () => {
    setBusy('backup');
    try {
      await downloadBackup(profile?.name || '');
      setBackedUp(true);
      toast('تم تنزيل النسخة الاحتياطية');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  const apply = async () => {
    if (!backedUp) return toast('نزّل النسخة الاحتياطية أولا', true);
    if (!window.confirm(`سيُنشأ ${willCreate} عميل ويُربط ${willLink} طالب بعملاء موجودين. متابعة؟`)) return;
    setBusy('apply');
    setBefore(recon);
    try {
      const all: Record<string, Decision> = {};
      plan.forEach((r) => (all[r.student.id] = dec(r.student.id)));
      const res = await applyCustomerPlan(plan, all, profile?.name || '', (t) => toast(t));
      toast(`تم: ${res.new} عميل جديد، ${res.link} ربط. رقم التشغيل ${res.runId}`);
      loadRuns();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  const rollback = async (id: string) => {
    if (!window.confirm('التراجع عن هذا التشغيل؟ تُحذف السجلات المنشأة ويُزال الربط.')) return;
    setBusy(id);
    try {
      await rollbackCustomerRun(id);
      toast('تم التراجع');
      loadRuns();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  if (loading) return <Empty>جار التحميل…</Empty>;
  const rows = tab === 'orphans' || tab === 'runs' ? [] : plan.filter((r) => r.kind === tab);

  return (
    <div className="space-y-4">
      <Card className="p-4 text-sm leading-7">
        <div className="font-extrabold">توحيد سجل العميل</div>
        كل طالب يصبح عميلا له صفة "طالب". لا يُدمج شخصان آليا لمجرد تشابه الاسم أو الهاتف: المشتبه يبقى مستقلا حتى تختار ربطه. لا تُنسب المبيعات
        القديمة بالاسم. التنفيذ على دفعات مع سجل للتراجع، وإعادة التشغيل لا تُنشئ مكررا.
      </Card>
      <div className="grid gap-3 md:grid-cols-2">
        <ReconBox title={before ? 'قبل التنفيذ' : 'الوضع الحالي'} r={before || recon} />
        {before && <ReconBox title="بعد التنفيذ (من القاعدة)" r={recon} />}
        {!before && (
          <Card className="p-4 text-sm">
            <div className="mb-2 font-extrabold">المعاينة</div>
            {(Object.keys(counts) as PlanKind[]).map((k) => (
              <div key={k}>{KIND_LABEL[k]}: {counts[k]}</div>
            ))}
            <div className="mt-1">تسجيلات لطالب غير موجود: {orph.missingStudents.length} · مبيعات بلا عميل: {orph.unlinkedSales.length}</div>
            <div className="mt-2 font-bold">سيُنشأ {willCreate} عميل ويُربط {willLink} طالب.</div>
          </Card>
        )}
      </div>
      {before && (
        <Card className="p-3 text-sm">
          {JSON.stringify(before.fees) === JSON.stringify(recon.fees) && before.enrollments === recon.enrollments ? (
            <Badge tone="green">المطابقة سليمة: عدد التسجيلات وأرصدة الرسوم لكل عملة لم تتغير</Badge>
          ) : (
            <Badge tone="red">تحقق: اختلفت أرصدة الرسوم أو عدد التسجيلات (قد تكون عمليات أُضيفت أثناء التنفيذ)</Badge>
          )}
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={backup} busy={busy === 'backup'}>{backedUp ? 'نُزلت النسخة ✓' : '1. تنزيل نسخة احتياطية'}</Button>
        <Button onClick={apply} busy={busy === 'apply'} disabled={!backedUp || (willCreate + willLink === 0)}>2. تنفيذ الترحيل</Button>
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { key: 'suspected', label: `المشتبه (${counts.suspected})` },
          { key: 'exact', label: `المطابق (${counts.exact})` },
          { key: 'new', label: `الجديد (${counts.new})` },
          { key: 'linked', label: `المرتبط (${counts.linked})` },
          { key: 'orphans', label: 'غير مرتبط' },
          { key: 'runs', label: 'سجل التشغيل' },
        ]}
      />
      {tab === 'runs' ? (
        <Card>
          {!runs.length ? (
            <Empty>لا توجد تشغيلات سابقة.</Empty>
          ) : (
            <Table head={['التاريخ', 'بواسطة', 'جديد', 'ربط', 'الحالة', '']}>
              {runs.map((r) => (
                <tr key={r.id}>
                  <Td>{fmtDate(r.at)}</Td>
                  <Td>{r.by}</Td>
                  <Td>{r.counts.new}</Td>
                  <Td>{r.counts.link}</Td>
                  <Td><Badge tone={r.status === 'done' ? 'green' : r.status === 'running' ? 'amber' : 'gray'}>{r.status === 'done' ? 'مكتمل' : r.status === 'running' ? 'غير مكتمل' : 'تم التراجع'}</Badge></Td>
                  <Td>{r.status !== 'rolled_back' && <Button size="sm" variant="outline" onClick={() => rollback(r.id)} busy={busy === r.id}>تراجع</Button>}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      ) : tab === 'orphans' ? (
        <Card className="p-4 text-sm">
          <div className="mb-2 font-bold">تسجيلات تشير لطالب غير موجود ({orph.missingStudents.length})</div>
          {orph.missingStudents.slice(0, 50).map((e) => (
            <div key={e.id}>{e.studentName} · {e.courseName}</div>
          ))}
          <div className="mb-2 mt-4 font-bold">مبيعات غير مرتبطة بعميل ({orph.unlinkedSales.length})</div>
          <p className="text-muted">لا تُنسب بالاسم آليا. اربط البيعة من صفحة العميل عند التأكد.</p>
        </Card>
      ) : (
        <Card>
          {!rows.length ? (
            <Empty>لا يوجد.</Empty>
          ) : (
            <Table head={['الطالب', 'التسجيلات', 'المرشحون', 'القرار']}>
              {rows.slice(0, 300).map((r) => {
                const d = dec(r.student.id);
                return (
                  <tr key={r.student.id}>
                    <Td>
                      <div className="font-bold">{r.student.name}</div>
                      <div className="ltr text-right text-xs text-muted">{r.student.phone}</div>
                    </Td>
                    <Td>{r.enrollments}</Td>
                    <Td className="text-xs">
                      {r.candidates.map((c) => (
                        <div key={c.person.id} className="mb-1">
                          <b>{c.person.name}</b> {c.person.pseudo ? '(طالب آخر في هذا الترحيل)' : c.person.customerNo ? `(عميل ${c.person.customerNo})` : ''}
                          <span className="text-emerald-700"> {c.reasons.join('، ')}</span>
                          {c.conflicts.length > 0 && <span className="text-red-700"> · {c.conflicts.join('، ')}</span>}
                        </div>
                      ))}
                    </Td>
                    <Td>
                      {r.kind === 'linked' ? (
                        <Badge tone="green">مرتبط</Badge>
                      ) : (
                        <Select
                          value={d.action === 'link' ? `link:${d.customerId}` : d.action}
                          onChange={(e) => {
                            const v = e.target.value;
                            setDecisions({ ...decisions, [r.student.id]: v.startsWith('link:') ? { action: 'link', customerId: v.slice(5) } : ({ action: v } as Decision) });
                          }}
                        >
                          <option value="new">عميل جديد مستقل</option>
                          {r.target && !r.candidates.some((c) => c.person.id === r.target) && <option value={`link:${r.target}`}>ربط بالعميل المنشأ سابقا</option>}
                          {r.candidates.map((c) => (
                            <option key={c.person.id} value={`link:${c.person.id}`}>
                              {c.person.pseudo ? 'دمج مع الطالب' : 'ربط بالعميل'} {c.person.name}
                            </option>
                          ))}
                          <option value="skip">تأجيل</option>
                        </Select>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      )}
    </div>
  );
}
