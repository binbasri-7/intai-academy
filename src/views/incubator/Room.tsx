import { useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { can } from '../../lib/roles';
import { bookRoom, cancelBooking, courseConflict, startRoom, type IncBooking } from '../../lib/incApi';
import { localParts, type Tariff } from '../../lib/incubator';
import { money, num } from '../../lib/format';
import type { Course, Customer } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Table, Td, errorText, toast } from '../../ui';
import { CustomerPicker } from './common';
import { useDayClose } from './Board';

/** حجوزات قاعة الاجتماعات: منفصلة عن المقاعد، بلا تداخل مع حجز آخر أو دورة تستخدم القاعة */
export default function Room({ tariff }: { tariff: Tariff }) {
  const { profile } = useAuth();
  const ops = can.incubator(profile?.role);
  const [date, setDate] = useState(localParts(Date.now()).date);
  const bookings = useCollection<IncBooking>('inc_bookings', [['date', date]]);
  const courses = useCollection<Course>('courses');
  const closeOverride = useDayClose(date);
  const [c, setC] = useState<Customer | null>(null);
  const [f, setF] = useState({ start: tariff.open, end: '', people: 0, notes: '' });
  const [busy, setBusy] = useState('');
  const me = { id: profile!.id, name: profile!.name };
  const conflict = f.end ? courseConflict(courses.data, date, f.start, f.end) : undefined;
  const run = async (k: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(k);
    try {
      await fn();
      toast(ok);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const dayCourses = courses.data.filter((x) => x.usesMeetingRoom && (x.sessionDates || []).includes(date));
  return (
    <div className="space-y-3">
      <Card className="p-3">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="من"><Input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="إلى"><Input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
          <Field label={`الحضور (حتى ${tariff.roomCapacity})`}><Input type="number" min={0} value={f.people || ''} onChange={(e) => setF({ ...f, people: Number(e.target.value) || 0 })} /></Field>
        </div>
        {ops && (
          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]">
            <CustomerPicker value={c} onChange={setC} />
            <Button
              busy={busy === 'book'}
              onClick={() => (c ? run('book', () => bookRoom(me, c, { date, ...f }, tariff, courses.data, closeOverride), 'تم الحجز') : toast('اختر العميل', true))}
            >
              حجز القاعة
            </Button>
          </div>
        )}
        {conflict && <p className="mt-2 text-sm font-bold text-red-700">يتعارض مع دورة {conflict.name}</p>}
        <p className="mt-2 text-xs text-muted">سعر القاعة كاملة {money(tariff.room, tariff.currency)} للساعة، والحد الأدنى ساعة ثم بالدقيقة؛ تُثبت التعرفة عند تأكيد الحجز.</p>
      </Card>
      {dayCourses.length > 0 && (
        <Card className="p-3 text-sm">
          دورات تستخدم القاعة في هذا اليوم: {dayCourses.map((x) => `${x.name} (${x.startTime || '؟'}-${x.endTime || '؟'})`).join('، ')}
        </Card>
      )}
      <Card>
        {!bookings.data.length ? (
          <Empty>لا حجوزات في هذا اليوم.</Empty>
        ) : (
          <Table head={['الوقت', 'العميل', 'الحضور', 'الحالة', '']}>
            {[...bookings.data].sort((a, b) => a.start.localeCompare(b.start)).map((b) => (
              <tr key={b.id}>
                <Td className="ltr whitespace-nowrap text-right">{b.start} - {b.end}</Td>
                <Td className="font-bold">{b.customerName}</Td>
                <Td>{num(b.people || 0)}</Td>
                <Td><Badge tone={b.status === 'booked' ? 'blue' : b.status === 'active' ? 'amber' : b.status === 'closed' ? 'green' : 'gray'}>{{ booked: 'محجوز', active: 'جارٍ', closed: 'منتهٍ', cancelled: 'ملغى' }[b.status]}</Badge></Td>
                <Td className="whitespace-nowrap">
                  {ops && b.status === 'booked' && (
                    <>
                      <Button size="sm" busy={busy === b.id} onClick={() => run(b.id, () => startRoom(me, b), 'بدأ استخدام القاعة (يظهر في اللوحة)')}>بدء</Button>
                      <Button size="sm" variant="ghost" onClick={() => { const r = window.prompt('سبب الإلغاء'); if (r) run(b.id, () => cancelBooking(b, r), 'أُلغي الحجز'); }}>إلغاء</Button>
                    </>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
