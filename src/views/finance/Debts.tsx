import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { useSettings } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { createDebt, debtRemaining, deleteDebt, disburseDebt, payDebt } from '../../lib/ops';
import { ensureBaseAccounts } from '../../lib/finApi';
import { ACC } from '../../lib/finance';
import { CURRENCY_LABEL, CURRENCY_NAME, fmtDate, money, num, today } from '../../lib/format';
import { exportExcel, exportPdf, type Report } from '../../lib/exporter';
import type { Debt, FinCurrency } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Table, Td, Textarea, errorText, toast } from '../../ui';
import { AccountPicker } from './common';
import Collections, { RemindButton } from '../Collections';
import type { useFinAccounts } from '../../lib/finHooks';

type Accs = ReturnType<typeof useFinAccounts>;

export default function Debts({ accounts }: { accounts: Accs }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const settings = useSettings();
  const debts = useCollection<Debt>('debts');
  const [form, setForm] = useState<'in' | 'out' | null>(null);
  const [pay, setPay] = useState<Debt | null>(null);
  const [disb, setDisb] = useState<Debt | null>(null);

  const requested = debts.data.filter((d) => d.status === 'requested');
  const outs = useMemo(() => debts.data.filter((d) => d.direction === 'out' && d.status !== 'closed'), [debts.data]);
  const closed = debts.data.filter((d) => d.status === 'closed').sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
  const outTotals: Partial<Record<FinCurrency, number>> = {};
  outs.forEach((d) => (outTotals[d.currency] = (outTotals[d.currency] || 0) + debtRemaining(d)));

  const report = (): Report => ({
    title: 'الديون التي علينا',
    headers: ['م', 'الجهة/الشخص', 'الجوال', 'المقابل', 'المبلغ', 'المسدد', 'المتبقي', 'العملة', 'الاستحقاق'],
    rows: outs.map((d, i) => [i + 1, d.party, d.phone || '', d.reason, d.amount, d.amount - debtRemaining(d), debtRemaining(d), CURRENCY_LABEL[d.currency], fmtDate(d.dueDate)]),
    filename: 'الديون_علينا',
  });

  const row = (d: Debt) => {
    const rem = debtRemaining(d);
    return (
      <tr key={d.id}>
        <Td>
          <div className="font-bold">{d.party}</div>
          <div className="ltr text-right text-xs text-muted">{d.phone}</div>
        </Td>
        <Td className="max-w-xs text-sm">
          {d.reason}
          <div className="text-xs text-muted">
            {fmtDate(d.date)}
            {d.dueDate && ` · يستحق ${fmtDate(d.dueDate)}`} · {accounts.names[d.account] || d.account}
          </div>
        </Td>
        <Td className="whitespace-nowrap">{money(d.amount, d.currency)}</Td>
        <Td className="whitespace-nowrap">
          {d.status === 'closed' ? <Badge tone="green">مسدد</Badge> : <b className="text-amber-700">{num(rem)}</b>}
        </Td>
        <Td className="whitespace-nowrap text-left">
          {d.status === 'requested' && can.postEntries(role) && <Button size="sm" onClick={() => setDisb(d)}>صرف المبلغ</Button>}
          {d.status === 'open' && can.postEntries(role) && (
            <Button size="sm" variant="ghost" onClick={() => setPay(d)}>{d.direction === 'in' ? 'تحصيل' : 'سداد'}</Button>
          )}
          {d.status === 'open' && d.direction === 'in' && (
            <RemindButton name={d.party} phone={d.phone} amount={rem} currency={d.currency} reason={d.reason} />
          )}
          {can.deleteRecords(role) && !d.payments.length && !d.disbursedEntryId && (
            <Button
              size="sm"
              variant="ghost"
              className="!text-red-600"
              onClick={() => window.confirm('حذف الدين؟') && deleteDebt(d.id).catch((e) => toast(errorText(e), true))}
            >
              حذف
            </Button>
          )}
        </Td>
      </tr>
    );
  };

  return (
    <div className="space-y-4">
      {can.addDebts(role) && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setForm('in')}>دين لنا / طلب مبلغ</Button>
          <Button variant="outline" onClick={() => setForm('out')}>دين علينا</Button>
        </div>
      )}

      {requested.length > 0 && (
        <Card className="border-amber-300">
          <div className="border-b border-line bg-amber-50 p-4 font-extrabold text-amber-800">طلبات صرف بانتظار المحاسب ({requested.length})</div>
          <Table head={['الشخص', 'المقابل', 'المبلغ', 'الحالة', '']}>{requested.map(row)}</Table>
        </Card>
      )}

      <Collections title="لنا: المطلوب تحصيله" />

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
          <div>
            <div className="font-extrabold">علينا ({outs.length})</div>
            <div className="text-sm text-muted">
              {(Object.entries(outTotals) as [FinCurrency, number][]).map(([c, v]) => money(v, c)).join(' + ') || 'لا يوجد'}
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
            <Button size="sm" variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
          </div>
        </div>
        {outs.length === 0 ? <Empty>لا توجد ديون علينا.</Empty> : <Table head={['الجهة/الشخص', 'المقابل', 'المبلغ', 'المتبقي', '']}>{outs.map(row)}</Table>}
      </Card>

      <Card>
        <div className="border-b border-line p-4 font-extrabold">ديون لنا مسجلة يدويا (سلف وطلبات)</div>
        {debts.data.filter((d) => d.direction === 'in' && d.status === 'open').length === 0 ? (
          <Empty>لا توجد.</Empty>
        ) : (
          <Table head={['الشخص', 'المقابل', 'المبلغ', 'المتبقي', '']}>{debts.data.filter((d) => d.direction === 'in' && d.status === 'open').map(row)}</Table>
        )}
      </Card>

      {closed.length > 0 && (
        <Card>
          <div className="border-b border-line p-4 font-extrabold text-muted">ديون مسددة (آخر 20)</div>
          <Table head={['الشخص', 'المقابل', 'المبلغ', 'الحالة', '']}>{closed.map(row)}</Table>
        </Card>
      )}

      {form && <DebtForm direction={form} accounts={accounts} onClose={() => setForm(null)} />}
      {pay && <PayForm debt={pay} accounts={accounts} onClose={() => setPay(null)} />}
      {disb && <DisburseForm debt={disb} accounts={accounts} onClose={() => setDisb(null)} />}
    </div>
  );
}

