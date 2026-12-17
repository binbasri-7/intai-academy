import { useEffect, useMemo, useRef, useState } from 'react';
import { useCollection } from '../../lib/store';
import { searchPeople } from '../../lib/people';
import { resolveQr, type IncSession } from '../../lib/incApi';
import { fmtMinutes, tariffAt, type Tariff } from '../../lib/incubator';
import { money, num } from '../../lib/format';
import { exportPdf, type Report } from '../../lib/exporter';
import type { Customer, Settings } from '../../lib/types';
import { Button, Input, Modal, errorText, toast } from '../../ui';
import { hallName, seatLabel } from '../../lib/incApi';
import { CustomerForm } from '../Customers';

export function useTariffs() {
  const q = useCollection<Tariff>('inc_tariffs');
  const current = useMemo(() => tariffAt(q.data, new Date().toISOString()), [q.data]);
  return { ...q, current };
}

/**
 * اختيار عميل: بحث بالاسم/الجوال/رقم العميل، أو مسح بطاقة العضو.
 * إن لم يوجد يُضاف عميل جديد من المكان نفسه (مع كشف التكرار) ويُختار مباشرة.
 */
export function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const customers = useCollection<Customer>('customers');
  const [q, setQ] = useState('');
  const [scan, setScan] = useState(false);
  const [adding, setAdding] = useState(false);
  const cands = useMemo(() => searchPeople(q, customers.data, 8), [q, customers.data]);
  if (value)
    return (
      <div className="flex items-center justify-between rounded-lg border border-brand bg-brand-soft p-2 text-sm">
        <span>
          <b>{value.name}</b> {value.customerNo ? `· رقم ${value.customerNo}` : ''} <span className="ltr">{value.phone}</span>
        </span>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>تغيير</Button>
      </div>
    );
  return (
    <div>
      <div className="flex gap-2">
        <Input placeholder="اسم العميل أو جواله أو رقمه" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button variant="outline" onClick={() => setAdding(true)}>+ عميل جديد</Button>
        <Button variant="outline" onClick={() => setScan(true)}>مسح البطاقة</Button>
      </div>
      {cands.map((c) => (
        <button key={c.id} type="button" onClick={() => onChange(c)} className="mt-1 block w-full rounded border border-line bg-white p-2 text-right text-sm hover:border-brand">
          <b>{c.name}</b> {c.customerNo ? `· رقم ${c.customerNo}` : ''} <span className="ltr">{c.phone}</span>
        </button>
      ))}
      {customers.loading && q.trim() && <div className="mt-1 text-xs text-muted">جار تحميل العملاء…</div>}
      {q.trim().length >= 2 && !cands.length && !customers.loading && (
        <div className="mt-1 flex items-center gap-2 text-xs text-muted">
          لا نتائج.
          <button type="button" className="font-bold text-brand underline" onClick={() => setAdding(true)}>إضافة «{q.trim()}» عميلا جديدا</button>
        </div>
      )}
      {adding && (
        <CustomerForm
          initial={/^[\d٠-٩+\s-]+$/.test(q.trim()) ? { phone: q.trim() } : { name: q.trim() }}
          onClose={() => setAdding(false)}
          onPick={(c) => onChange(c)}
          onSaved={(_, c) => onChange(c)}
        />
      )}
      {scan && (
        <ScanModal
          onClose={() => setScan(false)}
          onResult={(id) => {
            const c = customers.data.find((x) => x.id === id);
            if (c) onChange(c);
            else toast('العميل غير موجود', true);
            setScan(false);
          }}
        />
      )}
    </div>
  );
}

/** مسح رمز QR بالكاميرا (BarcodeDetector أو jsQR)، مع إدخال يدوي احتياطي */
export function ScanModal({ onClose, onResult }: { onClose: () => void; onResult: (customerId: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [manual, setManual] = useState('');
  const [err, setErr] = useState('');
  const done = useRef(false);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    const handle = async (text: string) => {
      if (done.current) return;
      done.current = true;
      try {
        onResult(await resolveQr(text));
      } catch (e) {
        done.current = false;
        setErr(errorText(e));
      }
    };
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const BD = (window as any).BarcodeDetector;
        const det = BD ? new BD({ formats: ['qr_code'] }) : null;
        const jsQR = det ? null : (await import('jsqr')).default;
        const canvas = document.createElement('canvas');
        const tick = async () => {
          if (done.current) return;
          try {
            if (det) {
              const r = await det.detect(v);
              if (r[0]?.rawValue) return handle(r[0].rawValue);
            } else if (jsQR && v.videoWidth) {
              canvas.width = v.videoWidth;
              canvas.height = v.videoHeight;
              const ctx = canvas.getContext('2d')!;
              ctx.drawImage(v, 0, 0);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const r = jsQR(img.data, img.width, img.height);
              if (r?.data) return handle(r.data);
            }
          } catch {
            /* إطار غير صالح */
          }
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        setErr('تعذر فتح الكاميرا. استخدم البحث اليدوي أو ألصق الرمز.');
      }
    })();
    return () => {
      done.current = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);
  return (
    <Modal title="مسح بطاقة العضو" onClose={onClose}>
      <video ref={video} className="mb-3 aspect-square w-full rounded-lg bg-ink object-cover" muted playsInline />
      {err && <p className="mb-2 text-sm font-bold text-red-700">{err}</p>}
      <div className="flex gap-2">
        <Input placeholder="أو ألصق محتوى الرمز" value={manual} onChange={(e) => setManual(e.target.value)} className="ltr" />
        <Button variant="outline" onClick={() => resolveQr(manual).then(onResult, (e) => setErr(errorText(e)))}>فتح</Button>
      </div>
      <p className="mt-2 text-xs text-muted">المسح يفتح ملف العميل فقط، ولا يغير رصيدا ولا ينهي جلسة.</p>
    </Modal>
  );
}

