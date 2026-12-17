import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { useSettings } from '../../lib/hooks';
import { go } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { buyPackage, createMember, qrContent, replaceQr, sellSubscription, setMemberActive, setSubStatus, topUpWallet, type IncMember, type IncSub, type IncWallet } from '../../lib/incApi';
import { fmtMinutes, subscriptionEnd, toNextReward, type Plan, type Tariff } from '../../lib/incubator';
import { money, normalize, today } from '../../lib/format';
import type { Customer } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Table, Td, errorText, toast } from '../../ui';
import { CustomerPicker } from './common';

type IncPlan = Plan & { kind?: 'subscription' | 'package' };

export default function Members({ tariff }: { tariff: Tariff }) {
  const { profile } = useAuth();
  const ops = can.incubator(profile?.role);
  const members = useCollection<IncMember>('inc_members');
  const wallets = useCollection<IncWallet>('inc_wallets');
  const subs = useCollection<IncSub>('inc_subs', [['status', '==', 'active']]);
  const [q, setQ] = useState('');
  const [add, setAdd] = useState(false);
  const [open, setOpen] = useState<IncMember | null>(null);
  const wMap = new Map(wallets.data.map((w) => [w.id, w]));
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const list = useMemo(() => {
    const n = normalize(q);
    return members.data.filter((m) => !n || normalize(m.name).includes(n) || String(m.memberNo) === q.trim()).sort((a, b) => a.memberNo - b.memberNo);
  }, [members.data, q]);
  const cur = tariff.currency;
  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Input className="sm:max-w-xs" placeholder="بحث بالاسم أو رقم العضو" value={q} onChange={(e) => setQ(e.target.value)} />
          {ops && <Button onClick={() => setAdd(true)}>عضوية جديدة</Button>}
        </div>
        {!list.length ? (
          <Empty>لا يوجد أعضاء.</Empty>
        ) : (
          <Table head={['رقم العضو', 'العميل', 'الرصيد', 'الدقائق', 'الاشتراك', '']}>
            {list.map((m) => {
              const w = wMap.get(m.customerId);
              const sub = subs.data.find((s) => s.customerId === m.customerId);
              return (
                <tr key={m.id}>
                  <Td className="font-bold">{m.memberNo}</Td>
                  <Td>
                    <button className="font-bold hover:text-brand" onClick={() => go(`customers/${m.customerId}`)}>{m.name}</button>
                    {!m.active && <Badge tone="red">موقوفة</Badge>}
                  </Td>
                  <Td>{money(w?.balances[cur] || 0, cur)}</Td>
                  <Td className="text-xs">مدفوعة {fmtMinutes((w?.paidLots || []).reduce((a, b) => a + b.minutes, 0))} · مكافأة {fmtMinutes((w?.gifts || []).reduce((a, b) => a + b.minutes, 0))}</Td>
                  <Td className="text-xs">{sub ? <>{sub.planName} حتى {sub.end} {sub.end <= soon && <Badge tone="amber">ينتهي قريبا</Badge>}</> : '—'}</Td>
                  <Td><Button size="sm" variant="ghost" onClick={() => setOpen(m)}>فتح</Button></Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      {add && <AddMember onClose={() => setAdd(false)} />}
      {open && <MemberModal m={members.data.find((x) => x.id === open.id) || open} wallet={wMap.get(open.customerId)} tariff={tariff} onClose={() => setOpen(null)} />}
    </>
  );
}

function AddMember({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth();
  const [c, setC] = useState<Customer | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!c) return toast('ابحث عن العميل أو أضفه بزر «+ عميل جديد»', true);
    setBusy(true);
    try {
      await createMember({ id: profile!.id, name: profile!.name }, c);
      toast('أُنشئت العضوية');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="عضوية جديدة في الحاضنة" onClose={onClose} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button onClick={submit} busy={busy}>إنشاء</Button></>}>
      <Field label="العميل (من سجل العملاء الموحد)"><CustomerPicker value={c} onChange={setC} /></Field>
      <p className="mt-2 text-xs text-muted">لا تُنشأ بيانات شخصية جديدة: العضوية صفة على ملف العميل.</p>
    </Modal>
  );
}

function MemberModal({ m, wallet, tariff, onClose }: { m: IncMember; wallet?: IncWallet; tariff: Tariff; onClose: () => void }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const ops = can.incubator(profile?.role);
  const plans = useCollection<IncPlan>('inc_plans', [['active', '==', true]]);
  const subs = useCollection<IncSub>('inc_subs', [['customerId', m.customerId]]);
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState('');
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState(settings.paymentMethods[0] || 'نقدا');
  const [planId, setPlanId] = useState('');
  const [start, setStart] = useState(today());
  const cur = tariff.currency;
  const me = { id: profile!.id, name: profile!.name };
  const c = { id: m.customerId, name: m.name };
  useEffect(() => {
    QRCode.toDataURL(qrContent(m.qrToken), { width: 220, margin: 1 }).then(setQr);
  }, [m.qrToken]);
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
  const plan = plans.data.find((p) => p.id === planId);
  const printCard = () => {
    const w = window.open('', '_blank', 'width=420,height=560');
    if (!w) return toast('اسمح بالنوافذ المنبثقة للطباعة', true);
    w.document.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>بطاقة عضو ${m.memberNo}</title><style>body{font-family:Tajawal,system-ui;margin:0;display:flex;justify-content:center;padding:20px}.c{width:320px;border:2px solid #0a0a0a;border-radius:16px;padding:16px;text-align:center}.b{color:#1a73e9;font-weight:700}</style></head><body><div class="c"><img src="${location.origin}/logo.png" width="56"/><div><b>${settings.academyName}</b></div><div class="b">حاضنة الأعمال · بطاقة عضو</div><img src="${qr}" width="200"/><div style="font-size:22px;font-weight:800">رقم العضو ${m.memberNo}</div><div>${m.name}</div></div><script>onload=()=>print()</script></body></html>`);
    w.document.close();
  };
  const eligible = wallet?.eligible || 0;
  return (
    <Modal title={`عضو رقم ${m.memberNo} · ${m.name}`} onClose={onClose} wide>
      <div className="grid gap-4 md:grid-cols-[220px_1fr]">
        <div className="text-center">
          {qr && <img src={qr} alt="رمز البطاقة" className="mx-auto rounded border border-line" />}
          <div className="mt-2 flex flex-wrap justify-center gap-1">
            <Button size="sm" variant="outline" onClick={printCard}>طباعة البطاقة</Button>
            {ops && <Button size="sm" variant="outline" busy={busy === 'qr'} onClick={() => window.confirm('إلغاء الرمز الحالي وإصدار رمز جديد؟') && run('qr', () => replaceQr(me, m), 'صدر رمز جديد')}>استبدال الرمز</Button>}
            {ops && <Button size="sm" variant="ghost" onClick={() => run('act', () => setMemberActive(m, !m.active), m.active ? 'أوقفت العضوية' : 'فُعلت العضوية')}>{m.active ? 'إيقاف' : 'تفعيل'}</Button>}
          </div>
          <p className="mt-2 text-xs text-muted">الرمز عشوائي بلا بيانات شخصية أو رصيد.</p>
        </div>
        <div className="space-y-3 text-sm">
          <div className="grid gap-2 rounded-lg bg-paper p-3 sm:grid-cols-2">
            <div>الرصيد المالي: <b>{money(wallet?.balances[cur] || 0, cur)}</b></div>
            <div>دقائق مدفوعة: <b>{fmtMinutes((wallet?.paidLots || []).reduce((a, b) => a + b.minutes, 0))}</b></div>
            <div>دقائق مكافأة: <b>{fmtMinutes((wallet?.gifts || []).reduce((a, b) => a + b.minutes, 0))}</b></div>
            <div>نحو المكافأة التالية: <b>{fmtMinutes(Math.round(eligible % tariff.rewardThreshold))} من {tariff.rewardThreshold}</b> (باقي {fmtMinutes(Math.ceil(toNextReward(eligible, tariff.rewardThreshold)))})</div>
          </div>
          {ops && (
            <Card className="p-3">
              <div className="mb-2 font-bold">شحن رصيد / باقة / اشتراك</div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Field label="طريقة الدفع">
                  <Select value={method} onChange={(e) => setMethod(e.target.value)}>{settings.paymentMethods.map((x) => <option key={x}>{x}</option>)}</Select>
                </Field>
                <Field label={`مبلغ الشحن (${cur})`}><Input type="number" min={0} value={amount || ''} onChange={(e) => setAmount(Number(e.target.value) || 0)} /></Field>
                <div className="flex items-end"><Button busy={busy === 'top'} onClick={() => run('top', () => topUpWallet(me, c, amount, cur, method, settings), 'تم الشحن (سند قبض معلق)')}>شحن الرصيد</Button></div>
                <Field label="الخطة / الباقة" className="sm:col-span-2">
                  <Select value={planId} onChange={(e) => setPlanId(e.target.value)}>
                    <option value="">{plans.data.length ? '—' : 'لا توجد خطط: تضيفها الإدارة'}</option>
                    {plans.data.map((p) => <option key={p.id} value={p.id}>{p.kind === 'package' ? 'باقة' : 'اشتراك'}: {p.name} · {money(p.price, p.currency)}</option>)}
                  </Select>
                </Field>
                {plan?.kind !== 'package' && <Field label="بداية الاشتراك"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>}
              </div>
              {plan && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  {plan.kind === 'package' ? (
                    <span>{plan.minutes} دقيقة مقعد بسعر {money(plan.price, plan.currency)}</span>
                  ) : (
                    <span>من {start} إلى {subscriptionEnd(start, plan.period, plan.days || 30)} (شامل) · {plan.minutes === null ? 'غير محدود ضمن الدوام' : `${plan.minutes} دقيقة`} · لا تجديد آلي</span>
                  )}
                  <Button size="sm" busy={busy === 'plan'} onClick={() => run('plan', () => (plan.kind === 'package' ? buyPackage(me, c, plan, method, settings) : sellSubscription(me, c, plan, start, method, settings)), 'تم (سند قبض معلق)')}>تسجيل</Button>
                </div>
              )}
            </Card>
          )}
          {subs.data.length > 0 && (
            <Table head={['الاشتراك', 'الفترة', 'المتبقي', 'الحالة', '']}>
              {subs.data.map((s) => (
                <tr key={s.id}>
                  <Td>{s.planName}</Td>
                  <Td className="text-xs">{s.start} ← {s.end}</Td>
                  <Td>{s.minutesLeft === null ? 'غير محدود' : fmtMinutes(s.minutesLeft)}</Td>
                  <Td><Badge tone={s.status === 'active' ? 'green' : 'gray'}>{s.status === 'active' ? 'ساري' : s.status === 'paused' ? 'موقوف' : 'منتهٍ'}</Badge></Td>
                  <Td>{ops && s.status !== 'ended' && <Button size="sm" variant="ghost" onClick={() => setSubStatus(s.id, s.status === 'active' ? 'paused' : 'active')}>{s.status === 'active' ? 'إيقاف مؤقت' : 'استئناف'}</Button>}</Td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </div>
    </Modal>
  );
}
