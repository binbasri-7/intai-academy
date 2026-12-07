import { useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { go, useSettings } from '../lib/hooks';
import { can } from '../lib/roles';
import { addOrder, addOrderReceipt, deleteOrder, saveCustomer, servicesOf } from '../lib/ops';
import { CURRENCY_LABEL, CURRENCY_NAME, fmtDate, money, normalize, num, reminderMessage, today, waLink } from '../lib/format';
import { amountInWords, revenueAccountFor } from '../lib/finance';
import { exportExcel, exportPdf, exportReceipt, type Report } from '../lib/exporter';
import type { Course, Customer, Enrollment, FinCurrency, Order, Sale } from '../lib/types';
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
    return customers.data
      .filter((c) => !type || c.type === type)
      .filter((c) => !n || normalize(`${c.name} ${c.contact || ''}`).includes(n) || (c.phone || '').includes(q.trim()))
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
            {can.staff(profile?.role) && <Button onClick={() => setForm(true)}>إضافة عميل</Button>}
          </>
        }
      />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-line p-3">
          <Input className="sm:max-w-sm" placeholder="بحث بالاسم أو الجوال" value={q} onChange={(e) => setQ(e.target.value)} />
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
                    {c.contact && <div className="text-xs text-muted">{c.contact}</div>}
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

export function CustomerForm({ customer, onClose, onSaved }: { customer?: Customer; onClose: () => void; onSaved?: (id: string) => void }) {
  const { profile } = useAuth();
  const all = useCollection<Customer>('customers');
  const [f, setF] = useState<Partial<Customer>>(customer || { name: '', phone: '', type: 'فرد', contact: '', city: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const dup = !customer && f.name && all.data.find((c) => normalize(c.name) === normalize(f.name || ''));
  const submit = async () => {
    if (!f.name?.trim()) return toast('اكتب اسم العميل', true);
    setBusy(true);
    try {
      const id = await saveCustomer({ id: profile!.id, name: profile!.name }, { ...f, name: f.name.trim(), phone: (f.phone || '').trim() } as Customer);
      toast('تم الحفظ');
      onSaved?.(id!);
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
          {dup && <span className="mt-1 block text-xs font-bold text-amber-700">يوجد عميل بنفس الاسم مسبقا: {dup.name}</span>}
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
        <Field label="ملاحظات" className="sm:col-span-2">
          <Textarea value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

type Tab = 'courses' | 'orders' | 'products';

function CustomerPage({ id }: { id: string }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const settings = useSettings();
  const { customers, orders, courses, sales } = useCustomerData();
  const enrollments = useCollection<Enrollment>('enrollments');
  const c = customers.data.find((x) => x.id === id);
  const [tab, setTab] = useState<Tab>('courses');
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
  const mySales = sales.data.filter((s) => s.customerId === id || (!s.customerId && normalize(s.buyer) === normalize(c.name)));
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
      <button onClick={() => go('customers')} className="mb-3 text-sm font-bold text-muted hover:text-ink">‹ العملاء</button>
      <PageHeader
        title={c.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone="blue">{c.type}</Badge>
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
          { key: 'courses', label: `الدورات والمتدربون (${myCourses.length})` },
          { key: 'orders', label: `الخدمات والفواتير (${myOrders.length})` },
          { key: 'products', label: `المنتجات (${mySales.length})` },
        ]}
      />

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
