import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/roles';
import { approveEntry, rejectEntry, createEntry, deleteEntry, updateEntry } from '../../lib/finApi';
import { ACC, SOURCE_LABEL, TYPE_LABEL, amountInWords, imbalance, isExchange, isPendingCash, lineBase, simpleLines } from '../../lib/finance';
import { fromBase, rateText, toBase } from '../../lib/currency';
import { CURRENCY_LABEL, fmtDate, num, today } from '../../lib/format';
import { exportReceipt } from '../../lib/exporter';
import { useSettings } from '../../lib/hooks';
import { notify } from '../../lib/ops';
import type { EntryLine, EntryType, FinAccount, FinCurrency, FinEntry } from '../../lib/types';
import { Badge, Button, Field, Input, Modal, Textarea, cx, errorText, toast } from '../../ui';
import { AccountPicker, CurrencySelect } from './common';

type Mode = 'receipt' | 'payment' | 'journal' | 'compound';

const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: 'receipt', label: 'سند قبض', hint: 'مبلغ وارد إلى صندوق' },
  { key: 'payment', label: 'سند صرف', hint: 'مبلغ صادر من صندوق' },
  { key: 'journal', label: 'قيد بسيط', hint: 'طرف مدين وطرف دائن، ويمكن أن يكونا بعملتين (سعودي ويمني)' },
  { key: 'compound', label: 'قيد مزدوج', hint: 'عدة أطراف مدينة ودائنة بأي عملات' },
];

