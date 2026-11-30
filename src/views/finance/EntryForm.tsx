import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/roles';
import { approveEntry, createEntry, deleteEntry, updateEntry } from '../../lib/finApi';
import { exchangeLines, imbalance, simpleLines, SOURCE_LABEL, TYPE_LABEL, amountInWords } from '../../lib/finance';
import { CURRENCY_LABEL, fmtDate, num, today } from '../../lib/format';
import { exportReceipt } from '../../lib/exporter';
import { useSettings } from '../../lib/hooks';
import { notify } from '../../lib/ops';
import type { EntryLine, EntryType, FinAccount, FinCurrency, FinEntry } from '../../lib/types';
import { Badge, Button, Field, Input, Modal, Textarea, cx, errorText, toast } from '../../ui';
import { AccountPicker, CurrencySelect } from './common';

type Mode = Exclude<EntryType, 'opening'>;

const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: 'receipt', label: 'سند قبض', hint: 'مبلغ وارد إلى صندوق أو مصرف' },
  { key: 'payment', label: 'سند صرف', hint: 'مبلغ صادر من صندوق أو مصرف' },
  { key: 'transfer', label: 'تحويل', hint: 'نقل مبلغ بين صندوقين/مصرفين بنفس العملة' },
  { key: 'exchange', label: 'مصارفة', hint: 'بيع عملة مقابل عملة أخرى' },
  { key: 'journal', label: 'قيد يومية', hint: 'قيد حر بعدة أسطر' },
];

const emptyLine = (c: FinCurrency = 'SAR'): EntryLine => ({ account: '', accountName: '', currency: c, debit: 0, credit: 0 });

