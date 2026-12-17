import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection, useDocument } from '../../lib/store';
import { useSettings } from '../../lib/hooks';
import { can } from '../../lib/roles';
import {
  cancelExit,
  confirmExit,
  coverageFor,
  moveSeat,
  previewSettlement,
  requestExit,
  seatIds,
  seatLabel,
  hallName,
  sessionCharge,
  setSessionDevice,
  startSeatSession,
  tsMs,
  type IncBooking,
  type IncSession,
} from '../../lib/incApi';
import { canStartAt, hoursText, periodAt, fmtMinutes, localParts, spacesOf, spaceSeatIds, type Tariff } from '../../lib/incubator';
import { money, num } from '../../lib/format';
import type { Customer } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, cx, errorText, toast } from '../../ui';
import { CustomerPicker, printVoucher, voucherPdf } from './common';

const opId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export function useDayClose(date: string) {
  return useDocument<{ closeOverride?: string; reason?: string }>(`inc_days/${date}`).data?.closeOverride;
}

/** لوحة اليوم: الطاولات والمقاعد والأجهزة والقاعة */
export default function Board({ tariff }: { tariff: Tariff }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const ops = can.incubator(role);
  const open = useCollection<IncSession>('inc_sessions', [['status', 'in', ['open', 'closing']]]);
  const today = localParts(Date.now()).date;
  const bookings = useCollection<IncBooking>('inc_bookings', [['date', today]]);
  const closeOverride = useDayClose(today);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);
  const [start, setStart] = useState<string | null>(null);
  const [sel, setSel] = useState<IncSession | null>(null);
  const bySeat = useMemo(() => new Map(open.data.filter((s) => s.kind === 'seat').map((s) => [s.seat!, s])), [open.data]);
  const devicesUsed = new Map(open.data.filter((s) => s.device).map((s) => [s.device!, s]));
  const hallsNow = open.data.filter((s) => s.kind === 'room');
  const spaces = spacesOf(tariff).filter((x) => x.active);
  const hallOf = (id: string) => hallsNow.find((h) => (h.spaceId || 'B') === id);
  const startCheck = canStartAt(Date.now(), tariff, closeOverride);

  return (
    <>
      {!tariff.seatConfirmed && (
        <Card className="mb-3 border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-800">
          سعر المقعد ({num(tariff.seat)}) لم تؤكده الإدارة بعد. لا يمكن بدء جلسات حتى التأكيد من الإعدادات.
        </Card>
      )}
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <Badge tone="blue">الدوام {hoursText(tariff, closeOverride)}{closeOverride ? ' (ممدد)' : ''}</Badge>
        <Badge>{open.data.filter((s) => s.kind === 'seat').length} من {seatIds(tariff).length} مقعد مشغول</Badge>
        {tariff.devices.map((d) => (
          <Badge key={d} tone={devicesUsed.has(d) ? 'amber' : 'green'}>{d}: {devicesUsed.has(d) ? 'مستخدم' : 'متاح'}</Badge>
        ))}
        {spaces.filter((x) => x.rentable).map((sp) => {
          const h = hallOf(sp.id);
          return <Badge key={sp.id} tone={h ? 'amber' : 'green'}>{sp.name}: {h ? `مستأجرة (${h.customerName})` : `${bookings.data.filter((b) => b.status === 'booked' && (b.spaceId || 'B') === sp.id).length} حجز اليوم`}</Badge>;
        })}
        {!startCheck.ok && <Badge tone="red">{startCheck.why}</Badge>}
      </div>
      {spaces.filter((sp) => sp.tables * sp.seatsPerTable > 0).map((sp) => (
      <div key={sp.id} className="mb-5">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="font-extrabold">{sp.name}</h3>
        <span className="text-xs text-muted">{spaceSeatIds(sp).filter((x) => bySeat.has(x)).length} / {spaceSeatIds(sp).length} مشغول</span>
        {hallOf(sp.id) && <Badge tone="amber">مستأجرة كاملة الآن</Badge>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: sp.tables }, (_, ti) => (
          <Card key={ti} className="p-3">
            <div className="mb-2 font-extrabold">طاولة {ti + 1}</div>
            <div className="grid grid-cols-2 gap-2">
              {spaceSeatIds(sp)
                .filter((x) => x.replace(/^[^:]+:/, '').startsWith(`T${ti + 1}-`))
                .map((seat) => {
                  const s = bySeat.get(seat);
                  const ch = s ? sessionCharge(s, closeOverride) : null;
                  const near = s && ch && (localParts(Date.now()).minutes > (parseInt(periodAt(Date.now(), tariff, closeOverride).close.slice(0, 2)) * 60 + parseInt(periodAt(Date.now(), tariff, closeOverride).close.slice(3))) - 15);
                  return (
                    <button
                      key={seat}
                      data-seat={seat}
                      onClick={() => (s ? setSel(s) : hallOf(sp.id) ? toast(`${sp.name} مستأجرة كاملة الآن`, true) : ops && setStart(seat))}
                      className={cx(
                        'min-h-[84px] rounded-lg border p-2 text-right text-xs transition-colors',
                        s ? (s.status === 'closing' ? 'border-amber-400 bg-amber-50' : 'border-brand bg-brand-soft') : 'border-line bg-white hover:border-brand'
                      )}
                    >
                      <div className="font-bold">مقعد {seat.split('-S')[1]}</div>
                      {s ? (
                        <>
                          <div className="truncate font-bold text-ink">{s.customerName}</div>
                          <div>{s.startAt ? new Date(tsMs(s.startAt)).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Aden' }) : '…'} · {fmtMinutes(ch!.charge.actualMinutes)}</div>
                          <div>≈ {num(Math.round(ch!.charge.gross))} {s.device ? `· ${s.device}` : ''}</div>
                          {near && <div className="font-bold text-red-700">قرب الإغلاق</div>}
                          {s.status === 'closing' && <div className="font-bold text-amber-700">بانتظار تأكيد الخروج</div>}
                        </>
                      ) : (
                        <div className="text-muted">فارغ</div>
                      )}
                    </button>
                  );
                })}
            </div>
          </Card>
        ))}
      </div>
      </div>
      ))}
      {hallsNow.map((h) => (
        <Card key={h.id} className="mt-3 flex items-center justify-between p-3 text-sm">
          <span>{h.spaceName || hallName(tariff, h.spaceId)} (كاملة): <b>{h.customerName}</b> · {fmtMinutes(sessionCharge(h, closeOverride).charge.actualMinutes)}</span>
          <Button size="sm" onClick={() => setSel(h)}>فتح</Button>
        </Card>
      ))}
      {open.loading && <Empty>جار التحميل…</Empty>}
      {start && <StartModal seat={start} tariff={tariff} busyDevices={devicesUsed} closeOverride={closeOverride} onClose={() => setStart(null)} />}
      {sel && <SessionModal s={open.data.find((x) => x.id === sel.id) || sel} tariff={tariff} freeSeats={seatIds(tariff).filter((x) => !bySeat.has(x))} busyDevices={devicesUsed} closeOverride={closeOverride} onClose={() => setSel(null)} />}
    </>
  );
}

