import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection, useDocument } from '../../lib/store';
import { go, useSettings } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { addPrice, addPurchase, boxMove, compressImage, confirmCount, periodMoves, recordSale, saveCountDraft, saveItem, type BufCount, type BufMove, type BufPurchase, type BufState, type PurchaseLine } from '../../lib/bufApi';
import { EXCEPTION_LABEL, countLine, countSummary, netActivity, priceAt, priceChangesIn, r2, type BufItem, type CountLineInput, type ExceptionType } from '../../lib/buffet';
import { exportExcel, exportPdf, type Report } from '../../lib/exporter';
import { fmtDate, num, today } from '../../lib/format';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Stat, Table, Tabs, Td, errorText, toast } from '../../ui';

type T = 'summary' | 'items' | 'purchases' | 'count' | 'settlements' | 'box' | 'reports';
const opId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export default function Buffet({ tab }: { tab?: string }) {
  const { profile } = useAuth();
  const ops = can.buffet(profile?.role);
  const items: { key: T; label: string }[] = [
    { key: 'summary', label: 'الملخص' },
    { key: 'items', label: 'الأصناف' },
    { key: 'purchases', label: 'المشتريات' },
    ...(ops ? [{ key: 'count' as T, label: 'الجرد' }] : []),
    { key: 'settlements', label: 'التسويات' },
    { key: 'box', label: 'صندوق البوفيه' },
    { key: 'reports', label: 'التقارير' },
  ];
  const cur: T = items.some((i) => i.key === tab) ? (tab as T) : 'summary';
  const state = useDocument<BufState>('buf_state/main').data || { cash: 0, funding: 0, currency: 'YER' };
  const itemsQ = useCollection<BufItem>('buf_items');
  return (
    <>
      <PageHeader title="البوفيه" subtitle="المخزون والجرد والتحصيل وصندوق البوفيه المنفصل" />
      <Tabs value={cur} onChange={(k) => go(`buffet/${k}`)} items={items} />
      {cur === 'summary' && <Summary state={state} items={itemsQ.data} />}
      {cur === 'items' && <Items items={itemsQ.data} />}
      {cur === 'purchases' && <Purchases items={itemsQ.data} state={state} />}
      {cur === 'count' && <Count items={itemsQ.data} state={state} />}
      {cur === 'settlements' && <Settlements />}
      {cur === 'box' && <Box state={state} items={itemsQ.data} />}
      {cur === 'reports' && <Reports items={itemsQ.data} state={state} />}
    </>
  );
}

function Summary({ state, items }: { state: BufState; items: BufItem[] }) {
  const value = r2(items.reduce((a, i) => a + i.stock * i.avgCost, 0));
  const low = items.filter((i) => i.active && i.alert && i.stock <= i.alert);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="نقد البوفيه" value={num(state.cash)} sub="ر.ي" />
        <Stat label="تمويل مستحق للأكاديمية" value={num(state.funding)} />
        <Stat label="صافي النشاط" value={<span className={netActivity(state) < 0 ? 'text-red-700' : 'text-emerald-700'}>{num(netActivity(state))}</span>} sub="النقد − التمويل المستحق" />
        <Stat label="قيمة المخزون" value={num(value)} sub={`آخر جرد: ${state.lastCountTo ? fmtDate(state.lastCountTo) : '—'}`} />
      </div>
      {low.length > 0 && <Card className="mt-3 p-3 text-sm">تنبيه مخزون منخفض: {low.map((i) => `${i.name} (${num(i.stock)} ${i.unit})`).join('، ')}</Card>}
      <p className="mt-3 text-xs text-muted">صندوق البوفيه منفصل تماما: تحصيلاته ومشترياته لا تدخل الصندوق الرئيسي أو النثريات. سداد التمويل يُنقص النقد والمستحق معا وليس مصروفا.</p>
    </>
  );
}