function DebtForm({ direction, accounts, onClose }: { direction: 'in' | 'out'; accounts: Accs; onClose: () => void }) {
  const { profile } = useAuth();
  const isManager = ['admin', 'deputy'].includes(profile!.role);
  const [f, setF] = useState({
    party: '',
    phone: '',
    amount: 0,
    currency: 'YER' as FinCurrency,
    reason: '',
    account: (direction === 'in' ? ACC.debtsIn : ACC.debtsOut) as string,
    date: today(),
    dueDate: '',
    notes: '',
  });
  const [mode, setMode] = useState<'now' | 'request' | 'none'>(direction === 'in' ? (isManager ? 'request' : 'now') : 'none');
  const [cash, setCash] = useState<string>(ACC.mainBox);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.party.trim() || !(f.amount > 0) || !f.reason.trim()) return toast('اكتب الاسم والمبلغ والمقابل', true);
    setBusy(true);
    try {
      await ensureBaseAccounts(new Set(accounts.list.map((a) => a.id)));
      await createDebt(
        { id: profile!.id, name: profile!.name },
        { direction, ...f, party: f.party.trim(), reason: f.reason.trim(), amount: Number(f.amount) },
        { now: mode === 'now', request: mode === 'request', cashAccount: cash }
      );
      toast(mode === 'request' ? 'أُرسل طلب الصرف للمحاسب' : 'تم التسجيل');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={direction === 'in' ? 'دين لنا / طلب مبلغ' : 'دين علينا'}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={direction === 'in' ? 'الشخص / الجهة المدينة' : 'الجهة / الشخص الدائن'}>
          <Input value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} autoFocus />
        </Field>
        <Field label="رقم الجوال (للتذكير بالواتساب)">
          <Input className="ltr" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        <Field label="المبلغ">
          <Input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: Number(e.target.value) })} />
        </Field>
        <Field label="العملة">
          <Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value as FinCurrency })}>
            {(['YER', 'SAR', 'USD'] as FinCurrency[]).map((c) => <option key={c} value={c}>{CURRENCY_NAME[c]}</option>)}
          </Select>
        </Field>
        <Field label="المقابل (السبب)" className="sm:col-span-2">
          <Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={direction === 'in' ? 'مثال: سلفة، رسوم دورة لجهة...' : 'مثال: نسبة مدرب، فاتورة مورد...'} />
        </Field>
        <Field label="التاريخ">
          <Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
        <Field label="تاريخ الاستحقاق (اختياري)">
          <Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
        </Field>
        <Field label="الحساب في دليل الحسابات" hint={direction === 'in' ? 'الافتراضي: ديون لنا (سلف وذمم مدينة)' : 'الافتراضي: ديون علينا، أو اختر حساب المصروف'} className="sm:col-span-2">
          <AccountPicker value={f.account} onChange={(v) => setF({ ...f, account: v })} accounts={accounts.leaves.filter((a) => a.active)} />
        </Field>
        {direction === 'in' && (
          <Field label="هل خرج المبلغ من الأكاديمية؟" className="sm:col-span-2">
            <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="request">لم يُصرف بعد: أرسل طلب صرف للمحاسب</option>
              <option value="now">صُرف الآن من صندوق/مصرف</option>
              <option value="none">لا يوجد صرف (مبلغ مستحق لنا مقابل خدمة أو غيرها)</option>
            </Select>
          </Field>
        )}
        {mode === 'now' && (
          <Field label="صُرف من" className="sm:col-span-2">
            <AccountPicker value={cash} onChange={setCash} accounts={accounts.cash.filter((a) => a.active)} />
          </Field>
        )}
        <Field label="ملاحظات" className="sm:col-span-2">
          <Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

