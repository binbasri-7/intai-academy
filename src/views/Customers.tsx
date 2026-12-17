import { useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection, useDocument } from '../lib/store';
import { go, useSettings } from '../lib/hooks';
import { can } from '../lib/roles';
import { addOrder, addOrderReceipt, deleteOrder, servicesOf } from '../lib/ops';
import { createCustomer, updatePerson } from '../lib/peopleApi';
import { findCandidates, latinDigits, phoneKey, TRAIT_LABEL, type Trait } from '../lib/people';
import CustomerMerge from './CustomerMerge';
import { createMember, type IncSession, type IncSub, type IncWallet } from '../lib/incApi';
import { CURRENCY_LABEL, CURRENCY_NAME, fmtDate, money, normalize, num, reminderMessage, today, waLink } from '../lib/format';
import { amountInWords, revenueAccountFor } from '../lib/finance';
import { exportExcel, exportPdf, exportReceipt, type Report } from '../lib/exporter';
import type { Account, Course, Customer, Enrollment, FinCurrency, Order, Sale, Student } from '../lib/types';
import { accountTotals } from '../lib/format';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Table, Tabs, Td, Textarea, errorText, toast } from '../ui';

export const CUSTOMER_TYPES = ['فرد', 'شركة', 'مدرسة', 'مؤسسة', 'جهة حكومية', 'جمعية', 'برنامج'];

type Totals = Partial<Record<FinCurrency, number>>;
const addTo = (t: Totals, c: FinCurrency, v: number) => (t[c] = Math.round(((t[c] || 0) + v) * 100) / 100);
const fmtTotals = (t: Totals) =>
  (Object.entries(t) as [FinCurrency, number][]).filter(([, v]) => Math.abs(v) > 0.004).map(([c, v]) => money(v, c)).join(' + ') || '—';

export function useCustomerData() {
  const customers = useCollection<Customer>('customers');
  const orders = useCollection<Order>('orders');
  const courses = useCollection<Course>('courses');
  const sales = useCollection<Sale>('sales');
  return { customers, orders, courses, sales };
}

/** المتبقي على العميل من طلبات الخدمات والمبيعات */
export function customerRemaining(c: Customer, orders: Order[], sales: Sale[]) {
  const t: Totals = {};
  orders.filter((o) => o.customerId === c.id).forEach((o) => addTo(t, o.currency, o.total - o.paid));
  sales.filter((s) => s.customerId === c.id).forEach((s) => addTo(t, s.currency, s.total - s.paid));
  return t;
}

export default function Customers({ id }: { id?: string }) {
  const { profile } = useAuth();
  if (id === '_merge') return can.migrate(profile?.role) ? (
    <>
      <button onClick={() => go('customers')} className="mb-3 text-sm font-bold text-muted hover:text-ink">‹ العملاء</button>
      <PageHeader title="توحيد العملاء" subtitle="ربط سجلات الطلاب بسجل العميل الموحد بالمعاينة" />
      <CustomerMerge />
    </>
  ) : <Empty>هذه الشاشة للإدارة فقط.</Empty>;
  if (id) return <CustomerPage id={id} />;
  return <CustomerList />;
}

