import { useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { correctAccountCurrency } from '../../lib/api';
import { planCorrection, suspectAccounts, type CorrectionPlan } from '../../lib/paymentFix';
import { CURRENCY_LABEL, num, today } from '../../lib/format';
import type { Account, Course, Currency, Enrollment, FinEntry } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Table, Td, errorText, toast } from '../../ui';

/**
 * تصحيح عملة حسابات الطلاب: يكشف الحسابات التي عملتها ريال سعودي ودفعاتها بحجم سعر الدورة
 * بالريال اليمني، ويصححها مع سنداتها بعد معاينة. لا يمس الأشهر المقفلة.
 */
export default function CurrencyFix() {
  const accounts = useCollection<Account>('accounts');
  const courses = useCollection<Course>('courses');
  const enrollments = useCollection<Enrollment>('enrollments');
  const [open, setOpen] = useState<Account | null>(null);
  const [all, setAll] = useState(false);
  const cmap = useMemo(() => new Map(courses.data.map((c) => [c.id, c])), [courses.data]);
  const names = useMemo(() => new Map(enrollments.data.map((e) => [e.id, e.studentName])), [enrollments.data]);
  const suspects = useMemo(() => suspectAccounts(accounts.data, cmap), [accounts.data, cmap]);
  const t = today();
  const future = accounts.data.filter((a) => (a.payments || []).some((p) => p.date > t));
  const list = all ? accounts.data.filter((a) => (a.payments || []).length) : [...new Map([...suspects, ...future].map((a) => [a.id, a])).values()];
  return (
    <>
      <Card className="mb-4 p-4 text-sm text-ink-2">
        يعرض الحسابات التي عملتها <b>ريال سعودي</b> ودفعاتها بحجم سعر الدورة <b>بالريال اليمني</b> (مثل 6,700 على دورة سعرها 57 ر.س / 6,700 ر.ي)، والدفعات بتاريخ مستقبلي.
        التصحيح يغير عملة الحساب وسعره، ويعيد بناء سنداته (المعلقة والمعتمدة) بنفس الرقم والحالة والصندوق، ويُسجل في سجل العمليات وفي السند نفسه. السندات في شهر مقفل لا تُعدل.
        <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> عرض كل الحسابات التي فيها دفعات</label>
      </Card>
      <Card>
        {accounts.loading ? (
          <Empty>جار التحميل…</Empty>
        ) : !list.length ? (
          <Empty>لا توجد حسابات مشتبه بعملتها أو بتاريخ دفعاتها</Empty>
        ) : (
          <Table head={['الطالب', 'الدورة', 'سعر الدورة', 'عملة الحساب', 'السعر', 'الدفعات', '']}>
            {list.map((a) => {
              const c = cmap.get(a.courseId);
              return (
                <tr key={a.id}>
                  <Td className="font-bold">{names.get(a.id) || a.studentId}</Td>
                  <Td>{c?.name || a.courseId}</Td>
                  <Td className="text-xs">{num(c?.priceSAR)} ر.س / {num(c?.priceYER)} ر.ي</Td>
                  <Td>{suspects.includes(a) ? <Badge tone="red">{CURRENCY_LABEL[a.currency]}</Badge> : CURRENCY_LABEL[a.currency]}</Td>
                  <Td>{num(a.price)}</Td>
                  <Td className="text-xs">
                    {(a.payments || []).map((p, i) => (
                      <div key={i} className={p.date > t ? 'font-bold text-amber-700' : ''}>{num(p.amount)} · {p.date}{p.pending ? ' · معلقة' : ''}</div>
                    ))}
                  </Td>
                  <Td className="text-left"><Button size="sm" onClick={() => setOpen(a)}>معاينة وتصحيح</Button></Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      {open && <FixModal acc={open} course={cmap.get(open.courseId)} student={names.get(open.id) || ''} onClose={() => setOpen(null)} />}
    </>
  );
}

function FixModal({ acc, course, student, onClose }: { acc: Account; course?: Course; student: string; onClose: () => void }) {
  const { profile } = useAuth();
  const t = today();
  const other: Currency = acc.currency === 'SAR' ? 'YER' : 'SAR';
  const [cur, setCur] = useState<Currency>(other);
  const [price, setPrice] = useState(String(other === 'YER' ? course?.priceYER ?? acc.price : course?.priceSAR ?? acc.price));
  const [reason, setReason] = useState('العملة سُجلت ريالا سعوديا والمبلغ بالريال اليمني');
  const [dates, setDates] = useState<Record<string, string>>(() => Object.fromEntries((acc.payments || []).map((p, i) => [p.id || String(i), p.date > t ? '' : p.date])));
  const [plan, setPlan] = useState<CorrectionPlan | null>(null);
  const [busy, setBusy] = useState('');
  const fixes = () => {
    const o: Record<string, string> = {};
    (acc.payments || []).forEach((p, i) => {
      const k = p.id || String(i);
      if (dates[k] && dates[k] !== p.date) o[k] = dates[k];
    });
    return o;
  };

  const preview = async () => {
    setBusy('p');
    try {
      const fx = fixes();
      if ((acc.payments || []).some((p, i) => (fx[p.id || String(i)] || p.date) > t)) throw new Error('حدد التاريخ الصحيح للدفعات ذات التاريخ المستقبلي أولا');
      const ids = (acc.payments || []).map((p) => p.entryId).filter(Boolean) as string[];
      const es = new Map<string, FinEntry>();
      for (const id of ids) {
        const s = await getDoc(doc(db, 'fin_entries', id));
        if (s.exists()) es.set(id, { id, ...s.data() } as FinEntry);
      }
      const months = await getDocs(collection(db, 'fin_months'));
      const locked = new Set(months.docs.filter((d) => d.data().locked).map((d) => d.id));
      setPlan(planCorrection(acc, es, cur, Number(price) || 0, locked, fx));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const apply = async () => {
    setBusy('a');
    try {
      await correctAccountCurrency({ id: profile!.id, name: profile!.name }, acc.id, cur, Number(price) || 0, reason, fixes());
      toast('تم التصحيح');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal title={`تصحيح حساب ${student}`} onClose={onClose} wide footer={
      <>
        <Button variant="outline" busy={busy === 'p'} onClick={preview}>معاينة</Button>
        <Button disabled={!plan || plan.blocked.length > 0} busy={busy === 'a'} onClick={apply}>تطبيق التصحيح</Button>
      </>
    }>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="العملة الصحيحة">
          <Select value={cur} onChange={(e) => { setCur(e.target.value as Currency); setPlan(null); }}>
            <option value="YER">ريال يمني</option>
            <option value="SAR">ريال سعودي</option>
          </Select>
        </Field>
        <Field label="سعر الدورة بهذه العملة"><Input type="number" value={price} onChange={(e) => { setPrice(e.target.value); setPlan(null); }} /></Field>
        <Field label="السبب"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      <div className="mt-4 text-sm font-bold">الدفعات (المبلغ يبقى كما هو؛ تتغير العملة)</div>
      <Table head={['المبلغ', 'التاريخ', 'التاريخ الصحيح', 'الحالة']}>
        {(acc.payments || []).map((p, i) => {
          const k = p.id || String(i);
          return (
            <tr key={k}>
              <Td>{num(p.amount)} {CURRENCY_LABEL[acc.currency]} ← {num(p.amount)} {CURRENCY_LABEL[cur]}</Td>
              <Td className={p.date > t ? 'font-bold text-amber-700' : ''}>{p.date}{p.date > t ? ' (مستقبلي)' : ''}</Td>
              <Td><Input type="date" value={dates[k] || ''} max={t} onChange={(e) => { setDates({ ...dates, [k]: e.target.value }); setPlan(null); }} /></Td>
              <Td>{p.pending ? 'معلقة' : p.rejected ? 'مرفوضة' : p.entryId ? 'مرتبطة بسند' : '—'}</Td>
            </tr>
          );
        })}
      </Table>
      {plan && (
        <div className="mt-4 rounded-lg bg-paper p-3 text-sm">
          {plan.blocked.length ? (
            <div className="font-bold text-red-700">{plan.blocked.join('، ')}. افتح الشهر من «إقفال الأشهر» أو صحح بقيد تسوية.</div>
          ) : (
            <>
              <div className="font-bold">سيتم:</div>
              <ul className="mt-1 list-inside list-disc">
                <li>عملة الحساب {CURRENCY_LABEL[plan.oldCurrency]} ← {CURRENCY_LABEL[plan.newCurrency]}، والسعر {num(plan.oldPrice)} ← {num(plan.newPrice)}</li>
                {plan.items.filter((x) => x.lines).map((x) => (
                  <li key={x.index}>السند {x.entryNumber ?? x.entryId} ({x.entryStatus === 'posted' ? 'معتمد' : x.entryStatus === 'draft' ? 'معلق' : x.entryStatus}): {num(x.amount)} {CURRENCY_LABEL[plan.newCurrency]} = {num(x.lines!.find((l) => l.currency === 'SAR' && l.credit)?.credit)} ر.س إيراد{x.newDate !== x.oldDate ? ` · التاريخ ${x.oldDate} ← ${x.newDate}` : ''}</li>
                ))}
                {plan.items.some((x) => x.missingEntry) && <li className="text-amber-700">بعض الدفعات تشير إلى سند غير موجود؛ لن يتغير.</li>}
                <li>أثر الإيراد المعتمد: <b className="ltr inline-block">{num(plan.postedBaseDelta)}</b> ر.س</li>
              </ul>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
