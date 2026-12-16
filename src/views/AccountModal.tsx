import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { useSettings } from '../lib/hooks';
import { can } from '../lib/roles';
import { addCoursePayment, removeCoursePayment, saveFees } from '../lib/api';
import { CURRENCY_LABEL, CURRENCY_NAME, accountTotals, fmtDate, money, num, today } from '../lib/format';
import { notify } from '../lib/ops';
import { amountInWords, cutoffOf } from '../lib/finance';
import { exportReceipt } from '../lib/exporter';
import type { Account, Course, Currency, Enrollment, Payment } from '../lib/types';
import { paymentWarnings } from '../lib/paymentFix';
import { Badge, Button, Field, Input, Modal, Select, cx, errorText, toast } from '../ui';

export default function AccountModal({
  enrollment,
  account,
  course,
  onClose,
}: {
  enrollment: Enrollment;
  account?: Account;
  course: Course;
  onClose: () => void;
}) {
  const { profile } = useAuth();
  const settings = useSettings();
  const base: Account = account || {
    id: enrollment.id,
    courseId: course.id,
    studentId: enrollment.studentId,
    currency: settings.defaultCurrency,
    price: settings.defaultCurrency === 'SAR' ? course.priceSAR : course.priceYER,
    discount: 0,
    payments: [],
  };
  const [currency, setCurrency] = useState<Currency>(base.currency);
  const [price, setPrice] = useState(base.price);
  const [discount, setDiscount] = useState(base.discount);
  const [discountReason, setDiscountReason] = useState(base.discountReason || '');
  const [amount, setAmount] = useState(0);
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const canDelete = can.deleteRecords(profile?.role);
  const cutoff = cutoffOf(settings);

  const t = accountTotals({ price, discount, payments: base.payments });
  const changed = currency !== base.currency || price !== base.price || discount !== base.discount || discountReason !== (base.discountReason || '');

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      return true;
    } catch (e) {
      toast(errorText(e), true);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveFeesNow = () => {
    const { id, ...rest } = base;
    return run(() => saveFees(id, { currency, price: Number(price) || 0, discount: Number(discount) || 0, discountReason: Number(discount) > 0 ? discountReason.trim() : '' }, rest), 'تم حفظ الرسوم');
  };

  const addPayment = async () => {
    if (!(Number(amount) > 0)) return toast('اكتب المبلغ', true);
    const warn = paymentWarnings({ amount: Number(amount), date }, { currency, price: Number(price) || 0, discount: Number(discount) || 0, payments: base.payments }, course, today());
    if (warn.length && !window.confirm(`تنبيه قبل الحفظ:\n- ${warn.join('\n- ')}\n\nهل تريد تسجيل الدفعة كما هي؟`)) return;
    if (!account) {
      const ok = await saveFeesNow();
      if (!ok) return;
    }
    let saved: Payment | undefined;
    const ok = await run(async () => {
      saved = await addCoursePayment(
        enrollment.id,
        enrollment,
        course,
        { amount: Number(amount), date, method, by: profile?.name || '', note },
        settings,
        profile?.role
      );
    }, 'تم تسجيل الدفعة');
    if (ok)
      notify({ id: profile!.id, name: profile!.name }, 'payments', `${['admin', 'deputy', 'accountant'].includes(profile?.role || '') ? 'دفعة جديدة' : 'دفعة بانتظار التثبيت'}: ${num(Number(amount))} ${CURRENCY_LABEL[currency]}`, `${enrollment.studentName} - ${course.name} (${method})`, {
        link: `courses/${course.id}`,
      });
    if (ok) {
      setAmount(0);
      setNote('');
      if (saved && window.confirm('تم تسجيل الدفعة. تنزيل سند القبض PDF الآن؟')) printReceipt(saved, base.payments.length);
    }
  };

  const removePayment = async (i: number) => {
    if (!window.confirm('حذف هذه الدفعة؟ سيُحذف سند القبض المرتبط بها من المالية أيضا.')) return;
    await run(() => removeCoursePayment(enrollment.id, i), 'تم حذف الدفعة');
  };

  /** سند قبض للدفعة: يحسب المدفوع حتى هذه الدفعة */
  const printReceipt = async (p: Payment, index: number) => {
    const prior = base.payments.slice(0, index).reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const paid = prior + Number(p.amount);
    const due = t.due;
    try {
      await exportReceipt(
        {
          no: p.receiptNo,
          date: p.date,
          from: p.payerName || enrollment.studentName,
          amount: p.amount,
          currency,
          amountWords: amountInWords(p.amount, currency),
          purpose: `رسوم ${course.name}`,
          method: p.method,
          by: p.by,
          note: p.note,
          balance: { due, paid, remaining: due - paid },
          code: p.entryId || p.id,
          discount: Number(discount) > 0 ? { amount: Number(discount), reason: discountReason, before: Number(price) } : undefined,
          pending: p.pending,
        },
        settings
      );
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  return (
    <Modal title={`الحساب المالي: ${enrollment.studentName}`} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(['SAR', 'YER'] as Currency[]).map((c) => (
              <button
                key={c}
                onClick={() => {
                  setCurrency(c);
                  setPrice(c === 'SAR' ? course.priceSAR : course.priceYER);
                }}
                className={cx(
                  'h-10 rounded-lg border text-sm font-bold',
                  currency === c ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-2'
                )}
              >
                {CURRENCY_NAME[c]}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="السعر">
              <Input type="number" min={0} value={price} onChange={(e) => setPrice(Number(e.target.value))} />
            </Field>
            <Field label="الخصم">
              <Input type="number" min={0} value={discount} onChange={(e) => setDiscount(Number(e.target.value))} />
            </Field>
            {Number(discount) > 0 && (
              <Field label="سبب الخصم" className="col-span-2">
                <Input value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} placeholder="مثال: خصم مبكر، منحة..." />
              </Field>
            )}
          </div>
          {changed && <Button variant="dark" onClick={saveFeesNow} busy={busy}>حفظ تعديل الرسوم</Button>}
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-paper p-3 text-sm">
            <div><div className="text-muted">المستحق</div><b>{money(t.due, currency)}</b></div>
            <div><div className="text-muted">المدفوع</div><b className="text-emerald-700">{money(t.paid, currency)}</b></div>
            <div><div className="text-muted">المتبقي</div><b className="text-amber-700">{money(t.remaining, currency)}</b></div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="text-sm font-bold text-ink-2">تسجيل دفعة جديدة</div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={`المبلغ (${CURRENCY_NAME[currency]})`}>
              <Input type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
            </Field>
            <Field label="التاريخ">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="طريقة الدفع">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
            <Field label="ملاحظة / رقم الحوالة">
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {!['admin', 'deputy', 'accountant'].includes(profile?.role || '') && date > cutoff && (
            <p className="rounded-lg bg-brand-soft p-2 text-xs font-bold text-brand-dark">تُسجل الدفعة وتبقى معلقة في المالية حتى يثبتها المحاسب أو الإدارة.</p>
          )}
          {date <= cutoff && (
            <p className="rounded-lg bg-amber-50 p-2 text-xs font-bold text-amber-800">
              تاريخ الدفعة في فترة الأرشيف (حتى {fmtDate(cutoff)})، فلن يُنشأ لها سند قبض في المالية لأنها مسجلة في النظام السابق.
            </p>
          )}
          <Button onClick={addPayment} busy={busy} className="w-full">تسجيل الدفعة</Button>
        </div>
      </div>

      <h3 className="mb-2 mt-6 font-extrabold">سجل الدفعات</h3>
      {base.payments.length === 0 ? (
        <p className="text-sm text-muted">لا توجد دفعات.</p>
      ) : (
        <div className="divide-y divide-line rounded-lg border border-line">
          {base.payments.map((p, i) => (
            <div key={p.id || i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div>
                {p.receiptNo ? <span className="text-muted">سند {p.receiptNo} · </span> : null}
                <b>{num(p.amount)}</b> · {p.method} · {fmtDate(p.date)}
                {p.note && <span className="text-muted"> · {p.note}</span>}
                <span className="text-muted"> · بواسطة {p.by}</span>{' '}
                {p.rejected ? <Badge tone="red">مرفوض: {p.rejectReason}</Badge> : p.pending ? <Badge tone="amber">بانتظار التثبيت</Badge> : p.entryId ? <Badge tone="green">مثبت في المالية</Badge> : p.archiveRef ? <Badge tone="gray">في الأرشيف</Badge> : null}
              </div>
              <div className="flex gap-3">
                <button className="text-sm font-bold text-brand" onClick={() => printReceipt(p, i)}>سند قبض</button>
                {canDelete && (
                  <button className="text-sm font-bold text-red-600" onClick={() => removePayment(i)}>حذف</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