const emptyLine = (c: FinCurrency = 'SAR'): EntryLine => ({ account: '', accountName: '', currency: c, debit: 0, credit: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;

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
  const manager = can.deleteRecords(role);
  const linked = !!entry && ['course', 'sale', 'service'].includes(entry.source);
  const readOnly = !!entry && (entry.source === 'archive' || linked);
  const canEdit = !readOnly && (can.postEntries(role) || (isAgent && (!entry || (entry.status === 'draft' && entry.by === 'ذكاء اصطناعي'))));
  const cashIds = useMemo(() => new Set(accounts.cash.map((a) => a.id)), [accounts.cash]);

  // تحويل القيد الموجود إلى حقول النموذج
  const init = useMemo(() => {
    const e = entry;
    const debitLine = e?.lines.find((l) => l.debit > 0);
    const creditLine = e?.lines.find((l) => l.credit > 0);
    let mode: Mode = initialMode;
    if (e) {
      if ((e.type === 'receipt' || e.type === 'payment') && e.lines.length === 2 && e.cashAccount) mode = e.type;
      else if (e.lines.length === 2 && debitLine && creditLine) mode = 'journal';
      else mode = 'compound';
    }
    return {
      mode,
      date: e?.date || today(),
      person: e?.person || '',
      notes: e?.notes || '',
      ref: e?.ref || '',
      cash: e?.cashAccount || accounts.cash.find((a) => a.active)?.id || ACC.mainBox,
      counter: e && e.cashAccount ? e.lines.find((l) => l.account !== e.cashAccount)?.account || '' : '',
      amount: e?.cashAccount ? e.lines.find((l) => l.account === e.cashAccount)?.[e.type === 'payment' ? 'credit' : 'debit'] || e.amount : e?.amount || 0,
      currency: (e?.cashAccount ? e.lines.find((l) => l.account === e.cashAccount)?.currency : e?.currency) || 'SAR',
      dAcc: debitLine?.account || '',
      dCur: debitLine?.currency || 'SAR',
      dAmt: debitLine?.debit || 0,
      cAcc: creditLine?.account || '',
      cCur: creditLine?.currency || 'SAR',
      cAmt: creditLine?.credit || 0,
      cManual: !!e,
      lines: e ? e.lines.map((l) => ({ ...l })) : [emptyLine(), emptyLine()],
    };
  }, [entry]);

  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  const [approveCash, setApproveCash] = useState(entry && isPendingCash(entry.cashAccount) ? '' : entry?.cashAccount || '');
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));

  // القيد البسيط: الطرف الدائن يُحسب تلقائيا بسعر الصرف ما لم يُعدَّل يدويا
  const simpleBase = toBase(Number(f.dAmt) || 0, f.dCur, f.date);
  const cAmtAuto = f.cCur === f.dCur ? Number(f.dAmt) || 0 : fromBase(simpleBase, f.cCur, f.date);
  const cAmt = f.cCur === f.dCur ? Number(f.dAmt) || 0 : f.cManual ? Number(f.cAmt) || 0 : cAmtAuto;

  const lines: EntryLine[] = useMemo(() => {
    const n = accounts.names;
    if (f.mode === 'receipt') return simpleLines('in', f.cash, f.counter, Number(f.amount) || 0, f.currency, n, f.date);
    if (f.mode === 'payment') return simpleLines('out', f.cash, f.counter, Number(f.amount) || 0, f.currency, n, f.date);
    if (f.mode === 'journal')
      return [
        { account: f.dAcc, accountName: n[f.dAcc] || '', currency: f.dCur, debit: Number(f.dAmt) || 0, credit: 0, base: simpleBase },
        { account: f.cAcc, accountName: n[f.cAcc] || '', currency: f.cCur, debit: 0, credit: cAmt, base: simpleBase },
      ];
    return f.lines.map((l) => ({ ...l, accountName: n[l.account] || '', debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 }));
  }, [f, accounts.names, simpleBase, cAmt]);

  const diff = imbalance(lines, f.date);
  const exchange = isExchange(lines, cashIds);
  const needsManager = exchange && !manager;
  const problems: string[] = [];
  if (lines.some((l) => !l.account)) problems.push('اختر كل الحسابات');
  if (Math.abs(diff) >= 0.01) problems.push(`القيد غير متوازن بالمعادل السعودي: الفرق ${num(diff)} ر.س`);
  if (!lines.some((l) => l.debit > 0)) problems.push('اكتب المبلغ');
  if (f.mode === 'journal' && f.dAcc && f.dAcc === f.cAcc && f.dCur === f.cCur) problems.push('اختر حسابين مختلفين');

  const impliedRate =
    f.mode === 'journal' && f.dCur !== f.cCur && Number(f.dAmt) > 0 && cAmt > 0
      ? (() => {
          const a = Number(f.dAmt);
          return cAmt >= a ? `1 ${CURRENCY_LABEL[f.dCur]} = ${num(cAmt / a)} ${CURRENCY_LABEL[f.cCur]}` : `1 ${CURRENCY_LABEL[f.cCur]} = ${num(a / cAmt)} ${CURRENCY_LABEL[f.dCur]}`;
        })()
      : '';

  /** موازنة القيد المزدوج: يُضبط معادل السطر الأخير ليمتص الفرق الناتج عن أسعار الصرف */
  const balanceLast = () => {
    const ls = f.lines.map((l) => ({ ...l, base: lineBase(l, f.date) }));
    const last = ls[ls.length - 1];
    const d = imbalance(ls, f.date);
    last.base = r2(Math.abs((last.base || 0) + (last.credit ? d : -d)));
    set({ lines: ls });
  };

  const submit = async () => {
    if (problems.length) return toast(problems[0], true);
    // القيد الجديد مسودة دائما (حتى للمحاسب والإدارة) ويُعتمد صراحة لاحقا؛ تعديل المعتمد يبقيه معتمدا مع أثر التعديل
    const status: 'posted' | 'draft' = entry && entry.status === 'posted' && !needsManager ? 'posted' : 'draft';
    setBusy(true);
    try {
      const type: EntryType = exchange && (f.mode === 'journal' || f.mode === 'compound') ? 'exchange' : f.mode;
      const draft = {
        type,
        date: f.date,
        lines,
        cashAccount: f.mode === 'receipt' || f.mode === 'payment' ? f.cash : undefined,
        person: f.person.trim() || undefined,
        notes: (exchange && impliedRate && !f.notes.includes('سعر الصرف') ? `سعر الصرف: ${impliedRate}${f.notes.trim() ? ' - ' + f.notes.trim() : ''}` : f.notes.trim()) || undefined,
        ref: f.ref.trim() || undefined,
        source: entry?.source || ('manual' as const),
        status,
        by: profile!.name,
      };
      if (entry) await updateEntry(entry, draft, profile!);
      else await createEntry(draft, profile!);
      if (status === 'draft' && !entry) {
        await notify(
          { id: profile!.id, name: profile!.name },
          'finance',
          needsManager ? 'مصارفة بانتظار تأكيد الإدارة' : `قيد جديد بانتظار التثبيت من ${profile!.name}`,
          `${num(lines[0]?.debit || 0)} ${CURRENCY_LABEL[lines[0]?.currency || 'SAR']}${impliedRate ? ` · ${impliedRate}` : ''}`,
          { link: 'finance', roles: needsManager ? ['admin', 'deputy'] : ['admin', 'deputy', 'accountant'] }
        );
      }
      toast(needsManager ? 'أُرسلت المصارفة لتأكيد الإدارة' : status === 'draft' ? 'تم الحفظ بانتظار التثبيت' : 'تم حفظ التعديل');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!entry) return;
    if (entry.cashAccount && isPendingCash(entry.cashAccount) && !approveCash) return toast('اختر الصندوق الذي سقط فيه المبلغ', true);
    setBusy(true);
    try {
      await approveEntry(entry.id, profile!.name, approveCash && approveCash !== entry.cashAccount ? { cashAccount: approveCash } : undefined);
      toast('تم التثبيت');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    if (!entry) return;
    const reason = window.prompt('سبب الرفض (إلزامي، يظهر للإدارة ولمن سجل العملية):') || '';
    if (!reason.trim()) return toast('سبب الرفض إلزامي', true);
    setBusy(true);
    try {
      await rejectEntry(entry.id, profile!.name, reason);
      await notify({ id: profile!.id, name: profile!.name }, 'finance', 'رفض سند معلق', `${entry.person || ''} ${num(entry.amount)} ${CURRENCY_LABEL[entry.currency] || entry.currency}: ${reason}`, { link: 'finance', roles: ['admin', 'deputy'] });
      toast('تم الرفض');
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
  const boxes = accounts.cash.filter((a) => a.active || [f.cash].includes(a.id));
  const leaves = accounts.leaves.filter((a) => a.active);
  const canApprove = entry?.status === 'draft' && can.postEntries(role) && (entry.type !== 'exchange' || manager);

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          {entry && can.deleteRecords(role) && entry.source !== 'archive' && !linked && (
            <Button variant="danger" onClick={remove} className="ml-auto">حذف</Button>
          )}
          {entry && (entry.type === 'receipt' || entry.type === 'payment') && (
            <Button variant="outline" onClick={printReceipt}>{entry.type === 'payment' ? 'سند صرف PDF' : 'سند قبض PDF'}</Button>
          )}
          {canApprove && <Button variant="outline" onClick={reject} busy={busy}>رفض</Button>}
          {canApprove && (
            <Button variant="dark" onClick={approve} busy={busy}>{entry!.type === 'exchange' ? 'تأكيد المصارفة' : 'تثبيت'}</Button>
          )}
          {canEdit && (
            <>
              <Button onClick={submit} busy={busy}>
                {needsManager ? 'إرسال لتأكيد الإدارة' : entry && entry.status === 'posted' ? 'حفظ التعديل' : 'حفظ (بانتظار التثبيت)'}
              </Button>
            </>
          )}
        </>
      }
    >
      {entry && (
        <div className="mb-4 flex flex-wrap gap-2 text-sm">
          <Badge tone={entry.status === 'draft' ? 'amber' : entry.status === 'rejected' ? 'red' : 'green'}>{entry.status === 'draft' ? 'بانتظار التثبيت' : entry.status === 'rejected' ? `مرفوض: ${entry.rejectReason || ''}` : 'معتمد'}</Badge>
          <Badge>{SOURCE_LABEL[entry.source]}</Badge>
          <span className="text-muted">بواسطة {entry.by}{entry.approvedBy ? ` · ثبّته ${entry.approvedBy}` : ''}</span>
          {entry.archiveSAR !== undefined && <span className="text-muted">· القيمة في النظام السابق {num(entry.archiveSAR)} ر.س</span>}
        </div>
      )}
      {readOnly && (
        <p className="mb-4 rounded-lg bg-paper p-3 text-sm text-ink-2">
          {entry!.source === 'archive'
            ? 'قيد من أرشيف النظام السابق: للعرض فقط.'
            : 'هذا السند مرتبط بدفعة دورة أو بيع أو خدمة، ويُعدل أو يُحذف من مكانه الأصلي حتى لا يختلف عنه. يمكنك تثبيته هنا.'}
        </p>
      )}
      {canApprove && entry?.cashAccount && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <Field label={isPendingCash(entry.cashAccount) ? 'المبلغ معلق: اختر الصندوق الذي سقط فيه قبل التثبيت' : 'الصندوق (يمكن تغييره قبل التثبيت)'}>
            <AccountPicker value={approveCash} onChange={setApproveCash} accounts={boxes} placeholder="اختر الصندوق" />
          </Field>
        </div>
      )}

      {!entry && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {MODES.map((m) => (
            <button
              key={m.key}
              onClick={() => set({ mode: m.key })}
              title={m.hint}
              className={cx('h-10 rounded-lg border text-sm font-bold', f.mode === m.key ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-2')}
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
            <Field label={f.mode === 'receipt' ? 'إلى الصندوق' : 'من الصندوق'}>
              <AccountPicker value={f.cash} onChange={(v) => set({ cash: v })} accounts={boxes} />
            </Field>
            <Field label={f.mode === 'receipt' ? 'الحساب المقابل (مصدر المبلغ)' : 'الحساب المقابل (نوع المصروف)'}>
              <AccountPicker value={f.counter} onChange={(v) => set({ counter: v })} accounts={leaves} />
            </Field>
            <Field label="المبلغ">
              <Input type="number" min={0} value={f.amount} onChange={(e) => set({ amount: Number(e.target.value) })} />
            </Field>
            <Field label="العملة" hint={f.currency !== 'SAR' ? `يسقط بالسعودي: ≈ ${num(toBase(Number(f.amount) || 0, f.currency, f.date))} ر.س (${rateText(f.currency, f.date)})` : undefined}>
              <CurrencySelect value={f.currency} onChange={(c) => set({ currency: c })} />
            </Field>
          </div>
        )}

        {f.mode === 'journal' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-3 rounded-lg border border-line p-3">
              <div className="font-bold text-emerald-700">الطرف المدين</div>
              <AccountPicker value={f.dAcc} onChange={(v) => set({ dAcc: v })} accounts={leaves} />
              <div className="grid grid-cols-2 gap-2">
                <Input type="number" min={0} value={f.dAmt} onChange={(e) => set({ dAmt: Number(e.target.value) })} />
                <CurrencySelect value={f.dCur} onChange={(c) => set({ dCur: c, cManual: false })} />
              </div>
            </div>
            <div className="space-y-3 rounded-lg border border-line p-3">
              <div className="font-bold text-amber-700">الطرف الدائن</div>
              <AccountPicker value={f.cAcc} onChange={(v) => set({ cAcc: v })} accounts={leaves} />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min={0}
                  value={f.cCur === f.dCur ? cAmt : f.cManual ? f.cAmt : cAmtAuto}
                  disabled={f.cCur === f.dCur}
                  onChange={(e) => set({ cAmt: Number(e.target.value), cManual: true })}
                />
                <CurrencySelect value={f.cCur} onChange={(c) => set({ cCur: c, cManual: false })} />
              </div>
            </div>
            <p className="text-sm text-muted sm:col-span-2">
              المعادل بالسعودي: <b>{num(simpleBase)} ر.س</b>
              {f.dCur !== f.cCur && (
                <>
                  {' '}· يُحسب الطرف الدائن تلقائيا بسعر دليل العملات ({rateText(f.dCur !== 'SAR' ? f.dCur : f.cCur, f.date)})، ويمكن تعديله بالمبلغ الفعلي
                  {impliedRate && <b className="mr-1 text-brand-dark">· السعر الفعلي: {impliedRate}</b>}
                </>
              )}
            </p>
            {exchange && (
              <p className="rounded-lg bg-amber-50 p-2 text-sm font-bold text-amber-800 sm:col-span-2">
                هذا القيد مصارفة (صندوق بعملتين){needsManager ? '، ويُرسل لتأكيد الإدارة قبل اعتماده.' : '.'}
              </p>
            )}
          </div>
        )}

        {f.mode === 'compound' && (
          <div className="space-y-2">
            {f.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2">
                <div className="col-span-12 sm:col-span-5">
                  <AccountPicker value={l.account} onChange={(v) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, account: v } : x)) })} accounts={leaves} />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <CurrencySelect value={l.currency} onChange={(c) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, currency: c, base: undefined } : x)) })} />
                </div>
                <div className="col-span-3 sm:col-span-2">
                  <Input type="number" placeholder="مدين" value={l.debit || ''} onChange={(e) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, debit: Number(e.target.value), credit: 0, base: undefined } : x)) })} />
                </div>
                <div className="col-span-3 sm:col-span-2">
                  <Input type="number" placeholder="دائن" value={l.credit || ''} onChange={(e) => set({ lines: f.lines.map((x, j) => (j === i ? { ...x, credit: Number(e.target.value), debit: 0, base: undefined } : x)) })} />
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
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => set({ lines: [...f.lines, emptyLine(f.lines[0]?.currency)] })}>إضافة سطر</Button>
                {Math.abs(diff) >= 0.01 && Math.abs(diff) < 50 && (
                  <Button size="sm" variant="outline" onClick={balanceLast}>موازنة فرق الصرف على السطر الأخير ({num(diff)} ر.س)</Button>
                )}
              </div>
            )}
          </div>
        )}

        <Field label="البيان">
          <Textarea value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </fieldset>

      {/* معاينة القيد المحاسبي */}
      <div className="mt-4 rounded-lg border border-line">
        <div className="border-b border-line bg-paper/60 px-3 py-2 text-sm font-bold text-muted">القيد المحاسبي (العملة الأصلية والمعادل بالسعودي)</div>
        <table className="w-full text-right text-sm">
          <tbody className="divide-y divide-line">
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="px-3 py-1.5">{l.account ? `${l.account} - ${accounts.names[l.account] || l.accountName}` : <span className="text-muted">—</span>}</td>
                <td className="px-3 py-1.5 text-emerald-700">{l.debit ? `مدين ${num(l.debit)} ${CURRENCY_LABEL[l.currency]}` : ''}</td>
                <td className="px-3 py-1.5 text-amber-700">{l.credit ? `دائن ${num(l.credit)} ${CURRENCY_LABEL[l.currency]}` : ''}</td>
                <td className="px-3 py-1.5 text-muted">≈ {num(lineBase(l, f.date))} ر.س</td>
              </tr>
            ))}
          </tbody>
        </table>
        {problems.length > 0 && canEdit && <div className="border-t border-line px-3 py-2 text-sm font-bold text-amber-700">{problems.join(' · ')}</div>}
        {entry && <div className="border-t border-line px-3 py-2 text-xs text-muted">التاريخ {fmtDate(entry.date)}</div>}
      </div>
      {isAgent && (
        <p className="mt-3 text-sm text-muted">يُحفظ كل ما تدخله كمسودة باسم "ذكاء اصطناعي" ولا يدخل في الأرصدة حتى يثبته المحاسب أو الإدارة.</p>
      )}
    </Modal>
  );
}