function StartModal({ seat, tariff, busyDevices, closeOverride, onClose }: { seat: string; tariff: Tariff; busyDevices: Map<string, IncSession>; closeOverride?: string; onClose: () => void }) {
  const { profile } = useAuth();
  const [c, setC] = useState<Customer | null>(null);
  const [service, setService] = useState<'seat' | 'device'>('seat');
  const [device, setDevice] = useState('');
  const [busy, setBusy] = useState(false);
  const [cov, setCov] = useState<Awaited<ReturnType<typeof coverageFor>> | null>(null);
  useEffect(() => {
    setCov(null);
    if (c) coverageFor(c.id, new Date().toISOString()).then(setCov).catch(() => {});
  }, [c]);
  const free = tariff.devices.filter((d) => !busyDevices.has(d));
  const submit = async () => {
    if (!c) return toast('اختر العميل', true);
    if (service === 'device' && !device) return toast('اختر الجهاز', true);
    setBusy(true);
    try {
      await startSeatSession({ id: profile!.id, name: profile!.name }, c, seat, service === 'device' ? device : null, tariff, closeOverride);
      toast('بدأت الجلسة (الوقت من الخادم)');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const cur = tariff.currency;
  return (
    <Modal title={`بدء جلسة · ${seatLabel(seat, tariff)}`} onClose={onClose} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button onClick={submit} busy={busy}>بدء الجلسة</Button></>}>
      <div className="space-y-3">
        <Field label="العميل"><CustomerPicker value={c} onChange={setC} /></Field>
        {cov && (
          <div className="rounded-lg bg-paper p-2 text-xs leading-6">
            <div>الرصيد: {money(cov.wallet?.balances[cur] || 0, cur)} · دقائق مدفوعة: {fmtMinutes((cov.wallet?.paidLots || []).reduce((a, b) => a + b.minutes, 0))} · مكافآت: {fmtMinutes((cov.wallet?.gifts || []).reduce((a, b) => a + b.minutes, 0))}</div>
            <div>{cov.sub ? `اشتراك ساري: ${cov.sub.planName} حتى ${cov.sub.end}${cov.sub.minutesLeft !== null ? ` · باقي ${fmtMinutes(cov.sub.minutesLeft)}` : ''}` : 'لا يوجد اشتراك ساري'}</div>
            {cov.sub && cov.sub.end <= new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) && <div className="font-bold text-amber-700">الاشتراك ينتهي قريبا</div>}
            {(cov.wallet?.balances[cur] || 0) < tariff.seat && !cov.sub && <div className="font-bold text-amber-700">الرصيد أقل من ساعة: يُدفع عند الخروج أو يُسجل متبقيا</div>}
          </div>
        )}
        <Field label="الخدمة">
          <Select value={service} onChange={(e) => setService(e.target.value as 'seat' | 'device')}>
            <option value="seat">مقعد شخصي · {num(tariff.seat)} للساعة</option>
            <option value="device" disabled={!free.length}>مقعد بجهاز الأكاديمية · {num(tariff.device)} للساعة (شامل المقعد)</option>
          </Select>
        </Field>
        {service === 'device' && (
          <Field label="الجهاز">
            <Select value={device} onChange={(e) => setDevice(e.target.value)}>
              <option value="">—</option>
              {free.map((d) => <option key={d}>{d}</option>)}
            </Select>
          </Field>
        )}
        <p className="text-xs text-muted">الحد الأدنى ساعة لكل زيارة ثم بالدقيقة. تُثبت التعرفة الحالية على هذه الجلسة.</p>
      </div>
    </Modal>
  );
}

