import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/roles';
import { approveEntry, rejectEntry, reopenEntry } from '../../lib/finApi';
import { SOURCE_LABEL, TYPE_LABEL, isPendingCash, lineBase } from '../../lib/finance';
import { CURRENCY_LABEL, fmtDate, num } from '../../lib/format';
import { useCollection } from '../../lib/store';
import { notify } from '../../lib/ops';
import type { FinEntry } from '../../lib/types';
import type { useFinAccounts } from '../../lib/finHooks';
import { Badge, Button, Card, Empty, Field, Input, Modal, Table, Td, errorText, toast } from '../../ui';
import { AccountPicker } from './common';
import EntryForm from './EntryForm';

type Accs = ReturnType<typeof useFinAccounts>;

/**
 * بانتظار التثبيت: كل عملية مالية جديدة (دفعات، مبيعات، خدمات، ديون، حاضنة، بوفيه، استيراد، قيود يدوية)
 * تبقى هنا حتى يعتمدها المحاسب أو الإدارة أو نائب المدير صراحة. لا تدخل في الأرصدة المعتمدة قبل ذلك.
 * التثبيت الجماعي بعد معاينة، للسليم فقط. الرفض بسبب إلزامي ولا يحذف الأصل.
 */
export default function Confirm({ accounts, drafts }: { accounts: Accs; drafts: FinEntry[] }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const manager = can.deleteRecords(role);
  const approver = can.postEntries(role);
  const [tab, setTab] = useState<'pending' | 'rejected'>('pending');
  const rejected = useCollection<FinEntry>('fin_entries', [['status', '==', 'rejected']], tab === 'rejected');
  const [boxes, setBoxes] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<FinEntry | null>(null);
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState<FinEntry[] | null>(null);
  const [rejecting, setRejecting] = useState<FinEntry | null>(null);
  const [reason, setReason] = useState('');
  const list = useMemo(() => [...drafts].sort((a, b) => a.date.localeCompare(b.date)), [drafts]);
  const boxList = accounts.cash.filter((a) => a.active);

  const blocked = (e: FinEntry) =>
    e.type === 'exchange' && !manager
      ? 'يحتاج تأكيد الإدارة'
      : e.cashAccount && isPendingCash(e.cashAccount) && !boxes[e.id]
        ? 'اختر الصندوق'
        : e.dupFlag
          ? 'مكرر محتمل: راجعه منفردا'
          : '';

  const approve = async (e: FinEntry) => {
    const why = blocked(e);
    if (why && !(e.dupFlag && why.startsWith('مكرر') && window.confirm(`${e.dupFlag}\nتثبيته رغم ذلك؟`))) return toast(why, true);
    setBusy(e.id);
    try {
      await approveEntry(e.id, profile!.name, boxes[e.id] ? { cashAccount: boxes[e.id] } : undefined);
      toast('تم التثبيت');
    } catch (err) {
      toast(errorText(err), true);
    } finally {
      setBusy('');
    }
  };

  const openPreview = () => {
    const items = list.filter((e) => sel.has(e.id));
    const ok = items.filter((e) => !blocked(e));
    if (!ok.length) return toast('لا يوجد في المحدد ما هو سليم للتثبيت الجماعي (صندوق غير محدد أو مكرر محتمل أو مصارفة)', true);
    setPreview(ok);
  };

  const approvePreview = async () => {
    if (!preview) return;
    setBusy('all');
    let n = 0;
    for (const e of preview) {
      try {
        await approveEntry(e.id, profile!.name, boxes[e.id] ? { cashAccount: boxes[e.id] } : undefined);
        n++;
      } catch (err) {
        toast(errorText(err), true);
      }
    }
    setSel(new Set());
    setBusy('');
    setPreview(null);
    toast(`ثُبّت ${n} من ${preview.length}`);
  };

  const doReject = async () => {
    if (!rejecting) return;
    if (!reason.trim()) return toast('سبب الرفض إلزامي', true);
    setBusy('reject');
    try {
      await rejectEntry(rejecting.id, profile!.name, reason);
      await notify(
        { id: profile!.id, name: profile!.name },
        'finance',
        'رفض سند معلق',
        `${rejecting.person || ''} ${num(rejecting.amount)} ${CURRENCY_LABEL[rejecting.currency] || rejecting.currency} (سجله ${rejecting.by}): ${reason}`,
        { link: 'finance', roles: ['admin', 'deputy'] }
      );
      toast('تم الرفض وأُبلغت الإدارة');
      setRejecting(null);
      setReason('');
    } catch (err) {
      toast(errorText(err), true);
    } finally {
      setBusy('');
    }
  };

  const totals = (items: FinEntry[]) => {
    const t: Record<string, number> = {};
    items.forEach((e) => {
      const box = boxes[e.id] || e.cashAccount || TYPE_LABEL[e.type];
      const k = `${accounts.names[box] || box} · ${CURRENCY_LABEL[e.currency] || e.currency}`;
      t[k] = (t[k] || 0) + e.amount;
    });
    return Object.entries(t);
  };

  return (
    <>
      <div className="mb-3 flex gap-2">
        <Button size="sm" variant={tab === 'pending' ? 'dark' : 'outline'} onClick={() => setTab('pending')}>بانتظار التثبيت ({list.length})</Button>
        <Button size="sm" variant={tab === 'rejected' ? 'dark' : 'outline'} onClick={() => setTab('rejected')}>المرفوضة</Button>
      </div>
      {tab === 'rejected' ? (
        <Card>
          {!rejected.data?.length ? (
            <Empty>لا توجد سندات مرفوضة.</Empty>
          ) : (
            <Table head={['التاريخ', 'البيان', 'المبلغ', 'السبب', '']}>
              {rejected.data.map((e) => (
                <tr key={e.id}>
                  <Td className="whitespace-nowrap">{fmtDate(e.date)}</Td>
                  <Td>
                    <div className="font-bold">{e.person || TYPE_LABEL[e.type]}</div>
                    <div className="text-xs text-muted">{e.notes} · سجله {e.by}</div>
                  </Td>
                  <Td className="whitespace-nowrap"><span className="ltr">{num(e.amount)}</span> {CURRENCY_LABEL[e.currency] || e.currency}</Td>
                  <Td className="text-sm">
                    <Badge tone="red">{e.rejectReason}</Badge>
                    <div className="text-xs text-muted">{e.rejectedBy} · {fmtDate(e.rejectedAt || '')}</div>
                  </Td>
                  <Td className="whitespace-nowrap text-left">
                    {approver && (
                      <Button size="sm" variant="outline" onClick={() => reopenEntry(e.id, profile!.name).then(() => toast('أُعيد إلى المعلق')).catch((x) => toast(errorText(x), true))}>
                        إعادة للمعلق
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setOpen(e)}>فتح</Button>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
            <div>
              <div className="font-extrabold">بانتظار التثبيت ({list.length})</div>
              <div className="text-sm text-muted">
                كل عملية مالية جديدة تبقى هنا حتى تُعتمد صراحة، ولا تدخل في الأرصدة المعتمدة قبل ذلك. تحديد الصندوق آلي حسب طريقة الدفع، ويمكن تغييره قبل التثبيت.
              </div>
            </div>
            {approver && sel.size > 0 && <Button onClick={openPreview}>معاينة وتثبيت المحدد ({sel.size})</Button>}
          </div>
          {list.length === 0 ? (
            <Empty>لا يوجد ما ينتظر التثبيت.</Empty>
          ) : (
            <Table head={['', 'التاريخ', 'البيان', 'المبلغ', 'الصندوق', 'المصدر', '']}>
              {list.map((e) => {
                const pendingBox = e.cashAccount && isPendingCash(e.cashAccount);
                return (
                  <tr key={e.id}>
                    <Td>
                      {approver && (
                        <input
                          type="checkbox"
                          aria-label="تحديد"
                          checked={sel.has(e.id)}
                          onChange={(ev) => {
                            const n = new Set(sel);
                            ev.target.checked ? n.add(e.id) : n.delete(e.id);
                            setSel(n);
                          }}
                        />
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">{fmtDate(e.date)}</Td>
                    <Td className="max-w-xs">
                      <div className="font-bold">{e.person || TYPE_LABEL[e.type]}</div>
                      <div className="truncate text-xs text-muted">{e.notes}</div>
                      {e.method && <div className="text-xs text-muted">الطريقة الأصلية: {e.method}</div>}
                      {e.dupFlag && <Badge tone="amber">{e.dupFlag}</Badge>}
                    </Td>
                    <Td className="whitespace-nowrap">
                      <span className="ltr">{num(e.amount)}</span> {CURRENCY_LABEL[e.currency] || e.currency}
                      {e.currency !== 'SAR' && (
                        <div className="text-xs text-muted">≈ {num(e.baseAmount ?? e.lines.filter((l) => l.debit).reduce((t, l) => t + lineBase(l, e.date), 0))} ر.س</div>
                      )}
                    </Td>
                    <Td className="min-w-[12rem]">
                      {e.cashAccount ? (
                        <AccountPicker
                          value={boxes[e.id] || (pendingBox ? '' : e.cashAccount)}
                          onChange={(v) => setBoxes({ ...boxes, [e.id]: v })}
                          accounts={boxList}
                          placeholder={pendingBox ? 'معلق: اختر الصندوق' : ''}
                          className={pendingBox && !boxes[e.id] ? 'border-amber-400' : ''}
                        />
                      ) : (
                        <span className="text-sm text-muted">{TYPE_LABEL[e.type]}</span>
                      )}
                    </Td>
                    <Td className="text-sm">
                      <Badge>{SOURCE_LABEL[e.source] || e.source}</Badge>
                      <div className="text-xs text-muted">{e.by}</div>
                      {e.type === 'exchange' && <Badge tone="amber">مصارفة</Badge>}
                    </Td>
                    <Td className="whitespace-nowrap text-left">
                      {approver && (e.type !== 'exchange' || manager) && (
                        <>
                          <Button size="sm" onClick={() => approve(e)} busy={busy === e.id}>تثبيت</Button>
                          <Button size="sm" variant="outline" onClick={() => { setRejecting(e); setReason(''); }}>رفض</Button>
                        </>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setOpen(e)}>فتح</Button>
                    </Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      )}
      {preview && (
        <Modal
          title={`معاينة التثبيت الجماعي (${preview.length})`}
          onClose={() => setPreview(null)}
          footer={
            <>
              <Button variant="outline" onClick={() => setPreview(null)}>إلغاء</Button>
              <Button onClick={approvePreview} busy={busy === 'all'}>تثبيت {preview.length} عملية</Button>
            </>
          }
        >
          <p className="mb-3 text-sm text-muted">
            تُثبت العمليات السليمة فقط. استُبعد {sel.size - preview.length} من المحدد (صندوق غير محدد، مكرر محتمل، أو مصارفة تحتاج الإدارة).
          </p>
          <div className="space-y-1 text-sm">
            {totals(preview).map(([k, v]) => (
              <div key={k} className="flex justify-between rounded bg-paper px-3 py-1.5">
                <span>{k}</span>
                <b className="ltr">{num(v)}</b>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {rejecting && (
        <Modal
          title="رفض سند معلق"
          onClose={() => setRejecting(null)}
          footer={
            <>
              <Button variant="outline" onClick={() => setRejecting(null)}>إلغاء</Button>
              <Button variant="danger" onClick={doReject} busy={busy === 'reject'}>رفض</Button>
            </>
          }
        >
          <p className="mb-3 text-sm">
            {rejecting.person} · {num(rejecting.amount)} {CURRENCY_LABEL[rejecting.currency] || rejecting.currency} · سجله {rejecting.by}
          </p>
          <Field label="سبب الرفض (إلزامي)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: المبلغ غير موجود في كشف المصرف" />
          </Field>
          <p className="mt-2 text-xs text-muted">لا يُحذف الأصل: يُوسم مرفوضا ويظهر للإدارة ولمن سجله للمعالجة.</p>
        </Modal>
      )}
      {open && <EntryForm entry={open} accounts={accounts} onClose={() => setOpen(null)} />}
    </>
  );
}