function PayForm({ debt, accounts, onClose }: { debt: Debt; accounts: Accs; onClose: () => void }) {
  const { profile } = useAuth();
  const [amount, setAmount] = useState(debtRemaining(debt));
  const [cash, setCash] = useState<string>(ACC.mainBox);
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(amount > 0) || amount > debtRemaining(debt) + 0.001) return toast('المبلغ غير صحيح', true);
    setBusy(true);
    try {
      await payDebt({ id: profile!.id, name: profile!.name }, debt, { amount: Number(amount), cashAccount: cash, date, note });
      toast('تم التسجيل');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={debt.direction === 'in' ? `تحصيل من ${debt.party}` : `سداد إلى ${debt.party}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>تسجيل</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`المبلغ (${CURRENCY_LABEL[debt.currency]}) - المتبقي ${num(debtRemaining(debt))}`}>
          <Input type="number" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
        </Field>
        <Field label="التاريخ">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label={debt.direction === 'in' ? 'إلى الصندوق/المصرف' : 'من الصندوق/المصرف'} className="sm:col-span-2">
          <AccountPicker value={cash} onChange={setCash} accounts={accounts.cash.filter((a) => a.active)} />
        </Field>
        <Field label="ملاحظة" className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function DisburseForm({ debt, accounts, onClose }: { debt: Debt; accounts: Accs; onClose: () => void }) {
  const { profile } = useAuth();
  const [cash, setCash] = useState<string>(ACC.mainBox);
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await disburseDebt({ id: profile!.id, name: profile!.name }, debt, cash, date);
      toast('تم الصرف وتسجيل سند الصرف');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`صرف ${money(debt.amount, debt.currency)} لـ ${debt.party}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>تأكيد الصرف</Button>
        </>
      }
    >
      <p className="mb-3 text-sm">{debt.reason}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="من الصندوق/المصرف">
          <AccountPicker value={cash} onChange={setCash} accounts={accounts.cash.filter((a) => a.active)} />
        </Field>
        <Field label="التاريخ">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