function Items({ items }: { items: BufItem[] }) {
  const { profile } = useAuth();
  const ops = can.buffet(profile?.role);
  const blank = { name: '', category: '', unit: 'حبة', precision: 0, packName: '', packSize: 0, mode: 'sale' as const, prices: [] as BufItem['prices'], alert: 0, active: true };
  const [f, setF] = useState<any>(null);
  const [price, setPrice] = useState({ id: '', from: today(), price: 0 });
  const me = { id: profile!.id, name: profile!.name };
  const save = async () => {
    try {
      const data = { ...f, prices: f.id ? f.prices : f.initialPrice ? [{ from: today(), price: Number(f.initialPrice), by: me.name }] : [] };
      delete data.initialPrice;
      delete data.stock;
      delete data.avgCost;
      await saveItem(me, data);
      toast('تم الحفظ');
      setF(null);
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  return (
    <Card>
      <div className="border-b border-line p-3">{ops && <Button onClick={() => setF(blank)}>صنف جديد</Button>}</div>
      {!items.length ? (
        <Empty>لا توجد أصناف.</Empty>
      ) : (
        <Table head={['الصنف', 'النوع', 'الوحدة', 'المخزون', 'متوسط التكلفة', 'سعر البيع', '']}>
          {items.map((i) => (
            <tr key={i.id}>
              <Td><b>{i.name}</b><div className="text-xs text-muted">{i.category}</div></Td>
              <Td>{i.mode === 'sale' ? 'للبيع' : 'مجاني/داخلي'}</Td>
              <Td>{i.unit}{i.packSize ? ` (${i.packName || 'عبوة'}=${i.packSize})` : ''}</Td>
              <Td>{num(i.stock)}{i.alert && i.stock <= i.alert ? <Badge tone="amber">منخفض</Badge> : null}</Td>
              <Td>{num(r2(i.avgCost))}</Td>
              <Td>{i.mode === 'sale' ? num(priceAt(i, today())) : '—'}</Td>
              <Td className="whitespace-nowrap">
                {ops && <Button size="sm" variant="ghost" onClick={() => setF(i)}>تعديل</Button>}
                {ops && i.mode === 'sale' && <Button size="sm" variant="ghost" onClick={() => setPrice({ id: i.id, from: today(), price: priceAt(i, today()) })}>سعر جديد</Button>}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {f && (
        <Modal title={f.id ? 'تعديل صنف' : 'صنف جديد'} onClose={() => setF(null)} footer={<Button onClick={save}>حفظ</Button>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الاسم"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="الفئة"><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
            <Field label="الوحدة الأساسية"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
            <Field label="الدقة (0 للقطع، 3 للوزن)"><Input type="number" value={f.precision} onChange={(e) => setF({ ...f, precision: Number(e.target.value) || 0 })} /></Field>
            <Field label="اسم العبوة"><Input value={f.packName || ''} onChange={(e) => setF({ ...f, packName: e.target.value })} /></Field>
            <Field label="وحدات في العبوة"><Input type="number" value={f.packSize || ''} onChange={(e) => setF({ ...f, packSize: Number(e.target.value) || 0 })} /></Field>
            <Field label="الاستخدام">
              <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
                <option value="sale">للبيع</option>
                <option value="internal">مجاني / استهلاك داخلي</option>
              </Select>
            </Field>
            <Field label="حد التنبيه"><Input type="number" value={f.alert || ''} onChange={(e) => setF({ ...f, alert: Number(e.target.value) || 0 })} /></Field>
            {!f.id && f.mode === 'sale' && <Field label="سعر البيع"><Input type="number" value={f.initialPrice || ''} onChange={(e) => setF({ ...f, initialPrice: e.target.value })} /></Field>}
          </div>
        </Modal>
      )}
      {price.id && (
        <Modal title="سعر بيع جديد بتاريخ سريان" onClose={() => setPrice({ ...price, id: '' })} footer={<Button onClick={() => addPrice(me, items.find((i) => i.id === price.id)!, price.from, price.price).then(() => { toast('حُفظ السعر'); setPrice({ ...price, id: '' }); }, (e) => toast(errorText(e), true))}>حفظ</Button>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="يسري من"><Input type="date" value={price.from} onChange={(e) => setPrice({ ...price, from: e.target.value })} /></Field>
            <Field label="السعر"><Input type="number" value={price.price || ''} onChange={(e) => setPrice({ ...price, price: Number(e.target.value) || 0 })} /></Field>
          </div>
          <p className="mt-2 text-xs text-muted">إذا تغير السعر وسط فترة جرد دون تسجيل المبيعات، يطلب الجرد توزيع الكمية بين السعرين أو إجراء جرد مرحلي.</p>
        </Modal>
      )}
    </Card>
  );
}

function Purchases({ items, state }: { items: BufItem[]; state: BufState }) {
  const { profile } = useAuth();
  const ops = can.buffet(profile?.role);
  const list = useCollection<BufPurchase>('buf_purchases');
  const [f, setF] = useState<{ date: string; supplier: string; invoiceNo: string; funding: 'cash' | 'academy'; lines: (PurchaseLine & { packs?: number })[]; file?: File } | null>(null);
  const [busy, setBusy] = useState(false);
  const [op] = useState(opId);
  const newLine = (): PurchaseLine => ({ itemId: '', name: '', qty: 0, totalCost: 0, unitCost: 0 });
  const save = async () => {
    if (!f) return;
    setBusy(true);
    try {
      const lines = f.lines.filter((l) => l.itemId).map((l) => ({ ...l, unitCost: l.qty ? r2(l.totalCost / l.qty) : 0 }));
      const att = f.file ? await compressImage(f.file) : undefined;
      await addPurchase({ id: profile!.id, name: profile!.name }, { date: f.date, supplier: f.supplier || undefined, invoiceNo: f.invoiceNo || undefined, funding: f.funding, lines }, att, op);
      toast('سُجل الشراء (قيد معلق للمحاسب)');
      setF(null);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const total = f ? r2(f.lines.reduce((a, l) => a + (l.totalCost || 0), 0)) : 0;
  return (
    <Card>
      <div className="border-b border-line p-3">{ops && <Button onClick={() => setF({ date: today(), supplier: '', invoiceNo: '', funding: state.cash > 0 ? 'cash' : 'academy', lines: [newLine()] })}>شراء جديد</Button>}</div>
      {!list.data.length ? (
        <Empty>لا توجد مشتريات.</Empty>
      ) : (
        <Table head={['التاريخ', 'الفاتورة', 'الأصناف', 'الإجمالي', 'الدفع']}>
          {[...list.data].sort((a, b) => b.date.localeCompare(a.date)).map((p) => (
            <tr key={p.id}>
              <Td>{fmtDate(p.date)}</Td>
              <Td>{p.invoiceNo || '—'}{p.supplier ? ` · ${p.supplier}` : ''}{p.attachmentId && <Badge>مرفق</Badge>}</Td>
              <Td className="text-xs">{p.lines.map((l) => `${l.name} ${num(l.qty)} (${num(l.unitCost)}/وحدة)`).join('، ')}</Td>
              <Td>{num(p.total)}</Td>
              <Td>{p.funding === 'cash' ? 'نقد البوفيه' : <Badge tone="amber">دفعته الأكاديمية</Badge>}</Td>
            </tr>
          ))}
        </Table>
      )}
      {f && (
        <Modal title="شراء للبوفيه" wide onClose={() => setF(null)} footer={<Button onClick={save} busy={busy}>حفظ ({num(total)})</Button>}>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="التاريخ"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <Field label="المورد (اختياري)"><Input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
            <Field label="رقم الفاتورة"><Input value={f.invoiceNo} onChange={(e) => setF({ ...f, invoiceNo: e.target.value })} /></Field>
            <Field label="مصدر الدفع">
              <Select value={f.funding} onChange={(e) => setF({ ...f, funding: e.target.value as 'cash' | 'academy' })}>
                <option value="cash">نقد البوفيه ({num(state.cash)})</option>
                <option value="academy">دفعته الأكاديمية (تمويل مستحق)</option>
              </Select>
            </Field>
            <Field label="صورة الفاتورة (اختياري)" className="sm:col-span-4"><Input type="file" accept="image/*" onChange={(e) => setF({ ...f, file: e.target.files?.[0] })} /></Field>
          </div>
          <div className="mt-3 space-y-2">
            {f.lines.map((l, i) => {
              const it = items.find((x) => x.id === l.itemId);
              const set = (p: Partial<PurchaseLine>) => setF({ ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, ...p } : x)) });
              return (
                <div key={i} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-5">
                  <Select value={l.itemId} onChange={(e) => { const x = items.find((y) => y.id === e.target.value); set({ itemId: e.target.value, name: x?.name || '', unitsPerPack: x?.packSize || undefined }); }}>
                    <option value="">الصنف…</option>
                    {items.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                  {it?.packSize ? (
                    <Input type="number" placeholder={`عدد ${it.packName || 'العبوات'}`} value={l.packs || ''} onChange={(e) => { const packs = Number(e.target.value) || 0; set({ packs, qty: packs * (l.unitsPerPack || it.packSize!) }); }} />
                  ) : <span />}
                  <Input type="number" placeholder={`الكمية (${it?.unit || 'وحدة'})`} value={l.qty || ''} onChange={(e) => set({ qty: Number(e.target.value) || 0 })} />
                  <Input type="number" placeholder="التكلفة الإجمالية" value={l.totalCost || ''} onChange={(e) => set({ totalCost: Number(e.target.value) || 0 })} />
                  <div className="self-center text-xs text-muted">سعر الوحدة: {l.qty ? num(r2(l.totalCost / l.qty)) : '—'}</div>
                </div>
              );
            })}
            <Button size="sm" variant="outline" onClick={() => setF({ ...f, lines: [...f.lines, newLine()] })}>إضافة صنف</Button>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function Count({ items, state }: { items: BufItem[]; state: BufState }) {
  const { profile } = useAuth();
  const drafts = useCollection<BufCount>('buf_counts', [['status', '==', 'draft']]);
  const [to, setTo] = useState(today());
  const [moves, setMoves] = useState<Awaited<ReturnType<typeof periodMoves>> | null>(null);
  const draft = drafts.data[0];
  const [actual, setActual] = useState<Record<string, string>>({});
  const [exc, setExc] = useState<Record<string, { type: ExceptionType; qty: number; reason: string }[]>>({});
  const [split, setSplit] = useState<Record<string, { price: number; qty: number }[]>>({});
  const [excess, setExcess] = useState<Record<string, string>>({});
  const [collected, setCollected] = useState('');
  const [busy, setBusy] = useState('');
  const from = state.lastCountTo;
  useEffect(() => {
    if (draft) {
      setTo(draft.to);
      const a: Record<string, string> = {};
      const e: typeof exc = {};
      const sp: typeof split = {};
      (draft.inputs as any[]).forEach((x) => {
        a[x.itemId] = x.actual === null ? '' : String(x.actual);
        e[x.itemId] = x.exceptions || [];
        if (x.priceSplit) sp[x.itemId] = x.priceSplit;
      });
      setActual(a);
      setExc(e);
      setSplit(sp);
      setExcess(draft.excessResolved || {});
      setCollected(draft.collected === null ? '' : String(draft.collected));
    }
  }, [draft?.id]);
  useEffect(() => {
    periodMoves(from, to).then(setMoves).catch((e) => toast(errorText(e), true));
  }, [from, to]);
  const active = items.filter((i) => i.active);
  const inputs: (CountLineInput & { itemId: string; changes: number })[] = useMemo(
    () =>
      !moves
        ? []
        : active.map((item) => {
            const p = moves.purchased.get(item.id) || { qty: 0, cost: 0 };
            const s = moves.sold.get(item.id) || { qty: 0, amount: 0 };
            // البداية = المخزون الحالي − مشتريات الفترة + المبيعات المسجلة في الفترة (= الفعلي في آخر جرد)
            const open = r2(item.stock - p.qty + s.qty);
            const a = actual[item.id];
            const changes = item.mode === 'sale' ? priceChangesIn(item, from || '0000', to).length : 0;
            return {
              itemId: item.id,
              item,
              open,
              purchased: p.qty,
              purchasedCost: p.cost,
              recordedQty: s.qty,
              recordedAmount: s.amount,
              actual: a === undefined || a === '' ? null : Number(a),
              exceptions: exc[item.id] || [],
              avgCost: item.avgCost,
              priceSplit: split[item.id] || null,
              price: priceAt(item, to),
              changes,
            };
          }),
    [moves, active, actual, exc, split, from, to]
  );
  const lines = inputs.map((x) => {
    const l = countLine(x);
    if (x.changes && !x.priceSplit && l.estSold > 0) l.errors.push('تغير سعر البيع داخل الفترة: وزّع الكمية بين السعرين أو أجرِ جردا مرحليا');
    return l;
  });
  const summary = countSummary(lines, collected === '' ? null : Number(collected), excess);
  const me = { id: profile!.id, name: profile!.name };
  const payload = (): BufCount => ({
    id: draft?.id || `cnt_${to}_${opId().slice(0, 6)}`,
    from: from || '',
    to,
    prevId: state.lastCountId || null,
    status: 'draft',
    inputs: inputs.map(({ item, changes, ...x }) => { void item; void changes; return x; }) as any,
    collected: collected === '' ? null : Number(collected),
    excessResolved: excess,
    by: me.name,
    updatedAt: '',
  });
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
  return (
    <div className="space-y-3">
      <Card className="flex flex-wrap items-end gap-3 p-3 text-sm">
        <div>الفترة من: <b>{from ? `بعد ${fmtDate(from)}` : 'البداية'}</b></div>
        <Field label="حتى"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        <span className="text-muted">أدخل المتبقي الفعلي لكل صنف والمحصل فقط. الخانة الفارغة ليست صفرا.</span>
      </Card>
      <Card>
        <Table head={['الصنف', 'البداية', 'المشتريات', 'مسجل', 'المتاح', 'المتبقي الفعلي', 'النقص', 'الاستثناءات', 'المقدر/المستهلك', 'القيمة']}>
          {lines.map((l, i) => {
            const x = inputs[i];
            return (
              <tr key={l.itemId} className={l.errors.length ? 'bg-amber-50/50' : ''}>
                <Td><b>{l.name}</b><div className="text-xs text-muted">{l.unit} · {l.mode === 'sale' ? `بيع ${num(x.price)}` : 'مجاني'}</div></Td>
                <Td>{num(l.open)}</Td>
                <Td>{num(l.purchased)}</Td>
                <Td>{num(l.recordedQty)}</Td>
                <Td>{num(l.available)}</Td>
                <Td><Input data-item={l.itemId} className="w-24" type="number" min={0} step={x.item.precision ? 0.001 : 1} value={actual[l.itemId] ?? ''} onChange={(e) => setActual({ ...actual, [l.itemId]: e.target.value })} /></Td>
                <Td>{l.excess ? <span className="text-emerald-700">زيادة {num(l.excess)}</span> : num(l.shortage)}</Td>
                <Td className="min-w-[14rem]">
                  {(exc[l.itemId] || []).map((e, j) => (
                    <div key={j} className="mb-1 flex gap-1">
                      <Select className="w-24" value={e.type} onChange={(ev) => setExc({ ...exc, [l.itemId]: exc[l.itemId].map((y, k) => (k === j ? { ...y, type: ev.target.value as ExceptionType } : y)) })}>
                        {Object.entries(EXCEPTION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </Select>
                      <Input className="w-16" type="number" value={e.qty || ''} onChange={(ev) => setExc({ ...exc, [l.itemId]: exc[l.itemId].map((y, k) => (k === j ? { ...y, qty: Number(ev.target.value) || 0 } : y)) })} />
                      <Input placeholder="السبب" value={e.reason} onChange={(ev) => setExc({ ...exc, [l.itemId]: exc[l.itemId].map((y, k) => (k === j ? { ...y, reason: ev.target.value } : y)) })} />
                    </div>
                  ))}
                  <button className="text-xs font-bold text-brand" onClick={() => setExc({ ...exc, [l.itemId]: [...(exc[l.itemId] || []), { type: 'damage', qty: 0, reason: '' }] })}>+ استثناء</button>
                  {x.changes > 0 && l.mode === 'sale' && (
                    <div className="mt-1 text-xs">
                      توزيع بين الأسعار:
                      {[priceAt(x.item, from || '0000'), ...priceChangesIn(x.item, from || '0000', to).map((p) => p.price)].map((pr, k) => (
                        <label key={k} className="mr-1">{num(pr)}: <Input className="inline w-14" type="number" value={(split[l.itemId] || [])[k]?.qty ?? ''} onChange={(e) => { const arr = [...(split[l.itemId] || [])]; arr[k] = { price: pr, qty: Number(e.target.value) || 0 }; setSplit({ ...split, [l.itemId]: arr.map((y, n) => y || { price: n, qty: 0 }) }); }} /></label>
                      ))}
                    </div>
                  )}
                  {l.excess > 0 && <Input className="mt-1" placeholder="سبب الزيادة (للتحقق)" value={excess[l.itemId] || ''} onChange={(e) => setExcess({ ...excess, [l.itemId]: e.target.value })} />}
                  {l.errors.map((e) => <div key={e} className="text-xs text-red-700">{e}</div>)}
                </Td>
                <Td>{l.mode === 'sale' ? `${num(l.estSold)} = ${num(l.salesValue)}` : `${num(l.consumed)} (تكلفة ${num(l.costConsumed)})`}</Td>
                <Td>{num(l.remainingValue)}</Td>
              </tr>
            );
          })}
        </Table>
      </Card>
      <Card className="grid gap-3 p-4 text-sm sm:grid-cols-3">
        <Field label="إجمالي المحصّل للفترة"><Input data-testid="collected" type="number" min={0} value={collected} onChange={(e) => setCollected(e.target.value)} /></Field>
        <div className="space-y-1 sm:col-span-2">
          <div>المتوقع: <b>{num(summary.expected)}</b> (تقديري {num(summary.inferred)} + مسجل {num(summary.recorded)})</div>
          <div>الفرق: <b className={summary.diff < 0 ? 'text-red-700' : summary.diff > 0 ? 'text-emerald-700' : ''}>{summary.diff < 0 ? `عجز ${num(-summary.diff)}` : summary.diff > 0 ? `زيادة ${num(summary.diff)}` : 'لا فرق'}</b></div>
          <div>تكلفة المباع {num(summary.costSold)} · المستهلك {num(summary.costConsumed)} · الهالك والتالف {num(summary.costWaste)} · الضيافة {num(summary.costHospitality)}</div>
          <div>مجمل الربح {num(summary.grossProfit)} · قيمة المتبقي {num(summary.remainingValue)} · يدخل صندوق البوفيه {num(summary.cashIn)}</div>
        </div>
        {summary.errors.length > 0 && <div className="text-xs text-red-700 sm:col-span-3">{summary.errors.length} ملاحظة يجب معالجتها قبل التأكيد.</div>}
        <div className="flex gap-2 sm:col-span-3">
          <Button variant="outline" busy={busy === 'draft'} onClick={() => run('draft', () => saveCountDraft(me, payload()), 'حُفظت المسودة')}>حفظ مسودة</Button>
          <Button busy={busy === 'confirm'} onClick={() => window.confirm('تأكيد الجرد وإقفال الفترة؟') && run('confirm', () => confirmCount(me, payload(), summary), 'اعتُمد الجرد وأُنشئ قيد التسوية للمحاسب')}>تأكيد الجرد</Button>
        </div>
      </Card>
    </div>
  );
}

function Settlements() {
  const counts = useCollection<BufCount>('buf_counts', [['status', '==', 'confirmed']]);
  return (
    <Card>
      {!counts.data.length ? (
        <Empty>لا توجد تسويات معتمدة.</Empty>
      ) : (
        <Table head={['الفترة', 'المتوقع', 'المحصل', 'الفرق', 'تكلفة المباع', 'الهالك', 'اعتمده']}>
          {[...counts.data].sort((a, b) => b.to.localeCompare(a.to)).map((c) => (
            <tr key={c.id}>
              <Td>{c.from ? `${fmtDate(c.from)} ←` : ''} {fmtDate(c.to)}</Td>
              <Td>{num(c.summary?.expected)}</Td>
              <Td>{num(c.summary?.collected)}</Td>
              <Td className={(c.summary?.diff || 0) < 0 ? 'text-red-700' : ''}>{num(c.summary?.diff)}</Td>
              <Td>{num(c.summary?.costSold)}</Td>
              <Td>{num(c.summary?.costWaste)}</Td>
              <Td className="text-xs">{c.confirmedBy} · {fmtDate(c.confirmedAt)}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Box({ state, items }: { state: BufState; items: BufItem[] }) {
  const { profile } = useAuth();
  const ops = can.buffet(profile?.role);
  const manager = can.incubatorAdmin(profile?.role);
  const moves = useCollection<BufMove>('buf_moves');
  const [f, setF] = useState({ kind: 'repay' as 'custody' | 'repay' | 'waive', amount: 0, reason: '' });
  const [op, setOp] = useState(opId);
  const [busy, setBusy] = useState(false);
  const [sale, setSale] = useState({ itemId: '', qty: 0 });
  const [saleOp, setSaleOp] = useState(opId);
  const saleItem = items.find((i) => i.id === sale.itemId);
  const LABEL: Record<string, string> = { purchase_cash: 'شراء من نقد البوفيه', purchase_funded: 'شراء دفعته الأكاديمية', collect: 'تحصيل', custody: 'عهدة من صندوق عام', repay: 'سداد تمويل', waive: 'تسوية تمويل', sale: 'بيع مسجل', correction: 'تصحيح' };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="النقد" value={num(state.cash)} />
        <Stat label="التمويل المستحق" value={num(state.funding)} />
        <Stat label="صافي النشاط" value={num(netActivity(state))} />
      </div>
      {ops && (
        <Card className="grid gap-3 p-3 sm:grid-cols-4">
          <Field label="الحركة">
            <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as typeof f.kind })}>
              <option value="repay">سداد تمويل للأكاديمية</option>
              <option value="custody">عهدة من صندوق عام</option>
              {manager && <option value="waive">تسوية تمويل (قرار الإدارة)</option>}
            </Select>
          </Field>
          <Field label="المبلغ"><Input type="number" value={f.amount || ''} onChange={(e) => setF({ ...f, amount: Number(e.target.value) || 0 })} /></Field>
          <Field label="البيان"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="flex items-end">
            <Button busy={busy} onClick={async () => { setBusy(true); try { await boxMove({ id: profile!.id, name: profile!.name }, f.kind, f.amount, f.reason, op); toast('سُجلت الحركة (قيود معلقة للمحاسب)'); setOp(opId()); setF({ ...f, amount: 0, reason: '' }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } }}>تسجيل</Button>
          </div>
        </Card>
      )}
      {ops && (
        <Card className="grid gap-3 p-3 sm:grid-cols-4">
          <Field label="بيع مسجل (اختياري)">
            <Select value={sale.itemId} onChange={(e) => setSale({ ...sale, itemId: e.target.value })}>
              <option value="">الصنف…</option>
              {items.filter((i) => i.active && i.mode === 'sale').map((i) => <option key={i.id} value={i.id}>{i.name} ({num(i.stock)})</option>)}
            </Select>
          </Field>
          <Field label="الكمية"><Input type="number" value={sale.qty || ''} onChange={(e) => setSale({ ...sale, qty: Number(e.target.value) || 0 })} /></Field>
          <div className="self-end text-sm">المبلغ: <b>{saleItem ? num(r2(sale.qty * priceAt(saleItem, today()))) : '—'}</b></div>
          <div className="flex items-end">
            <Button variant="outline" disabled={!saleItem || !sale.qty} onClick={() => saleItem && recordSale({ id: profile!.id, name: profile!.name }, saleItem, sale.qty, r2(sale.qty * priceAt(saleItem, today())), saleOp).then(() => { toast('سُجل البيع'); setSaleOp(opId()); setSale({ itemId: '', qty: 0 }); }, (e) => toast(errorText(e), true))}>تسجيل البيع</Button>
          </div>
        </Card>
      )}
      <Card>
        <Table head={['التاريخ', 'الحركة', 'المبلغ', 'النقد بعد', 'التمويل بعد', 'بواسطة']}>
          {[...moves.data].sort((a, b) => b.at.localeCompare(a.at)).map((m) => (
            <tr key={m.id}>
              <Td>{fmtDate(m.at)}</Td>
              <Td>{LABEL[m.kind] || m.kind}{m.reason ? <div className="text-xs text-muted">{m.reason}</div> : null}</Td>
              <Td>{num(m.amount)}</Td>
              <Td>{num(m.after?.cash)}</Td>
              <Td>{num(m.after?.funding)}</Td>
              <Td className="text-xs">{m.by}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

function Reports({ items, state }: { items: BufItem[]; state: BufState }) {
  const settings = useSettings();
  const counts = useCollection<BufCount>('buf_counts', [['status', '==', 'confirmed']]);
  const [from, setFrom] = useState(today().slice(0, 8) + '01');
  const [to, setTo] = useState(today());
  const inRange = counts.data.filter((c) => c.to >= from && c.to <= to);
  const s = (f: (c: BufCount) => number) => r2(inRange.reduce((a, c) => a + f(c), 0));
  const rep = (): Report => ({
    title: `تقرير البوفيه ${from} - ${to}`,
    info: [
      ['المبيعات المتوقعة', num(s((c) => c.summary?.expected || 0))],
      ['المحصل', num(s((c) => c.summary?.collected || 0))],
      ['فروق التحصيل', num(s((c) => c.summary?.diff || 0))],
      ['تكلفة المباع', num(s((c) => c.summary?.costSold || 0))],
      ['مجمل الربح', num(s((c) => c.summary?.grossProfit || 0))],
      ['المستهلك المجاني', num(s((c) => c.summary?.costConsumed || 0))],
      ['الهالك والتالف والفقد', num(s((c) => c.summary?.costWaste || 0))],
      ['الضيافة', num(s((c) => c.summary?.costHospitality || 0))],
      ['نقد البوفيه الآن', num(state.cash)],
      ['التمويل غير المسدد', num(state.funding)],
      ['صافي النشاط', num(netActivity(state))],
    ],
    headers: ['الصنف', 'الوحدة', 'المخزون', 'متوسط التكلفة', 'قيمة المخزون', 'سعر البيع'],
    rows: items.map((i) => [i.name, i.unit, i.stock, r2(i.avgCost), r2(i.stock * i.avgCost), i.mode === 'sale' ? priceAt(i, to) : '—']),
    totals: ['الإجمالي', '', '', '', r2(items.reduce((a, i) => a + i.stock * i.avgCost, 0)), ''],
    filename: `تقرير_البوفيه_${from}_${to}`,
  });
  const r = rep();
  return (
    <div className="space-y-3">
      <Card className="flex flex-wrap items-end gap-3 p-3">
        <Field label="من"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="إلى"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button variant="outline" onClick={() => exportPdf(r, settings)}>PDF</Button>
        <Button variant="outline" onClick={() => exportExcel(r, settings)}>Excel</Button>
      </Card>
      <Card className="grid gap-2 p-4 text-sm sm:grid-cols-3">
        {r.info!.map(([k, v]) => <div key={k}>{k}: <b>{v}</b></div>)}
      </Card>
      <Card>
        <Table head={r.headers}>
          {r.rows.map((x, i) => <tr key={i}>{x.map((v, j) => <Td key={j}>{typeof v === 'number' ? num(v) : v}</Td>)}</tr>)}
        </Table>
      </Card>
    </div>
  );
}