function CustomerList() {
  const { profile } = useAuth();
  const settings = useSettings();
  const { customers, orders, courses, sales } = useCustomerData();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [form, setForm] = useState(false);

  const list = useMemo(() => {
    const n = normalize(q);
    // البحث بالاسم أو الجوال (بعد تطبيع الأرقام العربية ورمز الدولة والمسافات) أو رقم العميل
    const pk = phoneKey(q);
    const no = Number(latinDigits(q.trim()));
    return customers.data
      .filter((c) => !type || c.type === type)
      .filter(
        (c) =>
          !n ||
          normalize(`${c.name} ${c.contact || ''}`).includes(n) ||
          (pk && (phoneKey(c.phone).includes(pk) || phoneKey(c.whatsapp).includes(pk))) ||
          (no && c.customerNo === no)
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [customers.data, q, type]);

  const report = (): Report => ({
    title: 'كشف العملاء',
    info: [['العدد', String(list.length)]],
    headers: ['م', 'العميل', 'النوع', 'الجوال', 'المسؤول', 'الدورات', 'الطلبات', 'المتبقي'],
    rows: list.map((c, i) => [
      i + 1,
      c.name,
      c.type,
      c.phone || '',
      c.contact || '',
      courses.data.filter((x) => x.customerId === c.id || orders.data.some((o) => o.customerId === c.id && o.courseId === x.id)).length,
      orders.data.filter((o) => o.customerId === c.id).length,
      fmtTotals(customerRemaining(c, orders.data, sales.data)),
    ]),
    filename: 'كشف_العملاء',
  });

  return (
    <>
      <PageHeader
        title="العملاء"
        subtitle="الأفراد والشركات والجهات: الدورات المقدمة لهم، والخدمات، والمنتجات"
        actions={
          <>
            <Button variant="outline" onClick={() => exportPdf(report(), settings)}>تصدير PDF</Button>
            <Button variant="outline" onClick={() => exportExcel(report(), settings)}>تصدير Excel</Button>
            {can.migrate(profile?.role) && <Button variant="outline" onClick={() => go('customers/_merge')}>توحيد العملاء</Button>}
            {can.staff(profile?.role) && <Button onClick={() => setForm(true)}>إضافة عميل</Button>}
          </>
        }
      />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-line p-3">
          <Input className="sm:max-w-sm" placeholder="بحث بالاسم أو الجوال أو رقم العميل" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={type} onChange={(e) => setType(e.target.value)} className="sm:w-40">
            <option value="">كل الأنواع</option>
            {CUSTOMER_TYPES.map((t) => <option key={t}>{t}</option>)}
          </Select>
        </div>
        {customers.loading ? (
          <Empty>جار التحميل…</Empty>
        ) : list.length === 0 ? (
          <Empty>لا يوجد عملاء.</Empty>
        ) : (
          <Table head={['العميل', 'النوع', 'الجوال', 'الدورات', 'الطلبات', 'المتبقي عليه']}>
            {list.map((c) => {
              const rem = customerRemaining(c, orders.data, sales.data);
              return (
                <tr key={c.id} className="cursor-pointer hover:bg-paper/50" onClick={() => go(`customers/${c.id}`)}>
                  <Td>
                    <div className="font-bold">{c.name}</div>
                    <div className="text-xs text-muted">
                      {c.customerNo ? `رقم ${c.customerNo}` : ''}
                      {c.contact ? ` · ${c.contact}` : ''}
                    </div>
                  </Td>
                  <Td><Badge tone={c.type === 'فرد' ? 'gray' : 'blue'}>{c.type}</Badge></Td>
                  <Td className="ltr whitespace-nowrap text-right">{c.phone}</Td>
                  <Td>{courses.data.filter((x) => x.customerId === c.id || orders.data.some((o) => o.customerId === c.id && o.courseId === x.id)).length || ''}</Td>
                  <Td>{orders.data.filter((o) => o.customerId === c.id).length || ''}</Td>
                  <Td className="whitespace-nowrap text-sm">
                    {Object.values(rem).some((v) => (v || 0) > 0) ? <span className="font-bold text-amber-700">{fmtTotals(rem)}</span> : <span className="text-muted">—</span>}
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      {form && <CustomerForm onClose={() => setForm(false)} onSaved={(id) => go(`customers/${id}`)} />}
    </>
  );
}

export function CustomerForm({ customer, initial, onClose, onSaved, onPick }: {
  customer?: Customer;
  /** قيم أولية لعميل جديد (مثل الاسم المكتوب في البحث) */
  initial?: Partial<Customer>;
  onClose: () => void;
  onSaved?: (id: string, data: Customer) => void;
  /** عند وجود سجل مطابق: اختياره بدل فتح صفحته (للاستخدام من داخل الحاضنة) */
  onPick?: (c: Customer) => void;
}) {
  const { profile } = useAuth();
  const all = useCollection<Customer>('customers');
  const [f, setF] = useState<Partial<Customer>>(customer || { name: '', phone: '', type: 'فرد', contact: '', city: '', notes: '', ...initial });
  const [busy, setBusy] = useState(false);
  const cands = useMemo(
    () => (f.name && f.name.trim().length >= 3 ? findCandidates({ name: f.name, phone: f.phone, whatsapp: f.whatsapp, idNumber: f.idNumber }, all.data.filter((c) => c.id !== customer?.id)).slice(0, 4) : []),
    [f.name, f.phone, f.whatsapp, f.idNumber, all.data, customer]
  );
  const submit = async () => {
    if (!f.name?.trim()) return toast('اكتب اسم العميل', true);
    if (!customer && cands.some((c) => c.level === 'exact') && !window.confirm('يوجد عميل مطابق تماما. إنشاء عميل جديد رغم ذلك؟')) return;
    setBusy(true);
    try {
      const data = { ...f, name: f.name.trim(), phone: (f.phone || '').trim() } as Customer;
      let id = customer?.id;
      if (id) await updatePerson(id, data);
      else id = (await createCustomer(profile!.name, data)).id;
      toast('تم الحفظ');
      onSaved?.(id!, { ...data, id: id! });
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={customer ? 'تعديل العميل' : 'عميل جديد'}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="اسم العميل / الجهة" className="sm:col-span-2">
          <Input value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
          {cands.length > 0 && (
            <div className="mt-2 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs">
              <div className="font-bold text-amber-800">سجلات محتملة لنفس الشخص (لا دمج آلي):</div>
              {cands.map((c) => (
                <div key={c.person.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-white p-1.5">
                  <span>
                    <b>{c.person.name}</b> {c.person.customerNo ? `(رقم ${c.person.customerNo})` : ''} <span className="text-emerald-700">{c.reasons.join('، ')}</span>
                    {c.conflicts.length > 0 && <span className="text-red-700"> · {c.conflicts.join('، ')}</span>}
                  </span>
                  {!customer && onPick && <Button size="sm" variant="ghost" onClick={() => { onPick(c.person); onClose(); }}>اختياره</Button>}
                  {!customer && !onPick && <Button size="sm" variant="ghost" onClick={() => { onClose(); go(`customers/${c.person.id}`); }}>فتح</Button>}
                </div>
              ))}
            </div>
          )}
        </Field>
        <Field label="النوع">
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            {CUSTOMER_TYPES.map((t) => <option key={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="رقم الجوال / الواتساب">
          <Input className="ltr" inputMode="tel" value={f.phone || ''} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        <Field label="الشخص المسؤول (للجهات)">
          <Input value={f.contact || ''} onChange={(e) => setF({ ...f, contact: e.target.value })} />
        </Field>
        <Field label="المدينة">
          <Input value={f.city || ''} onChange={(e) => setF({ ...f, city: e.target.value })} />
        </Field>
        <Field label="رقم الواتساب (إن اختلف)">
          <Input className="ltr" inputMode="tel" value={f.whatsapp || ''} onChange={(e) => setF({ ...f, whatsapp: e.target.value })} />
        </Field>
        <Field label="الجنس">
          <Select value={f.gender || ''} onChange={(e) => setF({ ...f, gender: e.target.value })}>
            <option value="">—</option>
            <option>ذكر</option>
            <option>أنثى</option>
          </Select>
        </Field>
        <Field label="رقم الهوية">
          <Input className="ltr" value={f.idNumber || ''} onChange={(e) => setF({ ...f, idNumber: e.target.value })} />
        </Field>
        <Field label="المؤهل / الوظيفة">
          <Input value={f.qualification || ''} onChange={(e) => setF({ ...f, qualification: e.target.value })} />
        </Field>
        <Field label="ملاحظات" className="sm:col-span-2">
          <Textarea value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

type Tab = 'student' | 'courses' | 'orders' | 'products' | 'incubator';

function CustomerPage({ id }: { id: string }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const settings = useSettings();
  const { customers, orders, courses, sales } = useCustomerData();
  const enrollments = useCollection<Enrollment>('enrollments');
  const students = useCollection<Student>('students', [['customerId', id]]);
  const accounts = useCollection<Account>('accounts', [], can.fees(role));
  const members = useCollection<{ id: string; customerId: string; memberNo: number; active: boolean }>('inc_members', [['customerId', id]], can.incubatorRead(role));
  const incRead = can.incubatorRead(role);
  const wallet = useDocument<IncWallet>(incRead ? `inc_wallets/${id}` : null);
  const incSubs = useCollection<IncSub>('inc_subs', [['customerId', id]], incRead);
  const incSessions = useCollection<IncSession>('inc_sessions', [['customerId', id]], incRead);
  const c = customers.data.find((x) => x.id === id);
  const [memberBusy, setMemberBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('student');
  const back = sessionStorage.getItem('intai:return');
  const [edit, setEdit] = useState(false);
  const [order, setOrder] = useState(false);
  const [collect, setCollect] = useState<Order | null>(null);

  if (customers.loading) return <Empty>جار التحميل…</Empty>;
  if (!c) return <Card><Empty>العميل غير موجود.</Empty></Card>;

  const myOrders = orders.data.filter((o) => o.customerId === id).sort((a, b) => b.date.localeCompare(a.date));
  // الدورات المقدمة للعميل: المرتبطة به مباشرة أو عبر طلباته
  const orderCourses = new Set(myOrders.map((o) => o.courseId).filter(Boolean));
  const myCourses = courses.data
    .filter((x) => x.customerId === id || orderCourses.has(x.id))
    .sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  // المبيعات المرتبطة بمعرف العميل فقط (لا نسب بالاسم)
  const mySales = sales.data.filter((s) => s.customerId === id);
  const sids = new Set([...(c.studentIds || []), ...students.data.map((s) => s.id)]);
  const myEnr = enrollments.data.filter((e) => e.customerId === id || sids.has(e.studentId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const accMap = new Map(accounts.data.map((a) => [a.id, a]));
  const courseMap = new Map(courses.data.map((x) => [x.id, x]));
  const activeCourse = (e: Enrollment) => ['open', 'running'].includes(courseMap.get(e.courseId)?.status || '');
  const traits: { t: Trait; active: boolean }[] = [];
  if (myEnr.length) traits.push({ t: 'student', active: myEnr.some(activeCourse) });
  if (mySales.length) traits.push({ t: 'buyer', active: mySales.some((s) => s.total > s.paid) });
  if (myOrders.length) traits.push({ t: 'services', active: myOrders.some((o) => o.total > o.paid) });
  if (members.data.length) traits.push({ t: 'incubator', active: members.data.some((m) => m.active) });
  if (c.type && c.type !== 'فرد') traits.push({ t: 'company', active: true });
  const studentRem: Totals = {};
  myEnr.forEach((e) => {
    const a = accMap.get(e.id);
    if (a) addTo(studentRem, a.currency, accountTotals(a).remaining);
  });
  const billed: Totals = {};
  const paid: Totals = {};
  myOrders.forEach((o) => (addTo(billed, o.currency, o.total), addTo(paid, o.currency, o.paid)));
  mySales.forEach((s) => (addTo(billed, s.currency, s.total), addTo(paid, s.currency, s.paid)));
  const rem: Totals = {};
  (Object.keys(billed) as FinCurrency[]).forEach((k) => (rem[k] = Math.round(((billed[k] || 0) - (paid[k] || 0)) * 100) / 100));
  const hasRem = Object.values(rem).some((v) => (v || 0) > 0);
  const reasons = [...myOrders.filter((o) => o.total > o.paid).map((o) => o.service), ...mySales.filter((s) => s.total > s.paid).map((s) => s.productName)];

  const trainees = (courseId: string) =>
    enrollments.data.filter((e) => e.courseId === courseId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const traineesReport = (co: Course): Report => {
    const list = trainees(co.id);
    return {
      title: `متدربو ${c.name} - ${co.name}`,
      info: [
        ['الجهة', c.name],
        ['الدورة', co.name],
        ['البداية', fmtDate(co.sessionDates?.[0] || co.startDate)],
        ['عدد المتدربين', String(list.length)],
      ],
      headers: ['م', 'اسم المتدرب', 'الجوال', 'تاريخ التسجيل'],
      rows: list.map((e, i) => [i + 1, e.studentName, e.studentPhone, fmtDate(e.createdAt)]),
      filename: `متدربو_${c.name}_${co.name}`,
    };
  };

  const printOrderReceipt = (o: Order) => {
    const r = o.receipts[o.receipts.length - 1];
    if (!r) return;
    exportReceipt(
      {
        no: r.no,
        date: r.date,
        from: c.name,
        amount: r.amount,
        currency: o.currency,
        amountWords: amountInWords(r.amount, o.currency),
        purpose: o.service + (o.notes ? ` - ${o.notes}` : ''),
        method: r.method,
        by: o.by,
        balance: { due: o.total, paid: o.paid, remaining: o.total - o.paid },
        code: r.entryId || o.id,
      },
      settings
    ).catch((e) => toast(errorText(e), true));
  };

  return (
    <>
      <button
        onClick={() => {
          sessionStorage.removeItem('intai:return');
          go(back || 'customers');
        }}
        className="mb-3 text-sm font-bold text-muted hover:text-ink"
      >
        ‹ {back ? 'العودة إلى الدورة' : 'العملاء'}
      </button>
      <PageHeader
        title={c.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {c.customerNo && <Badge>عميل رقم {c.customerNo}</Badge>}
            <Badge tone="blue">{c.type}</Badge>
            {traits.map((x) => (
              <Badge key={x.t} tone={x.active ? 'green' : 'gray'}>{TRAIT_LABEL[x.t]}{x.active ? '' : ' (سابق)'}</Badge>
            ))}
            {c.contact && <span>المسؤول: {c.contact}</span>}
            {c.phone && (
              <a className="ltr font-bold text-brand" href={waLink(c.phone, '')} target="_blank" rel="noreferrer">
                {c.phone}
              </a>
            )}
            {c.city && <span>· {c.city}</span>}
            {c.source === 'archive' && <Badge>من الأرشيف</Badge>}
          </span>
        }
        actions={
          <>
            {hasRem && c.phone && (
              <a
                className="inline-flex h-10 items-center rounded-lg bg-emerald-600 px-4 text-[15px] font-bold text-white hover:bg-emerald-700"
                target="_blank"
                rel="noreferrer"
                href={waLink(c.phone, reminderMessage(settings.reminderText, c.contact || c.name, fmtTotals(rem), reasons.join('، ')))}
              >
                تذكير بالسداد (واتساب)
              </a>
            )}
            {can.staff(role) && <Button variant="outline" onClick={() => setEdit(true)}>تعديل</Button>}
            {can.fees(role) && <Button onClick={() => setOrder(true)}>طلب خدمة / فاتورة</Button>}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4"><div className="text-sm text-muted">الدورات المقدمة</div><div className="text-2xl font-extrabold">{myCourses.length}</div></Card>
        <Card className="p-4"><div className="text-sm text-muted">إجمالي المطلوب</div><div className="font-extrabold">{fmtTotals(billed)}</div></Card>
        <Card className="p-4"><div className="text-sm text-muted">المدفوع</div><div className="font-extrabold text-emerald-700">{fmtTotals(paid)}</div></Card>
        <Card className="p-4"><div className="text-sm text-muted">المتبقي</div><div className={`font-extrabold ${hasRem ? 'text-amber-700' : ''}`}>{fmtTotals(rem)}</div></Card>
      </div>
      {c.notes && <p className="mb-4 rounded-lg bg-white p-3 text-sm">{c.notes}</p>}

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { key: 'student', label: `الطالب: الدورات والرسوم (${myEnr.length})` },
          { key: 'courses', label: `دورات الجهة (${myCourses.length})` },
          { key: 'orders', label: `الخدمات والفواتير (${myOrders.length})` },
          { key: 'products', label: `المنتجات (${mySales.length})` },
          ...(incRead ? [{ key: 'incubator' as Tab, label: `حاضنة الأعمال (${incSessions.data.length})` }] : []),
        ]}
      />

      {tab === 'student' && (
        <Card>
          <div className="grid gap-2 border-b border-line p-3 text-sm sm:grid-cols-3">
            {c.whatsapp && <span>واتساب: <span className="ltr">{c.whatsapp}</span></span>}
            {c.idNumber && <span>الهوية: <span className="ltr">{c.idNumber}</span></span>}
            {c.qualification && <span>المؤهل: {c.qualification}</span>}
            {c.gender && <span>الجنس: {c.gender}</span>}
            {can.fees(role) && <span>المتبقي من الرسوم: <b className="text-amber-700">{fmtTotals(studentRem)}</b></span>}
          </div>
          {myEnr.length === 0 ? (
            <Empty>لا توجد تسجيلات في دورات.</Empty>
          ) : (
            <Table head={can.fees(role) ? ['الدورة', 'الحالة', 'تاريخ التسجيل', 'المستحق', 'المدفوع', 'المتبقي'] : ['الدورة', 'الحالة', 'تاريخ التسجيل']}>
              {myEnr.map((e) => {
                const a = accMap.get(e.id);
                const t = accountTotals(a);
                return (
                  <tr key={e.id}>
                    <Td>
                      <button className="text-right font-bold hover:text-brand" onClick={() => go(`courses/${e.courseId}`)}>{e.courseName}</button>
                    </Td>
                    <Td><Badge tone={activeCourse(e) ? 'green' : 'gray'}>{activeCourse(e) ? 'حالية' : 'سابقة'}</Badge></Td>
                    <Td className="text-sm text-muted">{fmtDate(e.createdAt)}</Td>
                    {can.fees(role) && (
                      <>
                        <Td>{a ? money(t.due, a.currency) : '—'}</Td>
                        <Td className="text-emerald-700">{num(t.paid)}</Td>
                        <Td>{t.remaining > 0 ? <b className="text-amber-700">{num(t.remaining)}</b> : <Badge tone="green">مسدد</Badge>}</Td>
                      </>
                    )}
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      )}

      {tab === 'courses' &&
        (myCourses.length === 0 ? (
          <Card>
            <Empty>
              لا توجد دورات مرتبطة بهذا العميل. عند إنشاء دورة لجهة اختر "الجهة المستفيدة" في بيانات الدورة.
            </Empty>
          </Card>
        ) : (
          <div className="space-y-4">
            {myCourses.map((co) => {
              // متدربو الدورة يظهرون فقط إذا كانت الدورة مقدمة لهذه الجهة؛ أما الدورة العامة فتظهر مساهمة الجهة فقط
              const own = co.customerId === id;
              if (!own) {
                const paidHere = myOrders.filter((o) => o.courseId === co.id);
                return (
                  <Card key={co.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                    <button className="text-right font-extrabold hover:text-brand" onClick={() => go(`courses/${co.id}`)}>
                      {co.name}
                      <span className="mr-2 text-sm font-normal text-muted">دورة عامة · دفع العميل عن متدرب أو أكثر</span>
                    </button>
                    <span className="text-sm font-bold">{paidHere.map((o) => money(o.paid, o.currency)).join(' + ')}</span>
                  </Card>
                );
              }
              const list = trainees(co.id);
              return (
                <Card key={co.id}>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
                    <button className="text-right font-extrabold hover:text-brand" onClick={() => go(`courses/${co.id}`)}>
                      {co.name}
                      <span className="mr-2 text-sm font-normal text-muted">
                        {fmtDate(co.sessionDates?.[0] || co.startDate)} · {list.length} متدرب
                      </span>
                    </button>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => exportPdf(traineesReport(co), settings)}>PDF</Button>
                      <Button size="sm" variant="outline" onClick={() => exportExcel(traineesReport(co), settings)}>Excel</Button>
                    </div>
                  </div>
                  {list.length === 0 ? (
                    <Empty>لم يُسجل متدربون بعد.</Empty>
                  ) : (
                    <Table head={['م', 'المتدرب', 'الجوال', 'تاريخ التسجيل']}>
                      {list.map((e, i) => (
                        <tr key={e.id}>
                          <Td className="text-muted">{i + 1}</Td>
                          <Td className="font-bold">{e.studentName}</Td>
                          <Td className="ltr whitespace-nowrap text-right">{e.studentPhone}</Td>
                          <Td className="text-sm text-muted">{fmtDate(e.createdAt)}</Td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </Card>
              );
            })}
          </div>
        ))}

      {tab === 'orders' && (
        <Card>
          {myOrders.length === 0 ? (
            <Empty>لا توجد طلبات.</Empty>
          ) : (
            <Table head={['التاريخ', 'الخدمة', 'المبلغ', 'المدفوع', 'المتبقي', '']}>
              {myOrders.map((o) => {
                const r = o.total - o.paid;
                return (
                  <tr key={o.id}>
                    <Td className="whitespace-nowrap">{fmtDate(o.date)}</Td>
                    <Td>
                      <div className="font-bold">{o.service}</div>
                      {o.notes && <div className="text-xs text-muted">{o.notes}</div>}
                      {o.source === 'archive' && <Badge>من الأرشيف</Badge>}
                    </Td>
                    <Td className="whitespace-nowrap">{money(o.total, o.currency)}</Td>
                    <Td className="whitespace-nowrap text-emerald-700">{num(o.paid)}</Td>
                    <Td className="whitespace-nowrap">{r > 0 ? <b className="text-amber-700">{num(r)}</b> : <Badge tone="green">مسدد</Badge>}</Td>
                    <Td className="whitespace-nowrap text-left">
                      {o.receipts.length > 0 && <Button size="sm" variant="ghost" onClick={() => printOrderReceipt(o)}>سند قبض</Button>}
                      {r > 0 && can.fees(role) && <Button size="sm" variant="ghost" onClick={() => setCollect(o)}>تحصيل</Button>}
                      {can.deleteRecords(role) && o.source !== 'archive' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="!text-red-600"
                          onClick={() => window.confirm('حذف الطلب وسنداته؟') && deleteOrder(o).then(() => toast('تم الحذف'), (e) => toast(errorText(e), true))}
                        >
                          حذف
                        </Button>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      )}

      {tab === 'incubator' && incRead && (
        <div className="space-y-3">
          <Card className="grid gap-3 p-4 text-sm sm:grid-cols-4">
            <div>العضوية: <b>{members.data.length ? members.data.map((m) => `#${m.memberNo}${m.active ? '' : ' (موقوفة)'}`).join('، ') : 'غير عضو'}</b></div>
            <div>الرصيد: <b>{Object.entries(wallet.data?.balances || {}).filter(([, v]) => v).map(([k, v]) => `${num(v)} ${k}`).join(' · ') || '0'}</b></div>
            <div>دقائق مدفوعة: <b>{num((wallet.data?.paidLots || []).reduce((a, l) => a + l.minutes, 0))}</b> · هدايا: <b>{num((wallet.data?.gifts || []).reduce((a, l) => a + l.minutes, 0))}</b></div>
            <div>المتبقي على الجلسات: <b>{num(incSessions.data.reduce((a, s) => a + Math.max(0, (s.debt || 0) - (s.debtPaid || 0)), 0))}</b></div>
            <div className="sm:col-span-4">
              الاشتراكات: {incSubs.data.length ? incSubs.data.map((x) => `${x.planName} (${fmtDate(x.start)} - ${fmtDate(x.end)}، ${x.status === 'active' ? 'فعال' : x.status === 'paused' ? 'موقوف' : 'منتهي'}${x.minutesLeft !== null ? `، متبقي ${num(x.minutesLeft)} دقيقة` : ''})`).join(' · ') : 'لا يوجد'}
            </div>
            {can.incubator(role) && (
              <div className="flex flex-wrap gap-2 sm:col-span-4">
                {!members.data.length && c && (
                  <Button size="sm" busy={memberBusy} onClick={async () => {
                    setMemberBusy(true);
                    try {
                      await createMember({ id: profile!.id, name: profile!.name }, c);
                      toast('أُنشئ حسابه في الحاضنة');
                    } catch (e) {
                      toast(errorText(e), true);
                    } finally {
                      setMemberBusy(false);
                    }
                  }}>إنشاء حساب في الحاضنة</Button>
                )}
                <Button size="sm" variant="outline" onClick={() => go('incubator/members')}>فتح في حاضنة الأعمال</Button>
              </div>
            )}
          </Card>
          <Card>
            {!incSessions.data.length ? (
              <Empty>لا توجد زيارات.</Empty>
            ) : (
              <Table head={['التاريخ', 'النوع', 'الدقائق', 'الإجمالي', 'المدفوع الآن', 'المتبقي', 'الإشعار']}>
                {[...incSessions.data].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((s) => (
                  <tr key={s.id}>
                    <Td>{fmtDate(s.date)}</Td>
                    <Td>{s.kind === 'room' ? 'القاعة' : `مقعد ${s.seat || ''}`}</Td>
                    <Td>{s.charge ? num(s.charge.billed) : s.status === 'closed' ? '—' : <Badge tone="blue">جارية</Badge>}</Td>
                    <Td>{s.settlement ? num(s.settlement.gross) : '—'}</Td>
                    <Td>{s.settlement ? num(s.settlement.paidNow) : '—'}</Td>
                    <Td>{(s.debt || 0) - (s.debtPaid || 0) > 0 ? <b className="text-amber-700">{num((s.debt || 0) - (s.debtPaid || 0))}</b> : '—'}</Td>
                    <Td>{s.voucherNo ? `#${s.voucherNo}` : '—'}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </div>
      )}

      {tab === 'products' && (
        <Card>
          {mySales.length === 0 ? (
            <Empty>لا توجد مشتريات منتجات. عند البيع اختر هذا العميل كمشتري.</Empty>
          ) : (
            <Table head={['التاريخ', 'المنتج', 'الكمية', 'الإجمالي', 'المتبقي']}>
              {mySales.map((s) => (
                <tr key={s.id}>
                  <Td>{fmtDate(s.date)}</Td>
                  <Td className="font-bold">{s.productName}</Td>
                  <Td>{s.qty}</Td>
                  <Td>{money(s.total, s.currency)}</Td>
                  <Td>{s.total - s.paid > 0 ? <b className="text-amber-700">{num(s.total - s.paid)}</b> : <Badge tone="green">مسدد</Badge>}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}

      {edit && <CustomerForm customer={c} onClose={() => setEdit(false)} />}
      {order && <OrderForm customer={c} courses={myCourses} onClose={() => setOrder(false)} />}
      {collect && <CollectForm order={collect} onClose={() => setCollect(null)} />}
    </>
  );
}

function OrderForm({ customer, courses, onClose }: { customer: Customer; courses: Course[]; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const services = servicesOf(settings);
  const [kind, setKind] = useState<'service' | 'course'>(courses.length ? 'course' : 'service');
  const [service, setService] = useState(services[0]?.name || '');
  const [courseId, setCourseId] = useState(courses[0]?.id || '');
  const [currency, setCurrency] = useState<FinCurrency>(settings.defaultCurrency);
  const [total, setTotal] = useState(0);
  const [paid, setPaid] = useState(0);
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const course = courses.find((x) => x.id === courseId);
  const submit = async () => {
    if (!(total > 0)) return toast('اكتب المبلغ', true);
    if (kind === 'course' && !course) return toast('اختر الدورة', true);
    setBusy(true);
    try {
      await addOrder(
        { id: profile!.id, name: profile!.name, role: profile!.role },
        customer,
        {
          service: kind === 'course' ? `دورة: ${course!.name}` : service,
          courseId: kind === 'course' ? course!.id : undefined,
          revenueAccount: kind === 'course' ? revenueAccountFor(course!) : undefined,
          date,
          currency,
          total: Number(total),
          paid: Math.min(Number(paid) || 0, Number(total)),
          method,
          notes,
        },
        settings
      );
      toast('تم تسجيل الطلب');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`طلب جديد: ${customer.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="النوع">
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'service' | 'course')}>
            <option value="service">خدمة / اشتراك</option>
            <option value="course" disabled={!courses.length}>دورة مقدمة للجهة{courses.length ? '' : ' (لا توجد دورات مرتبطة)'}</option>
          </Select>
        </Field>
        {kind === 'service' ? (
          <Field label="الخدمة">
            <Select value={service} onChange={(e) => setService(e.target.value)}>
              {services.map((s) => <option key={s.name}>{s.name}</option>)}
            </Select>
          </Field>
        ) : (
          <Field label="الدورة">
            <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              {courses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="العملة">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value as FinCurrency)}>
            {(['SAR', 'YER', 'USD'] as FinCurrency[]).map((x) => <option key={x} value={x}>{CURRENCY_NAME[x]}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="المبلغ الإجمالي">
          <Input type="number" min={0} value={total} onChange={(e) => setTotal(Number(e.target.value))} />
        </Field>
        <Field label="المدفوع الآن">
          <Input type="number" min={0} value={paid} onChange={(e) => setPaid(Number(e.target.value))} />
        </Field>
        <Field label="طريقة الدفع">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label="ملاحظات">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      <p className="mt-3 text-sm text-muted">المتبقي {num(total - paid)} {CURRENCY_LABEL[currency]} يظهر في المطلوب تحصيله حتى يُسدد.</p>
    </Modal>
  );
}

function CollectForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const [amount, setAmount] = useState(order.total - order.paid);
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(amount > 0) || amount > order.total - order.paid + 0.001) return toast('المبلغ غير صحيح', true);
    setBusy(true);
    try {
      await addOrderReceipt({ id: profile!.id, name: profile!.name, role: profile!.role }, order.id, Number(amount), method, date, settings);
      toast('تم التحصيل');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`تحصيل: ${order.service}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>تسجيل</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={`المبلغ (${CURRENCY_LABEL[order.currency]})`}>
          <Input type="number" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
        </Field>
        <Field label="طريقة الدفع">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
