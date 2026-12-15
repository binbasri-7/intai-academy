import { findCandidates } from '../lib/people';
import { useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { useSettings } from '../lib/hooks';
import { can } from '../lib/roles';
import { addSale, addSaleReceipt, deleteProduct, deleteSale, saveProduct } from '../lib/api';
import { amountInWords } from '../lib/finance';
import { notify } from '../lib/ops';
import { exportReceipt } from '../lib/exporter';
import { CURRENCY_LABEL, CURRENCY_NAME, fmtDate, money, today } from '../lib/format';
import { exportExcel, exportPdf, type Report } from '../lib/exporter';
import type { Currency, Customer, Product, Sale, Student } from '../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Table, Tabs, Td, Textarea, cx, errorText, toast } from '../ui';

export default function Products() {
  const { profile } = useAuth();
  const role = profile?.role;
  const settings = useSettings();
  const products = useCollection<Product>('products');
  const sales = useCollection<Sale>('sales');
  const [tab, setTab] = useState<'products' | 'sales'>('products');
  const [form, setForm] = useState<Product | 'new' | null>(null);
  const [sell, setSell] = useState<Product | null>(null);

  const list = [...products.data].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const salesList = [...sales.data].sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));

  const productsReport = (): Report => ({
    title: 'كشف المنتجات',
    headers: ['م', 'المنتج', 'السعر بالسعودي', 'السعر باليمني', 'المتوفر'],
    rows: list.map((p, i) => [i + 1, p.name, p.priceSAR || 0, p.priceYER || 0, p.stock]),
    filename: 'كشف_المنتجات',
  });
  const salesReport = (): Report => {
    const t = { SAR: 0, YER: 0 };
    salesList.forEach((s) => (t[s.currency] += s.total));
    return {
      title: 'كشف المبيعات',
      info: [['الإجمالي', `${money(t.SAR, 'SAR')} · ${money(t.YER, 'YER')}`]],
      headers: ['م', 'المنتج', 'المشتري', 'الكمية', 'العملة', 'الخصم', 'الإجمالي', 'المدفوع', 'المتبقي', 'التاريخ'],
      rows: salesList.map((s, i) => [i + 1, s.productName, s.buyer, s.qty, CURRENCY_LABEL[s.currency], s.discount || 0, s.total, s.paid, s.total - s.paid, fmtDate(s.date)]),
      filename: 'كشف_المبيعات',
    };
  };
  const report = tab === 'products' ? productsReport : salesReport;

  return (
    <>
      <PageHeader
        title="المنتجات"
        subtitle={`${products.data.length} منتج`}
        actions={
          <>
            <Button variant="outline" onClick={() => exportPdf(report(), settings)}>تصدير PDF</Button>
            <Button variant="outline" onClick={() => exportExcel(report(), settings)}>تصدير Excel</Button>
            {can.editProducts(role) && <Button onClick={() => setForm('new')}>إضافة منتج</Button>}
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { key: 'products', label: 'المنتجات' },
          { key: 'sales', label: `المبيعات (${sales.data.length})` },
        ]}
      />
      {tab === 'products' ? (
        <Card>
          {list.length === 0 ? (
            <Empty>{products.loading ? 'جار التحميل…' : 'لا توجد منتجات بعد.'}</Empty>
          ) : (
            <Table head={['المنتج', 'السعر بالسعودي', 'السعر باليمني', 'المتوفر', '']}>
              {list.map((p) => (
                <tr key={p.id}>
                  <Td className="font-bold">{p.name}{p.notes && <div className="text-xs font-normal text-muted">{p.notes}</div>}</Td>
                  <Td>{money(p.priceSAR, 'SAR')}</Td>
                  <Td>{money(p.priceYER, 'YER')}</Td>
                  <Td>{p.stock > 0 ? p.stock : <Badge tone="red">نفد</Badge>}</Td>
                  <Td className="whitespace-nowrap text-left">
                    {can.staff(role) && <Button size="sm" variant="ghost" onClick={() => setSell(p)} disabled={p.stock <= 0}>بيع</Button>}
                    {can.editProducts(role) && <Button size="sm" variant="ghost" onClick={() => setForm(p)}>تعديل</Button>}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      ) : (
        <Card>
          {salesList.length === 0 ? (
            <Empty>لا توجد مبيعات.</Empty>
          ) : (
            <Table head={['المنتج', 'المشتري', 'الكمية', 'الإجمالي', 'المتبقي', 'التاريخ', '']}>
              {salesList.map((s) => (
                <SaleRow key={s.id} s={s} canDelete={can.deleteRecords(role)} canSell={can.staff(role)} />
              ))}
            </Table>
          )}
        </Card>
      )}
      {form && <ProductForm product={form === 'new' ? null : form} canDelete={can.deleteRecords(role)} onClose={() => setForm(null)} />}
      {sell && <SellModal product={sell} onClose={() => setSell(null)} />}
    </>
  );
}

function SaleRow({ s, canDelete, canSell }: { s: Sale; canDelete: boolean; canSell: boolean }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const rem = s.total - s.paid;
  const settle = async () => {
    try {
      await addSaleReceipt(s.id, rem, s.method, today(), profile?.name || '', settings, profile?.role);
      toast('تم تسديد المبلغ');
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  const receipt = async () => {
    const list = s.receipts || [];
    const r = list[list.length - 1];
    try {
      await exportReceipt(
        {
          no: r?.no || undefined,
          date: r?.date || s.date,
          from: r?.payerName || s.buyer,
          amount: r ? r.amount : s.paid,
          currency: s.currency,
          amountWords: amountInWords(r ? r.amount : s.paid, s.currency),
          purpose: `شراء ${s.productName} (الكمية ${s.qty})`,
          method: r?.method || s.method,
          by: s.by,
          balance: { due: s.total, paid: s.paid, remaining: s.total - s.paid },
          code: r?.entryId || s.id,
          discount: s.discount ? { amount: s.discount, reason: s.discountReason, before: s.unitPrice * s.qty } : undefined,
          pending: r?.pending,
        },
        settings
      );
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  const remove = async () => {
    if (!window.confirm('حذف عملية البيع وإرجاع الكمية للمخزون؟')) return;
    try {
      await deleteSale(s);
      toast('تم الحذف');
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  return (
    <tr>
      <Td className="font-bold">{s.productName}</Td>
      <Td>{s.buyer}</Td>
      <Td>{s.qty}</Td>
      <Td className="whitespace-nowrap">
        {money(s.total, s.currency)}
        {s.discount ? <div className="text-xs text-muted">بعد خصم {money(s.discount, s.currency)}{s.discountReason ? ` (${s.discountReason})` : ''}</div> : null}
        {(s.receipts || []).some((r) => r.rejected) ? <div><Badge tone="red">سند مرفوض: {(s.receipts || []).find((r) => r.rejected)?.rejectReason}</Badge></div> : (s.receipts || []).some((r) => r.pending) && <div><Badge tone="amber">بانتظار التثبيت</Badge></div>}
      </Td>
      <Td className="whitespace-nowrap">{rem > 0 ? <span className="font-bold text-amber-700">{money(rem, s.currency)}</span> : <Badge tone="green">مسدد</Badge>}</Td>
      <Td className="whitespace-nowrap">{fmtDate(s.date)}</Td>
      <Td className="whitespace-nowrap text-left">
        {s.paid > 0 && <Button size="sm" variant="ghost" onClick={receipt}>سند قبض</Button>}
        {rem > 0 && canSell && <Button size="sm" variant="ghost" onClick={settle}>تسديد</Button>}
        {canDelete && <Button size="sm" variant="ghost" className="!text-red-600" onClick={remove}>حذف</Button>}
      </Td>
    </tr>
  );
}

function ProductForm({ product, canDelete, onClose }: { product: Product | null; canDelete: boolean; onClose: () => void }) {
  const [f, setF] = useState({
    name: product?.name || '',
    priceSAR: product?.priceSAR || 0,
    priceYER: product?.priceYER || 0,
    stock: product?.stock || 0,
    notes: product?.notes || '',
  });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.name.trim()) return toast('اكتب اسم المنتج', true);
    setBusy(true);
    try {
      await saveProduct({ ...f, id: product?.id, name: f.name.trim(), priceSAR: +f.priceSAR || 0, priceYER: +f.priceYER || 0, stock: +f.stock || 0 });
      toast('تم الحفظ');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!product || !window.confirm('حذف المنتج؟')) return;
    try {
      await deleteProduct(product.id);
      toast('تم الحذف');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  return (
    <Modal
      title={product ? 'تعديل المنتج' : 'إضافة منتج'}
      onClose={onClose}
      footer={
        <>
          {product && canDelete && <Button variant="danger" onClick={remove} className="ml-auto">حذف</Button>}
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="اسم المنتج" className="sm:col-span-2">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        </Field>
        <Field label="السعر بالريال السعودي">
          <Input type="number" min={0} value={f.priceSAR} onChange={(e) => setF({ ...f, priceSAR: +e.target.value })} />
        </Field>
        <Field label="السعر بالريال اليمني">
          <Input type="number" min={0} value={f.priceYER} onChange={(e) => setF({ ...f, priceYER: +e.target.value })} />
        </Field>
        <Field label="الكمية المتوفرة">
          <Input type="number" min={0} value={f.stock} onChange={(e) => setF({ ...f, stock: +e.target.value })} />
        </Field>
        <Field label="ملاحظات" className="sm:col-span-2">
          <Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

function SellModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const students = useCollection<Student>('students');
  const [currency, setCurrency] = useState<Currency>(settings.defaultCurrency);
  const [unit, setUnit] = useState(currency === 'SAR' ? product.priceSAR : product.priceYER);
  const [qty, setQty] = useState(1);
  const [buyer, setBuyer] = useState('');
  const [paidAll, setPaidAll] = useState(true);
  const [paid, setPaid] = useState(0);
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [busy, setBusy] = useState(false);
  const [discount, setDiscount] = useState(0);
  const [discountReason, setDiscountReason] = useState('');
  const gross = (Number(unit) || 0) * (Number(qty) || 0);
  const total = Math.max(0, gross - (Number(discount) || 0));
  const customers = useCollection<Customer>('customers');
  // الربط بالعميل باختيار صريح فقط (لا نسب بالاسم). البيع النقدي لمجهول يبقى بلا عميل.
  const [picked, setPicked] = useState<Customer | null>(null);
  const cands = useMemo(
    () => (!picked && buyer.trim().length >= 2 ? findCandidates({ name: buyer, phone: buyer }, customers.data).slice(0, 5) : []),
    [buyer, customers.data, picked]
  );
  const matchedCustomer = picked;
  void students;

  const submit = async () => {
    if (!(qty > 0) || qty > product.stock) return toast('الكمية غير صحيحة', true);
    if (!buyer.trim()) return toast('اكتب اسم المشتري', true);
    if (Number(discount) > gross) return toast('الخصم أكبر من المبلغ', true);
    setBusy(true);
    try {
      await addSale({
        productId: product.id,
        productName: product.name,
        buyer: buyer.trim(),
        qty: Number(qty),
        currency,
        unitPrice: Number(unit) || 0,
        ...(Number(discount) > 0 ? { discount: Number(discount), discountReason: discountReason.trim() } : {}),
        total,
        paid: paidAll ? total : Math.min(total, Number(paid) || 0),
        method,
        date: today(),
        by: profile?.name || '',
        ...(matchedCustomer ? { customerId: matchedCustomer.id, customerPhone: matchedCustomer.phone || '' } : {}),
      }, settings, profile?.role);
      toast('تم تسجيل البيع');
      notify({ id: profile!.id, name: profile!.name }, 'payments', `بيع: ${product.name} (${qty})`, `${buyer.trim()} - ${total} ${currency === 'SAR' ? 'ر.س' : 'ر.ي'}`, { link: 'products' });
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`بيع: ${product.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>تسجيل البيع</Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(['SAR', 'YER'] as Currency[]).map((c) => (
            <button
              key={c}
              onClick={() => {
                setCurrency(c);
                setUnit(c === 'SAR' ? product.priceSAR : product.priceYER);
              }}
              className={cx('h-10 rounded-lg border text-sm font-bold', currency === c ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-2')}
            >
              {CURRENCY_NAME[c]}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="سعر الوحدة">
            <Input type="number" min={0} value={unit} onChange={(e) => setUnit(+e.target.value)} />
          </Field>
          <Field label={`الكمية (المتوفر ${product.stock})`}>
            <Input type="number" min={1} max={product.stock} value={qty} onChange={(e) => setQty(+e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="الخصم (اختياري)">
            <Input type="number" min={0} value={discount} onChange={(e) => setDiscount(+e.target.value)} />
          </Field>
          {Number(discount) > 0 && (
            <Field label="سبب الخصم">
              <Input value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} />
            </Field>
          )}
        </div>
        <Field label="المشتري">
          <Input value={buyer} placeholder="اسم المشتري أو جواله (اختياري للبيع النقدي)" onChange={(e) => { setBuyer(e.target.value); setPicked(null); }} />
          {cands.length > 0 && (
            <div className="mt-1 space-y-1 text-xs">
              {cands.map((c) => (
                <button key={c.person.id} type="button" className="block w-full rounded border border-line bg-white p-1.5 text-right hover:border-brand" onClick={() => { setPicked(c.person); setBuyer(c.person.name); }}>
                  <b>{c.person.name}</b> <span className="ltr">{c.person.phone}</span> {c.person.customerNo ? `· رقم ${c.person.customerNo}` : ''} <span className="text-muted">({c.reasons.join('، ')})</span>
                </button>
              ))}
            </div>
          )}
          {matchedCustomer && <span className="mt-1 block text-xs font-bold text-emerald-700">سيُربط البيع بملف العميل: {matchedCustomer.name} (رقم {matchedCustomer.customerNo || '—'})</span>}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="الدفع">
            <Select value={paidAll ? 'all' : 'part'} onChange={(e) => setPaidAll(e.target.value === 'all')}>
              <option value="all">مدفوع كاملا</option>
              <option value="part">مدفوع جزئيا / آجل</option>
            </Select>
          </Field>
          {!paidAll ? (
            <Field label="المدفوع">
              <Input type="number" min={0} value={paid} onChange={(e) => setPaid(+e.target.value)} />
            </Field>
          ) : (
            <Field label="طريقة الدفع">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <div className="rounded-lg bg-paper p-3 text-sm">
          {Number(discount) > 0 && <span>قبل الخصم {money(gross, currency)} · الخصم {money(Number(discount), currency)} · </span>}
          الإجمالي <b>{money(total, currency)}</b>
        </div>
      </div>
    </Modal>
  );
}
