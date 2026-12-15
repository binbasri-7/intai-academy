import { useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { useSettings } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { recognizeSubscriptions, type IncSession, type IncSub } from '../../lib/incApi';
import { earnedSubscription, fmtMinutes, hhmmToMin, localParts, type Tariff } from '../../lib/incubator';
import { exportExcel, exportPdf, type Report } from '../../lib/exporter';
import { num, today } from '../../lib/format';
import { Button, Card, Field, Input, Stat, Table, Td, errorText, toast } from '../../ui';

const startOfWeek = (d: string) => {
  const dt = new Date(d + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
  return dt.toISOString().slice(0, 10);
};

/** تقارير الحاضنة: يومي/أسبوعي/أي فترة */
export default function Reports({ tariff }: { tariff: Tariff }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const [from, setFrom] = useState(localParts(Date.now()).date);
  const [to, setTo] = useState(localParts(Date.now()).date);
  const sessions = useCollection<IncSession>('inc_sessions', [['date', '>=', from], ['date', '<=', to]]);
  const moves = useCollection<{ id: string; type: string; amount?: number; minutes?: number; currency?: string; at: string }>('inc_moves', [['at', '>=', from], ['at', '<=', to + 'T23:59:59']]);
  const subs = useCollection<IncSub>('inc_subs');
  const closed = sessions.data.filter((s) => s.status === 'closed');
  const sum = (f: (s: IncSession) => number) => closed.reduce((a, s) => a + f(s), 0);
  const r = useMemo(() => {
    const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
    const capacity = days * tariff.tables * tariff.seatsPerTable * (hhmmToMin(tariff.close) - hhmmToMin(tariff.open));
    const seatMin = closed.filter((s) => s.kind === 'seat').reduce((a, s) => a + (s.charge?.actualMinutes || 0), 0);
    return {
      count: closed.length,
      seat: closed.filter((s) => s.kind === 'seat').length,
      room: closed.filter((s) => s.kind === 'room').length,
      occupancy: capacity ? (seatMin / capacity) * 100 : 0,
      seatMin,
      gross: sum((s) => s.settlement?.gross || 0),
      due: sum((s) => s.settlement?.moneyDue || 0),
      revenue: sum((s) => s.settlement?.revenue || 0),
      collected: sum((s) => s.settlement?.paidNow || 0) + sum((s) => (s.debtPayments || []).reduce((a, p) => a + p.amount, 0)),
      deferred: sum((s) => (s.debt || 0) - (s.debtPaid || 0)),
      fromWallet: sum((s) => s.settlement?.fromWallet || 0),
      giftMin: sum((s) => (s.settlement?.giftUsed || []).reduce((a, g) => a + g.minutes, 0)),
      subMin: sum((s) => (s.settlement?.subSeat || 0) + (s.settlement?.subRoom || 0)),
      discount: sum((s) => s.settlement?.discount || 0),
      advance: moves.data.filter((m) => m.type === 'topup').reduce((a, m) => a + (m.amount || 0), 0),
      packages: moves.data.filter((m) => m.type === 'package').reduce((a, m) => a + (m.amount || 0), 0),
      subsSold: subs.data.filter((s) => s.createdAt.slice(0, 10) >= from && s.createdAt.slice(0, 10) <= to),
    };
  }, [closed, moves.data, subs.data, from, to, tariff]);
  const cur = tariff.currency;
  const report = (): Report => ({
    title: `تقرير حاضنة الأعمال ${from}${to !== from ? ` - ${to}` : ''}`,
    info: [
      ['عدد الجلسات', `${r.count} (مقاعد ${r.seat} · قاعة ${r.room})`],
      ['نسبة الإشغال', `${num(Math.round(r.occupancy * 10) / 10)}%`],
      ['الإجمالي قبل التغطيات', num(r.gross)],
      ['المستحق مالا', num(r.due)],
      ['الإيراد المعترف به', num(r.revenue)],
      ['المحصل (نقدا الآن + سداد لاحق)', num(r.collected)],
      ['المؤجل المتبقي', num(r.deferred)],
      ['من الأرصدة المقدمة', num(r.fromWallet)],
      ['شحن أرصدة مقدمة', num(r.advance)],
      ['بيع باقات دقائق', num(r.packages)],
      ['اشتراكات مباعة', `${r.subsSold.length} (${num(r.subsSold.reduce((a, s) => a + s.price, 0))})`],
      ['دقائق مجانية مستخدمة', fmtMinutes(r.giftMin)],
      ['دقائق اشتراكات مستخدمة', fmtMinutes(r.subMin)],
      ['الخصومات', num(r.discount)],
      ['العملة', cur],
    ],
    headers: ['الإشعار', 'التاريخ', 'العميل', 'النوع', 'الفعلي', 'المحتسب', 'الإجمالي', 'المستحق', 'المقبوض', 'المتبقي'],
    rows: closed.map((s) => [s.voucherNo || '', s.date, s.customerName, s.kind === 'room' ? 'قاعة' : s.device || s.charge?.deviceMinutes ? 'مقعد+جهاز' : 'مقعد', s.charge?.actualMinutes || 0, s.charge?.billed || 0, s.settlement?.gross || 0, s.settlement?.moneyDue || 0, s.settlement?.paidNow || 0, (s.debt || 0) - (s.debtPaid || 0)]),
    orientation: 'landscape',
    filename: `تقرير_الحاضنة_${from}_${to}`,
  });
  const recognize = async () => {
    const active = subs.data.filter((s) => s.start <= to);
    try {
      const n = await recognizeSubscriptions({ id: profile!.id, name: profile!.name }, active, to, (s) => earnedSubscription(s.price, s.start, s.end, to));
      toast(n ? `أُنشئت ${n} قيود اعتراف معلقة` : 'لا يوجد ما يُعترف به');
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  return (
    <div className="space-y-3">
      <Card className="flex flex-wrap items-end gap-3 p-3">
        <Field label="من"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="إلى"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button variant="outline" onClick={() => { const t = today(); setFrom(t); setTo(t); }}>اليوم</Button>
        <Button variant="outline" onClick={() => { const t = today(); setFrom(startOfWeek(t)); setTo(t); }}>هذا الأسبوع</Button>
        <Button variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
        <Button variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
        {can.postEntries(profile?.role) && <Button variant="outline" onClick={recognize}>قيد اعتراف إيراد الاشتراكات</Button>}
      </Card>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="الجلسات" value={num(r.count)} sub={`مقاعد ${r.seat} · قاعة ${r.room}`} />
        <Stat label="الإشغال" value={`${num(Math.round(r.occupancy))}%`} sub={fmtMinutes(r.seatMin)} />
        <Stat label="الإيراد المعترف به" value={num(r.revenue)} sub={`المستحق ${num(r.due)}`} />
        <Stat label="المحصل" value={num(r.collected)} sub={`المؤجل ${num(r.deferred)} · مقدم ${num(r.advance)}`} />
      </div>
      <Card>
        <Table head={report().headers}>
          {report().rows.map((x, i) => (
            <tr key={i}>{x.map((v, j) => <Td key={j}>{typeof v === 'number' ? num(v) : v}</Td>)}</tr>
          ))}
        </Table>
      </Card>
      <p className="text-xs text-muted">الإيراد يختلف عن التحصيل: الاستخدام من رصيد مقدم أو ذمة إيراد دون تحصيل جديد، وشحن الرصيد تحصيل دون إيراد.</p>
    </div>
  );
}
