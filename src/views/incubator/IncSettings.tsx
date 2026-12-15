import { useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { confirmSeatPrice, saveTariff, savePlan, setDayClose } from '../../lib/incApi';
import { DEFAULT_TARIFF, localParts, type Plan, type Tariff } from '../../lib/incubator';
import { money, num } from '../../lib/format';
import { Badge, Button, Card, Field, Input, Select, Table, Td, errorText, toast } from '../../ui';

type IncPlan = Plan & { kind?: 'subscription' | 'package' };

/** إعدادات الحاضنة (الإدارة): التعرفات بتاريخ سريان، تأكيد سعر المقعد، الخطط، تمديد اليوم */
export default function IncSettings({ tariffs, current }: { tariffs: Tariff[]; current: Tariff | null }) {
  const { profile } = useAuth();
  const me = { id: profile!.id, name: profile!.name };
  const base = current || ({ ...DEFAULT_TARIFF, id: '', effectiveFrom: '' } as Tariff);
  const [t, setT] = useState<Omit<Tariff, 'id'>>({ ...base, effectiveFrom: new Date().toISOString().slice(0, 16) });
  const plans = useCollection<IncPlan>('inc_plans');
  const [p, setP] = useState<Partial<IncPlan>>({ kind: 'subscription', period: 'month', currency: base.currency, coversSeat: true, coversDevice: false, coversRoom: false, minutes: null, active: true, overage: 'tariff' });
  const [day, setDay] = useState({ date: localParts(Date.now()).date, close: '', reason: '' });
  const [busy, setBusy] = useState('');
  const run = async (k: string, f: () => Promise<unknown>, ok: string) => {
    setBusy(k);
    try {
      await f();
      toast(ok);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const n = (k: keyof Tariff) => ({ value: String((t as any)[k] ?? ''), onChange: (e: { target: { value: string } }) => setT({ ...t, [k]: Number(e.target.value) || 0 }) });
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="mb-2 font-extrabold">التعرفة الحالية</div>
        {current ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge>من {current.effectiveFrom.slice(0, 16).replace('T', ' ')}</Badge>
            <span>مقعد {num(current.seat)} · جهاز {num(current.device)} · قاعة {num(current.room)} {current.currency}/ساعة</span>
            {current.seatConfirmed ? <Badge tone="green">سعر المقعد مؤكد</Badge> : (
              <Button size="sm" busy={busy === 'conf'} onClick={() => run('conf', () => confirmSeatPrice(me, current.id), 'تم تأكيد سعر المقعد')}>تأكيد سعر المقعد {num(current.seat)}</Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-amber-700">لا توجد تعرفة بعد. احفظ التعرفة أدناه ثم أكد سعر المقعد.</p>
        )}
      </Card>
      <Card className="p-4">
        <div className="mb-3 font-extrabold">تعرفة جديدة بتاريخ سريان</div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="يسري من"><Input type="datetime-local" value={t.effectiveFrom.slice(0, 16)} onChange={(e) => setT({ ...t, effectiveFrom: e.target.value })} /></Field>
          <Field label="العملة"><Input value={t.currency} onChange={(e) => setT({ ...t, currency: e.target.value.toUpperCase() })} /></Field>
          <Field label="المقعد للساعة"><Input type="number" {...n('seat')} /></Field>
          <Field label="بجهاز الأكاديمية (شامل المقعد)"><Input type="number" {...n('device')} /></Field>
          <Field label="القاعة كاملة للساعة"><Input type="number" {...n('room')} /></Field>
          <Field label="الحد الأدنى (دقيقة)"><Input type="number" {...n('minMinutes')} /></Field>
          <Field label="بداية الدوام"><Input type="time" value={t.open} onChange={(e) => setT({ ...t, open: e.target.value })} /></Field>
          <Field label="نهاية الدوام"><Input type="time" value={t.close} onChange={(e) => setT({ ...t, close: e.target.value })} /></Field>
          <Field label="عدد الطاولات"><Input type="number" {...n('tables')} /></Field>
          <Field label="مقاعد كل طاولة"><Input type="number" {...n('seatsPerTable')} /></Field>
          <Field label="سعة القاعة"><Input type="number" {...n('roomCapacity')} /></Field>
          <Field label="الأجهزة (مفصولة بفاصلة)"><Input value={t.devices.join('، ')} onChange={(e) => setT({ ...t, devices: e.target.value.split(/[,،]/).map((x) => x.trim()).filter(Boolean) })} /></Field>
          <Field label="أيام العمل (0=الأحد..6=السبت)"><Input value={t.workdays.join(',')} onChange={(e) => setT({ ...t, workdays: e.target.value.split(',').map(Number).filter((x) => x >= 0 && x <= 6) })} /></Field>
          <Field label="عتبة المكافأة (دقيقة مدفوعة)"><Input type="number" {...n('rewardThreshold')} /></Field>
          <Field label="دقائق المكافأة"><Input type="number" {...n('rewardMinutes')} /></Field>
          <Field label="صلاحية المكافأة (يوم، 0 بلا انتهاء)"><Input type="number" {...n('rewardValidDays')} /></Field>
        </div>
        <p className="mt-2 text-xs text-muted">الجلسات الجارية تحتفظ بتعرفة بدايتها. أي تغيير في سعر المقعد يحتاج تأكيدا منفصلا قبل التشغيل.</p>
        <Button className="mt-3" busy={busy === 'tariff'} onClick={() => run('tariff', () => saveTariff(me, { ...t, effectiveFrom: new Date(t.effectiveFrom).toISOString(), seatConfirmed: false }), 'حُفظت التعرفة (بانتظار تأكيد سعر المقعد)')}>حفظ التعرفة</Button>
        {tariffs.length > 0 && (
          <Table head={['يسري من', 'مقعد', 'جهاز', 'قاعة', 'الدوام', 'تأكيد المقعد', 'بواسطة']}>
            {[...tariffs].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom)).map((x) => (
              <tr key={x.id}>
                <Td>{x.effectiveFrom.slice(0, 16).replace('T', ' ')}</Td>
                <Td>{num(x.seat)}</Td>
                <Td>{num(x.device)}</Td>
                <Td>{num(x.room)}</Td>
                <Td>{x.open}-{x.close}</Td>
                <Td>{x.seatConfirmed ? <Badge tone="green">مؤكد</Badge> : <Badge tone="amber">غير مؤكد</Badge>}</Td>
                <Td className="text-xs">{x.createdBy}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <div className="mb-3 font-extrabold">الخطط والباقات</div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="النوع">
            <Select value={p.kind} onChange={(e) => setP({ ...p, kind: e.target.value as IncPlan['kind'] })}>
              <option value="subscription">اشتراك</option>
              <option value="package">باقة دقائق مدفوعة</option>
            </Select>
          </Field>
          <Field label="الاسم"><Input value={p.name || ''} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field>
          <Field label="السعر"><Input type="number" value={p.price || ''} onChange={(e) => setP({ ...p, price: Number(e.target.value) || 0 })} /></Field>
          <Field label="العملة"><Input value={p.currency || ''} onChange={(e) => setP({ ...p, currency: e.target.value.toUpperCase() })} /></Field>
          {p.kind === 'subscription' && (
            <>
              <Field label="المدة">
                <Select value={p.period} onChange={(e) => setP({ ...p, period: e.target.value as 'month' | 'days' })}>
                  <option value="month">شهر من تاريخ البداية</option>
                  <option value="days">عدد أيام</option>
                </Select>
              </Field>
              {p.period === 'days' && <Field label="الأيام"><Input type="number" value={p.days || ''} onChange={(e) => setP({ ...p, days: Number(e.target.value) || 0 })} /></Field>}
            </>
          )}
          <Field label={p.kind === 'package' ? 'الدقائق' : 'الدقائق المشمولة (فارغ = غير محدود ضمن الدوام)'}>
            <Input type="number" value={p.minutes ?? ''} onChange={(e) => setP({ ...p, minutes: e.target.value === '' ? null : Number(e.target.value) })} />
          </Field>
          {p.kind === 'subscription' && (
            <div className="flex flex-wrap items-end gap-3 text-sm sm:col-span-2">
              <label><input type="checkbox" checked={!!p.coversSeat} onChange={(e) => setP({ ...p, coversSeat: e.target.checked })} /> المقعد</label>
              <label><input type="checkbox" checked={!!p.coversDevice} onChange={(e) => setP({ ...p, coversDevice: e.target.checked })} /> فرق الجهاز</label>
              <label><input type="checkbox" checked={!!p.coversRoom} onChange={(e) => setP({ ...p, coversRoom: e.target.checked })} /> القاعة</label>
            </div>
          )}
        </div>
        <p className="mt-2 text-xs text-muted">الشهر: من تاريخ البداية حتى اليوم السابق له في الشهر التالي؛ إذا بدأ يوم 31 (أو يوم لا يوجد في الشهر التالي) ينتهي آخر يوم من الشهر التالي. التجاوز يُحاسب بالتعرفة العادية. لا تجديد آلي.</p>
        <Button className="mt-3" busy={busy === 'plan'} onClick={() => run('plan', () => savePlan(me, p as IncPlan & { kind: 'subscription' | 'package' }), 'حُفظت الخطة')}>حفظ الخطة</Button>
        {plans.data.length > 0 && (
          <Table head={['النوع', 'الاسم', 'السعر', 'المدة', 'الدقائق', 'الحالة', '']}>
            {plans.data.map((x) => (
              <tr key={x.id}>
                <Td>{x.kind === 'package' ? 'باقة' : 'اشتراك'}</Td>
                <Td className="font-bold">{x.name}</Td>
                <Td>{money(x.price, x.currency)}</Td>
                <Td>{x.kind === 'package' ? '—' : x.period === 'month' ? 'شهر' : `${x.days} يوم`}</Td>
                <Td>{x.minutes ?? 'غير محدود'}</Td>
                <Td>{x.active ? <Badge tone="green">نشطة</Badge> : <Badge>موقوفة</Badge>}</Td>
                <Td><Button size="sm" variant="ghost" onClick={() => run(x.id, () => savePlan(me, { ...x, kind: x.kind || 'subscription', active: !x.active }), 'تم')}>{x.active ? 'إيقاف' : 'تفعيل'}</Button></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <div className="mb-3 font-extrabold">تمديد دوام يوم (استثناء)</div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="التاريخ"><Input type="date" value={day.date} onChange={(e) => setDay({ ...day, date: e.target.value })} /></Field>
          <Field label="نهاية الدوام لهذا اليوم"><Input type="time" value={day.close} onChange={(e) => setDay({ ...day, close: e.target.value })} /></Field>
          <Field label="السبب" className="sm:col-span-2"><Input value={day.reason} onChange={(e) => setDay({ ...day, reason: e.target.value })} /></Field>
        </div>
        <Button className="mt-3" busy={busy === 'day'} onClick={() => run('day', () => setDayClose(me, day.date, day.close, day.reason), 'تم التمديد')}>حفظ التمديد</Button>
      </Card>
    </div>
  );
}