function SessionModal({ s, tariff, freeSeats, busyDevices, closeOverride, onClose }: { s: IncSession; tariff: Tariff; freeSeats: string[]; busyDevices: Map<string, IncSession>; closeOverride?: string; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const ops = can.incubator(profile?.role);
  const [busy, setBusy] = useState('');
  const [cov, setCov] = useState<Awaited<ReturnType<typeof coverageFor>> | null>(null);
  const [o, setO] = useState({ paidNow: 0, method: settings.paymentMethods[0] || 'نقدا', discount: 0, discountReason: '', useSubscription: true, useGifts: true, usePaidMinutes: true, useWallet: true });
  const [op] = useState(opId);
  const [closed, setClosed] = useState<IncSession | null>(null);
  const [blocked, setBlocked] = useState(false);
  const cur = s.tariff.currency;
  const closing = s.status === 'closing';

  useEffect(() => {
    if (closing) coverageFor(s.customerId, new Date().toISOString()).then(setCov).catch((e) => toast(errorText(e), true));
  }, [closing, s.customerId]);
  const pv = closing && cov ? previewSettlement(s, cov, o, closeOverride) : null;
  const run = async (k: string, f: () => Promise<unknown>) => {
    setBusy(k);
    try {
      await f();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const confirm = () =>
    run('confirm', async () => {
      const r = await confirmExit({ id: profile!.id, name: profile!.name }, s.id, { ...o, opId: op }, settings, closeOverride);
      const { getDocFromServer, doc } = await import('firebase/firestore');
      const { db } = await import('../../lib/firebase');
      const fresh = { id: s.id, ...(await getDocFromServer(doc(db, 'inc_sessions', s.id))).data() } as IncSession;
      setClosed(fresh);
      toast(r.already ? `الجلسة مغلقة مسبقا · إشعار ${r.voucherNo}` : `تم الخروج · إشعار ${r.voucherNo}`);
      if (!printVoucher(fresh, profile!.name, settings)) setBlocked(true);
    });

  if (closed)
    return (
      <Modal title={`إشعار خروج رقم ${closed.voucherNo}`} onClose={onClose} footer={<Button onClick={onClose}>إغلاق</Button>}>
        {blocked && <p className="mb-2 text-sm font-bold text-amber-700">منع المتصفح الطباعة التلقائية. اضغط «طباعة».</p>}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => !printVoucher(closed, profile!.name, settings) && toast('اسمح بالنوافذ المنبثقة للطباعة', true)}>طباعة</Button>
          <Button variant="outline" onClick={() => voucherPdf(closed, profile!.name, settings)}>PDF</Button>
        </div>
        <p className="mt-3 text-sm">المطلوب {money(closed.settlement!.moneyDue, cur)} · المقبوض {money(closed.settlement!.paidNow, cur)} · المتبقي {money(closed.settlement!.debt, cur)}</p>
      </Modal>
    );

  const live = sessionCharge(s, closeOverride);
  return (
    <Modal
      title={`${s.customerName} · ${s.kind === 'room' ? s.spaceName || hallName(tariff, s.spaceId) : seatLabel(s.seat, tariff)}`}
      onClose={onClose}
      wide
      footer={
        ops && (
          <>
            {!closing && <Button onClick={() => run('exit', () => requestExit(s.id))} busy={busy === 'exit'}>خروج</Button>}
            {closing && <Button variant="outline" onClick={() => run('cancel', () => cancelExit(s.id))} busy={busy === 'cancel'}>إلغاء الخروج</Button>}
            {closing && pv && <Button onClick={confirm} busy={busy === 'confirm'}>تأكيد الخروج</Button>}
          </>
        )
      }
    >
      <div className="mb-3 grid gap-2 text-sm sm:grid-cols-3">
        <div>البداية: <b>{new Date(tsMs(s.startAt)).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Aden' })}</b></div>
        <div>المدة: <b>{fmtMinutes(live.charge.actualMinutes)}</b> (المحتسب {fmtMinutes(live.charge.billed)})</div>
        <div>التكلفة المؤقتة: <b>{money(Math.round(live.charge.gross), cur)}</b></div>
        {live.capped && <div className="font-bold text-red-700 sm:col-span-3">تجاوز نهاية الدوام: الوقت متوقف عند الإغلاق ويحتاج مراجعة (لا دفع آلي).</div>}
      </div>
      {!closing && ops && s.kind === 'seat' && (
        <div className="mb-3 flex flex-wrap gap-2">
          <Select className="w-auto" value={s.device || ''} onChange={(e) => run('dev', () => setSessionDevice(s.id, e.target.value || null))}>
            <option value="">بدون جهاز الأكاديمية</option>
            {tariff.devices.filter((d) => d === s.device || !busyDevices.has(d)).map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>
          <Select className="w-auto" value="" onChange={(e) => e.target.value && run('move', () => moveSeat(s.id, e.target.value))}>
            <option value="">نقل إلى مقعد…</option>
            {freeSeats.map((x) => <option key={x} value={x}>{seatLabel(x, tariff)}</option>)}
          </Select>
        </div>
      )}
      {closing && !pv && <Empty>جار حساب المعاينة…</Empty>}
      {pv && (
        <div className="space-y-3">
          <div className="grid gap-2 rounded-lg bg-paper p-3 text-sm sm:grid-cols-2">
            <div>الوقت الفعلي: <b>{fmtMinutes(pv.charge.actualMinutes)}</b></div>
            <div>المحتسب: <b>{fmtMinutes(pv.charge.billed)}</b></div>
            {pv.charge.deviceMinutes > 0 && <div>جهاز: <b>{fmtMinutes(pv.charge.deviceMinutes)}</b>{pv.charge.fullDevice ? ' (كامل الزيارة)' : ''}</div>}
            <div>الإجمالي: <b>{money(pv.st.gross, cur)}</b></div>
            {pv.st.subValue > 0 && <div>الاشتراك: −{money(pv.st.subValue, cur)}</div>}
            {pv.st.giftValue > 0 && <div>المكافآت: −{money(pv.st.giftValue, cur)} ({fmtMinutes(pv.st.giftUsed.reduce((a, b) => a + b.minutes, 0))})</div>}
            {pv.st.paidMinutesValue > 0 && <div>الدقائق المدفوعة: −{money(pv.st.paidMinutesValue, cur)}</div>}
            {pv.st.fromWallet > 0 && <div>من الرصيد: {money(pv.st.fromWallet, cur)} (قبل {money(cov!.wallet?.balances[cur] || 0, cur)} ← بعد {money((cov!.wallet?.balances[cur] || 0) - pv.st.fromWallet, cur)})</div>}
            <div className="font-extrabold sm:col-span-2">المطلوب مالا: {money(pv.st.moneyDue, cur)} · المتبقي بعد المقبوض: {money(pv.st.debt, cur)}</div>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            {cov?.sub && <label><input type="checkbox" checked={o.useSubscription} onChange={(e) => setO({ ...o, useSubscription: e.target.checked })} /> الاشتراك</label>}
            {!!cov?.wallet?.gifts.length && <label><input type="checkbox" checked={o.useGifts} onChange={(e) => setO({ ...o, useGifts: e.target.checked })} /> المكافآت</label>}
            {!!cov?.wallet?.paidLots.length && <label><input type="checkbox" checked={o.usePaidMinutes} onChange={(e) => setO({ ...o, usePaidMinutes: e.target.checked })} /> الدقائق المدفوعة</label>}
            {!!cov?.wallet?.balances[cur] && <label><input type="checkbox" checked={o.useWallet} onChange={(e) => setO({ ...o, useWallet: e.target.checked })} /> الرصيد</label>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="المقبوض الآن">
              <div className="flex gap-2">
                <Input type="number" min={0} value={o.paidNow || ''} onChange={(e) => setO({ ...o, paidNow: Number(e.target.value) || 0 })} />
                <Button variant="outline" size="sm" onClick={() => setO({ ...o, paidNow: Math.max(0, pv.st.moneyDue - pv.st.fromWallet) })}>كامل</Button>
              </div>
            </Field>
            <Field label="طريقة الدفع">
              <Select value={o.method} onChange={(e) => setO({ ...o, method: e.target.value })}>
                {settings.paymentMethods.map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
            <Field label="خصم (اختياري)"><Input type="number" min={0} value={o.discount || ''} onChange={(e) => setO({ ...o, discount: Number(e.target.value) || 0 })} /></Field>
            {o.discount > 0 && <Field label="سبب الخصم (إلزامي)"><Input value={o.discountReason} onChange={(e) => setO({ ...o, discountReason: e.target.value })} /></Field>}
          </div>
          <p className="text-xs text-muted">الإشعار يُطبع لكل خروج ولو كان المطلوب صفرا أو مؤجلا. سند القبض يصدر للمقبوض فقط، والمتبقي يُسجل على ملف العميل وشاشة التحصيل بنفس المرجع.</p>
        </div>
      )}
    </Modal>
  );
}