/** حقول إشعار الخروج (للطباعة و PDF) */
export function voucherReport(s: IncSession, staff: string): Report {
  const st = s.settlement!;
  const ch = s.charge!;
  const cur = s.tariff.currency;
  const t = (ms: number) => new Date(ms).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Aden' });
  const start = (s.startAt as any)?.toMillis?.() || 0;
  const end = (s.endAt as any)?.toMillis?.() || 0;
  const rows: [string, string][] = [
    ['رقم الإشعار', String(s.voucherNo)],
    ['العميل', s.customerName],
    ['التاريخ', s.date],
    ['الدخول / الخروج', `${t(start)} - ${t(end)}${s.capped ? ' (حتى نهاية الدوام)' : ''}`],
    ['الوقت الفعلي', fmtMinutes(ch.actualMinutes)],
    ['الوقت المحتسب', fmtMinutes(ch.billed)],
    [s.kind === 'room' ? 'القاعة' : 'المقعد', s.kind === 'room' ? `${s.spaceName || hallName(s.tariff, s.spaceId)} (كاملة)` : seatLabel(s.seat, s.tariff)],
  ];
  if (ch.deviceMinutes) rows.push(['جهاز الأكاديمية', `${fmtMinutes(ch.deviceMinutes)}${ch.fullDevice ? ' (الزيارة كاملة)' : ''}`]);
  rows.push(['التعرفة', s.kind === 'room' ? `${num(s.tariff.room)} للساعة` : `مقعد ${num(s.tariff.seat)} · جهاز ${num(s.tariff.device)} للساعة`]);
  rows.push(['الإجمالي', money(st.gross, cur)]);
  if (st.subValue) rows.push(['غطاه الاشتراك', money(st.subValue, cur)]);
  if (st.giftValue) rows.push(['دقائق مكافأة', money(st.giftValue, cur)]);
  if (st.paidMinutesValue) rows.push(['دقائق مدفوعة', money(st.paidMinutesValue, cur)]);
  if (st.discount) rows.push(['خصم', `${money(st.discount, cur)}${s.discountReason ? ` (${s.discountReason})` : ''}`]);
  if (st.fromWallet) rows.push(['من الرصيد', money(st.fromWallet, cur)]);
  rows.push(['المقبوض الآن', st.paidNow ? `${money(st.paidNow, cur)} · ${s.paidMethod}` : '—']);
  rows.push(['المتبقي على العميل', money(st.debt, cur)]);
  if (s.rewardsGiven) rows.push(['مكافأة جديدة', `${s.rewardsGiven * s.tariff.rewardMinutes} دقيقة`]);
  rows.push(['الموظف', staff]);
  return {
    title: `إشعار خروج - حاضنة الأعمال رقم ${s.voucherNo}`,
    info: [['ملاحظة', 'هذا الإشعار ليس إثبات دفع. سند القبض يصدر للمبلغ المقبوض فعلا فقط.']],
    headers: ['البند', 'القيمة'],
    rows,
    filename: `اشعار_خروج_${s.voucherNo}`,
  };
}

/** طباعة الإشعار في نافذة؛ تعيد false إن منع المتصفح النافذة (يظهر زر الطباعة) */
export function printVoucher(s: IncSession, staff: string, settings: Settings) {
  const r = voucherReport(s, staff);
  const w = window.open('', '_blank', 'width=420,height=640');
  if (!w) return false;
  const esc = (x: string) => x.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  w.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${esc(r.title)}</title>
<style>body{font-family:Tajawal,system-ui,sans-serif;margin:16px;color:#0a0a0a}h1{font-size:16px;margin:8px 0}table{width:100%;border-collapse:collapse;font-size:13px}td{border-bottom:1px solid #ddd;padding:5px 2px}td:first-child{color:#555}.n{font-size:11px;color:#555;margin-top:10px}.h{display:flex;align-items:center;gap:8px}</style></head>
<body><div class="h"><img src="${location.origin}/logo.png" width="44" height="44"/><div><b>${esc(settings.academyName)}</b><div style="color:#1a73e9;font-size:12px">حاضنة الأعمال</div></div></div>
<h1>${esc(r.title)}</h1><table>${r.rows.map((x) => `<tr><td>${esc(String(x[0]))}</td><td><b>${esc(String(x[1]))}</b></td></tr>`).join('')}</table>
<div class="n">${esc(r.info![0][1])}</div><script>window.onload=()=>{window.print();}</script></body></html>`);
  w.document.close();
  return true;
}

export const voucherPdf = (s: IncSession, staff: string, settings: Settings) => exportPdf(voucherReport(s, staff), settings);