export default function EntryForm({
  entry,
  initialMode = 'receipt',
  accounts,
  onClose,
}: {
  entry?: FinEntry | null;
  initialMode?: Mode;
  accounts: { leaves: FinAccount[]; cash: FinAccount[]; names: Record<string, string> };
  onClose: () => void;
}) {
  const { profile } = useAuth();
  const settings = useSettings();
  const role = profile?.role;
  const isAgent = role === 'ai_agent';
  const readOnly = !!entry && (entry.source === 'archive' || entry.source === 'course' || entry.source === 'sale');
  const canEdit = !readOnly && (can.postEntries(role) || (isAgent && (!entry || (entry.status === 'draft' && entry.by === 'ذكاء اصطناعي'))));

  // تحويل قيد موجود إلى حقول النموذج
  const init = useMemo(() => {
    const e = entry;
    const base = {
      mode: (e ? (e.type === 'opening' ? 'journal' : e.type) : initialMode) as Mode,
      date: e?.date || today(),
      person: e?.person || '',
      notes: e?.notes || '',
      ref: e?.ref || '',
      cash: e?.cashAccount || accounts.cash.find((a) => a.active)?.id || '',
      counter: '',
      amount: e?.amount || 0,
      currency: (e?.currency || 'SAR') as FinCurrency,
      toCash: '',
      toCurrency: 'YER' as FinCurrency,
      toAmount: 0,
      lines: e ? e.lines.map((l) => ({ ...l })) : [emptyLine(), emptyLine()],
    };
    if (e && (e.type === 'receipt' || e.type === 'payment') && e.lines.length === 2) {
      base.counter = e.lines.find((l) => l.account !== e.cashAccount)?.account || '';
    } else if (e && (e.type === 'receipt' || e.type === 'payment')) {
      base.mode = 'journal';
    }
    if (e && e.type === 'transfer' && e.lines.length === 2) {
      const from = e.lines.find((l) => l.credit > 0)!;
      const to = e.lines.find((l) => l.debit > 0)!;
      Object.assign(base, { cash: from.account, toCash: to.account, amount: from.credit, currency: from.currency });
    } else if (e?.type === 'transfer') base.mode = 'journal';
    if (e && e.type === 'exchange' && e.lines.length === 4) {
      const from = e.lines.find((l) => l.credit > 0 && l.account !== '12510003')!;
      const to = e.lines.find((l) => l.debit > 0 && l.account !== '12510003')!;
      if (from && to)
        Object.assign(base, { cash: from.account, amount: from.credit, currency: from.currency, toCash: to.account, toAmount: to.debit, toCurrency: to.currency });
      else base.mode = 'journal';
    } else if (e?.type === 'exchange') base.mode = 'journal';
    return base;
  }, [entry]);

  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));

  const lines: EntryLine[] = useMemo(() => {
    const n = accounts.names;
    if (f.mode === 'receipt') return simpleLines('in', f.cash, f.counter, Number(f.amount) || 0, f.currency, n);
    if (f.mode === 'payment') return simpleLines('out', f.cash, f.counter, Number(f.amount) || 0, f.currency, n);
    if (f.mode === 'transfer') return simpleLines('in', f.toCash, f.cash, Number(f.amount) || 0, f.currency, n);
    if (f.mode === 'exchange')
      return exchangeLines(f.cash, f.currency, Number(f.amount) || 0, f.toCash, f.toCurrency, Number(f.toAmount) || 0, n);
    return f.lines.map((l) => ({ ...l, accountName: n[l.account] || '', debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 }));
  }, [f, accounts.names]);

  const diff = imbalance(lines);
  const problems: string[] = [];
  if (lines.some((l) => !l.account)) problems.push('اختر كل الحسابات');
  if (Object.keys(diff).length) problems.push('القيد غير متوازن: ' + Object.entries(diff).map(([c, v]) => `${num(v)} ${CURRENCY_LABEL[c as FinCurrency]}`).join('، '));
  if (!lines.some((l) => l.debit > 0)) problems.push('اكتب المبلغ');
  if (f.mode === 'transfer' && f.cash === f.toCash) problems.push('اختر صندوقين مختلفين');
  if (f.mode === 'exchange' && f.currency === f.toCurrency) problems.push('اختر عملتين مختلفتين');

  const manager = can.deleteRecords(role);
  // المصارفة لا تُعتمد إلا بتأكيد الإدارة (الإدارة ونائب المدير)
  const needsManager = f.mode === 'exchange' && !manager;
  const rateText = (() => {
    const a = Number(f.amount) || 0;
    const b = Number(f.toAmount) || 0;
    if (!a || !b) return '';
    return b >= a
      ? `سعر الصرف: 1 ${CURRENCY_LABEL[f.currency]} = ${num(b / a)} ${CURRENCY_LABEL[f.toCurrency]}`
      : `سعر الصرف: 1 ${CURRENCY_LABEL[f.toCurrency]} = ${num(a / b)} ${CURRENCY_LABEL[f.currency]}`;
  })();

  const submit = async (status: 'posted' | 'draft') => {
    if (problems.length) return toast(problems[0], true);
    if (needsManager) status = 'draft';
    setBusy(true);
    try {
      const draft = {
        type: f.mode as EntryType,
        date: f.date,
        lines,
        cashAccount: f.mode === 'receipt' || f.mode === 'payment' ? f.cash : undefined,
        person: f.person.trim() || undefined,
        notes:
          (f.mode === 'exchange' && rateText && !f.notes.includes('سعر الصرف') ? `${rateText}${f.notes.trim() ? ' - ' + f.notes.trim() : ''}` : f.notes.trim()) ||
          undefined,
        ref: f.ref.trim() || undefined,
        source: entry?.source || ('manual' as const),
        status,
        by: profile!.name,
      };
      if (entry) await updateEntry(entry, draft, profile!);
      else await createEntry(draft, profile!);
      if (needsManager || (status === 'draft' && isAgent)) {
        await notify(
          { id: profile!.id, name: profile!.name },
          'finance',
          needsManager ? 'طلب مصارفة بانتظار تأكيد الإدارة' : 'مسودة جديدة من الوكيل الذكي',
          `${num(Number(f.amount) || 0)} ${CURRENCY_LABEL[f.currency]}${needsManager ? ` ← ${num(Number(f.toAmount) || 0)} ${CURRENCY_LABEL[f.toCurrency]} · ${rateText}` : ''}`,
          { link: 'finance', roles: needsManager ? ['admin', 'deputy'] : ['admin', 'deputy', 'accountant'] }
        );
      }
      toast(needsManager ? 'أُرسلت المصارفة لتأكيد الإدارة' : isAgent || status === 'draft' ? 'تم الحفظ كمسودة بانتظار الاعتماد' : 'تم الحفظ');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!entry) return;
    setBusy(true);
    try {
      await approveEntry(entry.id, profile!.name);
      toast('تم الاعتماد');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!entry || !window.confirm('حذف هذا القيد نهائيا؟')) return;
    try {
      await deleteEntry(entry.id);
      toast('تم الحذف');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  const printReceipt = () =>
    entry &&
    exportReceipt(
      {
        no: entry.number,
        date: entry.date,
        from: entry.person || '—',
        amount: entry.amount,
        currency: entry.currency,
        amountWords: amountInWords(entry.amount, entry.currency),
        purpose: entry.notes || accounts.names[entry.lines.find((l) => l.account !== entry.cashAccount)?.account || ''] || '',
        method: accounts.names[entry.cashAccount || ''] || '',
        by: entry.by,
        title: entry.type === 'payment' ? 'سند صرف' : 'سند قبض',
        code: entry.id,
      },
      settings
    ).catch((e) => toast(errorText(e), true));

  const title = entry ? `${TYPE_LABEL[entry.type]}${entry.number ? ` رقم ${entry.number}` : ''}` : 'إضافة سند / قيد';
  const cashList = accounts.cash.filter((a) => a.active || [f.cash, f.toCash].includes(a.id));

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          {entry && can.deleteRecords(role) && entry.source !== 'archive' && (
            <Button variant="danger" onClick={remove} className="ml-auto">حذف</Button>
          )}
          {entry && (entry.type === 'receipt' || entry.type === 'payment') && (
            <Button variant="outline" onClick={printReceipt}>{entry.type === 'payment' ? 'سند صرف PDF' : 'سند قبض PDF'}</Button>
          )}
          {entry?.status === 'draft' && can.postEntries(role) && (entry.type !== 'exchange' || manager) && (
            <Button variant="dark" onClick={approve} busy={busy}>{entry.type === 'exchange' ? 'تأكيد المصارفة' : 'اعتماد'}</Button>
          )}
          {canEdit && (
            <>
              {!isAgent && <Button variant="outline" onClick={() => submit('draft')} busy={busy}>حفظ كمسودة</Button>}
              <Button onClick={() => submit(isAgent ? 'draft' : 'posted')} busy={busy}>
                {isAgent ? 'حفظ كمسودة' : needsManager ? 'إرسال لتأكيد الإدارة' : 'حفظ واعتماد'}
              </Button>
            </>
          )}
        </>
      }
    >
      {entry && (
        <div className="mb-4 flex flex-wrap gap-2 text-sm">
          <Badge tone={entry.status === 'draft' ? 'amber' : 'green'}>{entry.status === 'draft' ? 'مسودة' : 'معتمد'}</Badge>
          <Badge>{SOURCE_LABEL[entry.source]}</Badge>
          <span className="text-muted">بواسطة {entry.by}{entry.approvedBy ? ` · اعتمده ${entry.approvedBy}` : ''}</span>
          {entry.archiveSAR !== undefined && <span className="text-muted">· القيمة في النظام السابق {num(entry.archiveSAR)} ر.س</span>}
        </div>
      )}
      {readOnly && (
        <p className="mb-4 rounded-lg bg-paper p-3 text-sm text-ink-2">
          {entry!.source === 'archive'
            ? 'قيد من أرشيف النظام السابق: للعرض فقط.'
            : 'هذا السند مرتبط بدفعة دورة أو بيع منتج، ويُعدل أو يُحذف من مكان الدفعة نفسها حتى لا يختلف عنها.'}
        </p>
      )}

      {!entry && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {MODES.map((m) => (
            <button
              key={m.key}
              onClick={() => set({ mode: m.key })}
              title={m.hint}
              className={cx(
                'h-10 rounded-lg border text-sm font-bold',
                f.mode === m.key ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-2'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}

      <fieldset disabled={!canEdit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="التاريخ">
            <Input type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} />
          </Field>
          <Field label={f.mode === 'payment' ? 'المستفيد' : f.mode === 'receipt' ? 'المستلم منه' : 'الشخص'}>
            <Input value={f.person} onChange={(e) => set({ person: e.target.value })} />
          </Field>
          <Field label="المرجع (رقم الحوالة/الفاتورة)">
            <Input value={f.ref} onChange={(e) => set({ ref: e.target.value })} />
          </Field>
        </div>

        {(f.mode === 'receipt' || f.mode === 'payment') && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={f.mode === 'receipt' ? 'إلى الصندوق / المصرف' : 'من الصندوق / المصرف'}>
              <AccountPicker value={f.cash} onChange={(v) => set({ cash: v })} accounts={cashList} />
            </Field>
            <Field label={f.mode === 'receipt' ? 'الحساب المقابل (مصدر المبلغ)' : 'الحساب المقابل (نوع المصروف)'}>
              <AccountPicker value={f.counter} onChange={(v) => set({ counter: v })} accounts={accounts.leaves.filter((a) => a.active)} />
            </Field>
            <Field label="المبلغ">
              <Input type="number" min={0} value={f.amount} onChange={(e) => set({ amount: Number(e.target.value) })} />
            </Field>
            <Field label="العملة">
              <CurrencySelect value={f.currency} onChange={(c) => set({ currency: c })} />
            </Field>
          </div>
        )}

        {f.mode === 'transfer' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="من">
              <AccountPicker value={f.cash} onChange={(v) => set({ cash: v })} accounts={cashList} />
            </Field>
            <Field label="إلى">
              <AccountPicker value={f.toCash} onChange={(v) => set({ toCash: v })} accounts={cashList} />
            </Field>
            <Field label="المبلغ">
              <Input type="number" min={0} value={f.amount} onChange={(e) => set({ amount: Number(e.target.value) })} />
            </Field>
            <Field label="العملة">
              <CurrencySelect value={f.currency} onChange={(c) => set({ currency: c })} />
            </Field>
          </div>
        )}

        {f.mode === 'exchange' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-3 rounded-lg border border-line p-3">
              <div className="font-bold">المبلغ المباع (الصادر)</div>
              <AccountPicker value={f.cash} onChange={(v) => set({ cash: v })} accounts={cashList} />
              <div className="grid grid-cols-2 gap-2">
                <Input type="number" min={0} value={f.amount} onChange={(e) => set({ amount: Number(e.target.value) })} />
                <CurrencySelect value={f.currency} onChange={(c) => set({ currency: c })} />
              </div>
            </div>
            <div className="space-y-3 rounded-lg border border-line p-3">
              <div className="font-bold">المبلغ المستلم (الوارد)</div>
              <AccountPicker value={f.toCash} onChange={(v) => set({ toCash: v })} accounts={cashList} />
              <div className="grid grid-cols-2 gap-2">
                <Input type="number" min={0} value={f.toAmount} onChange={(e) => set({ toAmount: Number(e.target.value) })} />
                <CurrencySelect value={f.toCurrency} onChange={(c) => set({ toCurrency: c })} />
              </div>
            </div>
            {rateText && <p className="font-bold text-brand-dark sm:col-span-2">{rateText}</p>}
            <p className="text-sm text-muted sm:col-span-2">
              يُوازن القيد تلقائيا عبر حساب وسيط الصرافة.{' '}
              {needsManager && <b className="text-amber-700">المصارفة تُرسل للإدارة للتأكيد قبل اعتمادها.</b>}
            </p>
          </div>
        )}

        {f.mode === 'journal' && (
          <div className="space-y-2">
            {f.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2">
                <div className="col-span-12 sm:col-span-5">
                  <AccountPicker
                    value={l.account}
                    onChange={(v) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, account: v } : x)) })}
                    accounts={accounts.leaves}
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <CurrencySelect value={l.currency} onChange={(c) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, currency: c } : x)) })} />
                </div>
                <div className="col-span-3 sm:col-span-2">
                  <Input type="number" placeholder="مدين" value={l.debit || ''} onChange={(e) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, debit: Number(e.target.value), credit: 0 } : x)) })} />
                </div>
                <div className="col-span-3 sm:col-span-2">
                  <Input type="number" placeholder="دائن" value={l.credit || ''} onChange={(e) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, credit: Number(e.target.value), debit: 0 } : x)) })} />
                </div>
                <button
                  type="button"
                  className="col-span-2 text-sm font-bold text-red-600 sm:col-span-1"
                  onClick={() => set({ lines: f.lines.filter((_, j) => j !== i) })}
                  disabled={f.lines.length <= 2}
                >
                  حذف
                </button>
              </div>
            ))}
            {canEdit && (
              <Button size="sm" variant="ghost" onClick={() => set({ lines: [...f.lines, emptyLine(f.lines[0]?.currency)] })}>إضافة سطر</Button>
            )}
          </div>
        )}

        <Field label="البيان">
          <Textarea value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </fieldset>

      {/* معاينة القيد المحاسبي */}
      <div className="mt-4 rounded-lg border border-line">
        <div className="border-b border-line bg-paper/60 px-3 py-2 text-sm font-bold text-muted">القيد المحاسبي</div>
        <table className="w-full text-right text-sm">
          <tbody className="divide-y divide-line">
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="px-3 py-1.5">{l.account ? `${l.account} - ${accounts.names[l.account] || l.accountName}` : <span className="text-muted">—</span>}</td>
                <td className="px-3 py-1.5 text-emerald-700">{l.debit ? `مدين ${num(l.debit)}` : ''}</td>
                <td className="px-3 py-1.5 text-amber-700">{l.credit ? `دائن ${num(l.credit)}` : ''}</td>
                <td className="px-3 py-1.5 text-muted">{CURRENCY_LABEL[l.currency]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {problems.length > 0 && canEdit && <div className="border-t border-line px-3 py-2 text-sm font-bold text-amber-700">{problems.join(' · ')}</div>}
        {entry && <div className="border-t border-line px-3 py-2 text-xs text-muted">التاريخ {fmtDate(entry.date)}</div>}
      </div>
      {isAgent && (
        <p className="mt-3 text-sm text-muted">يُحفظ كل ما تدخله كمسودة باسم "ذكاء اصطناعي" ولا يدخل في الأرصدة حتى يعتمده المحاسب أو الإدارة.</p>
      )}
    </Modal>
  );
}
