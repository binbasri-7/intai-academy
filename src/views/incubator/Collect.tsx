import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { useSettings } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { payLaterDebt, type IncSession } from '../../lib/incApi';
import { money } from '../../lib/format';
import { Badge, Button, Card, Empty, Input, Select, Table, Td, errorText, toast } from '../../ui';
import { printVoucher } from './common';

/** المتبقي على عملاء الحاضنة: يظهر مرة واحدة بنفس مرجع الجلسة، والسداد اللاحق بسند مرتبط */
export default function Collect() {
  const { profile } = useAuth();
  const settings = useSettings();
  const ops = can.incubator(profile?.role);
  const closed = useCollection<IncSession>('inc_sessions', [['status', '==', 'closed'], ['debt', '>', 0]]);
  const [amt, setAmt] = useState<Record<string, number>>({});
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [busy, setBusy] = useState('');
  const list = useMemo(() => closed.data.filter((s) => (s.debt || 0) - (s.debtPaid || 0) > 0.001).sort((a, b) => a.date.localeCompare(b.date)), [closed.data]);
  const pay = async (s: IncSession) => {
    const a = amt[s.id] || (s.debt || 0) - (s.debtPaid || 0);
    setBusy(s.id);
    try {
      await payLaterDebt({ id: profile!.id, name: profile!.name }, s.id, a, method, settings);
      toast('سُجل السداد (سند قبض معلق مرتبط بنفس الإشعار)');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
        <div className="font-extrabold">المتبقي على عملاء الحاضنة ({list.length})</div>
        {ops && (
          <Select className="w-auto" value={method} onChange={(e) => setMethod(e.target.value)}>
            {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
          </Select>
        )}
      </div>
      {!list.length ? (
        <Empty>لا يوجد متبقٍ.</Empty>
      ) : (
        <Table head={['الإشعار', 'العميل', 'التاريخ', 'المتبقي', 'سداد', '']}>
          {list.map((s) => {
            const rem = (s.debt || 0) - (s.debtPaid || 0);
            return (
              <tr key={s.id}>
                <Td>{s.voucherNo}</Td>
                <Td className="font-bold">{s.customerName}</Td>
                <Td>{s.date}</Td>
                <Td><b className="text-amber-700">{money(rem, s.tariff.currency)}</b>{(s.debtPaid || 0) > 0 && <div className="text-xs text-muted">سُدد {money(s.debtPaid!, s.tariff.currency)}</div>}</Td>
                <Td>{ops && <Input type="number" className="w-28" min={0} max={rem} placeholder={String(rem)} value={amt[s.id] || ''} onChange={(e) => setAmt({ ...amt, [s.id]: Number(e.target.value) || 0 })} />}</Td>
                <Td className="whitespace-nowrap">
                  {ops && <Button size="sm" busy={busy === s.id} onClick={() => pay(s)}>تسجيل السداد</Button>}
                  <Button size="sm" variant="ghost" onClick={() => printVoucher(s, s.closedBy || '', settings) || toast('اسمح بالنوافذ المنبثقة', true)}>الإشعار</Button>
                  {(s.debtPayments || []).length > 0 && <Badge>{s.debtPayments!.length} سداد</Badge>}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
    </Card>
  );
}
