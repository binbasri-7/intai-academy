import { useEffect, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useCollection } from '../../lib/store';
import { can } from '../../lib/roles';
import { saveCurrency, seedCurrencies } from '../../lib/finApi';
import { BASE_CURRENCY, DEFAULT_CURRENCIES, allCurrencies, rateOf, rateText, type CurrencyDef } from '../../lib/currency';
import { fmtDate, num, today } from '../../lib/format';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Table, Td, errorText, toast } from '../../ui';

export default function Currencies() {
  const { profile } = useAuth();
  const write = can.postEntries(profile?.role);
  const q = useCollection<CurrencyDef>('currencies');
  const [rateFor, setRateFor] = useState<CurrencyDef | null>(null);
  const [edit, setEdit] = useState<CurrencyDef | 'new' | null>(null);

  // أول دخول: إنشاء العملات الثلاث الرئيسية
  useEffect(() => {
    if (write && !q.loading && !q.error && q.data.length === 0) seedCurrencies(DEFAULT_CURRENCIES).catch(() => {});
  }, [write, q.loading, q.data.length, q.error]);

  const list = allCurrencies();
  const mainCount = list.filter((c) => c.main).length;

  return (
    <>
      <PageHeader
        title="دليل العملات"
        subtitle="العملة الأساسية: الريال السعودي. كل مبلغ يُسجل بعملته ومعادله بالسعودي بسعر يوم تسجيله."
        actions={write && <Button onClick={() => setEdit('new')}>إضافة عملة</Button>}
      />
      <Card>
        {q.loading ? (
          <Empty>جار التحميل…</Empty>
        ) : (
          <Table head={['العملة', 'الرمز', 'السعر الحالي', 'ساري من', 'الحالة', '']}>
            {list.map((c) => {
              const last = [...(c.rates || [])].sort((a, b) => b.from.localeCompare(a.from))[0];
              return (
                <tr key={c.code}>
                  <Td>
                    <div className="font-bold">{c.name}</div>
                    <div className="ltr text-right text-xs text-muted">{c.code}</div>
                  </Td>
                  <Td>{c.symbol}</Td>
                  <Td className="font-bold">{rateText(c.code)}</Td>
                  <Td className="text-sm text-muted">{c.base ? '—' : last && last.from > '2000-01-01' ? fmtDate(last.from) : 'الافتراضي'}</Td>
                  <Td>
                    {c.base && <Badge tone="blue">أساسية</Badge>} {c.main && <Badge tone="green">رئيسية</Badge>} {!c.active && <Badge>موقوفة</Badge>}
                  </Td>
                  <Td className="whitespace-nowrap text-left">
                    {write && !c.base && <Button size="sm" onClick={() => setRateFor(c)}>تحديث السعر</Button>}
                    {write && <Button size="sm" variant="ghost" onClick={() => setEdit(c)}>تعديل</Button>}
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      <p className="mt-3 text-sm text-muted">
        تغيير السعر يسري من تاريخه على القيود الجديدة فقط؛ القيود السابقة تحتفظ بمعادلها وقت تسجيلها. العملات الرئيسية: {mainCount} من 3.
      </p>

      {list.filter((c) => !c.base && (c.rates || []).length > 1).length > 0 && (
        <Card className="mt-6">
          <div className="border-b border-line p-4 font-extrabold">سجل الأسعار</div>
          <Table head={['العملة', 'ساري من', 'قيمة الوحدة بالسعودي', 'بالمقابل']}>
            {list
              .filter((c) => !c.base)
              .flatMap((c) =>
                [...(c.rates || [])]
                  .filter((r) => r.from > '2000-01-01')
                  .sort((a, b) => b.from.localeCompare(a.from))
                  .map((r) => (
                    <tr key={c.code + r.from}>
                      <Td>{c.name}</Td>
                      <Td>{fmtDate(r.from)}</Td>
                      <Td className="ltr text-right">{num(r.rate)}</Td>
                      <Td className="text-sm">{r.rate < 1 ? `1 ر.س = ${num(1 / r.rate)} ${c.symbol}` : `1 ${c.symbol} = ${num(r.rate)} ر.س`}</Td>
                    </tr>
                  ))
              )}
          </Table>
        </Card>
      )}
      {rateFor && <RateForm c={rateFor} onClose={() => setRateFor(null)} />}
      {edit && <CurrencyForm c={edit === 'new' ? null : edit} mainCount={mainCount} onClose={() => setEdit(null)} />}
    </>
  );
}

function RateForm({ c, onClose }: { c: CurrencyDef; onClose: () => void }) {
  const cur = rateOf(c.code);
  // العملات الأضعف من الريال تُكتب "1 ر.س = X"، والأقوى "1 العملة = X ر.س"
  const [mode, setMode] = useState<'perBase' | 'perUnit'>(cur < 1 ? 'perBase' : 'perUnit');
  const [value, setValue] = useState(cur < 1 ? Math.round((1 / cur) * 100) / 100 : cur);
  const [from, setFrom] = useState(today());
  const [busy, setBusy] = useState(false);
  const rate = mode === 'perBase' ? (value > 0 ? 1 / value : 0) : value;
  const submit = async () => {
    if (!(rate > 0)) return toast('اكتب سعرا صحيحا', true);
    setBusy(true);
    try {
      const rates = [...(c.rates || []).filter((r) => r.from !== from), { from, rate }];
      await saveCurrency({ ...c, id: c.id || c.code, rates });
      toast('تم تحديث السعر');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`سعر ${c.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ السعر</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="طريقة الكتابة">
          <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="perBase">1 ريال سعودي = كم {c.name}</option>
            <option value="perUnit">1 {c.name} = كم ريال سعودي</option>
          </Select>
        </Field>
        <Field label={mode === 'perBase' ? `كم ${c.symbol} مقابل 1 ر.س` : `كم ر.س مقابل 1 ${c.symbol}`}>
          <Input type="number" step="any" min={0} value={value} onChange={(e) => setValue(Number(e.target.value))} />
        </Field>
        <Field label="يسري من تاريخ">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <div className="flex items-end text-sm text-muted">السعر الحالي: {rateText(c.code)}</div>
      </div>
    </Modal>
  );
}

function CurrencyForm({ c, mainCount, onClose }: { c: CurrencyDef | null; mainCount: number; onClose: () => void }) {
  const [f, setF] = useState<CurrencyDef>(
    c || { id: '', code: '', name: '', symbol: '', sub: '', active: true, main: false, order: 10, rates: [{ from: today(), rate: 1 }] }
  );
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const code = f.code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return toast('رمز العملة 3 أحرف إنجليزية (مثل EUR)', true);
    if (!f.name.trim() || !f.symbol.trim()) return toast('اكتب الاسم والرمز', true);
    if (!c && allCurrencies().some((x) => x.code === code)) return toast('العملة موجودة', true);
    if (f.main && !c?.main && mainCount >= 3) return toast('العملات الرئيسية ثلاث فقط', true);
    setBusy(true);
    try {
      await saveCurrency({ ...f, id: code, code, name: f.name.trim(), symbol: f.symbol.trim(), base: code === BASE_CURRENCY || undefined });
      toast('تم الحفظ');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={c ? `تعديل ${c.name}` : 'عملة جديدة'}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="رمز العملة الدولي">
          <Input className="ltr" value={f.code} disabled={!!c} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="EUR" />
        </Field>
        <Field label="الاسم">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="يورو" />
        </Field>
        <Field label="الرمز المختصر">
          <Input value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })} placeholder="€" />
        </Field>
        <Field label="اسم الكسر (للمبلغ كتابة)">
          <Input value={f.sub} onChange={(e) => setF({ ...f, sub: e.target.value })} placeholder="سنت" />
        </Field>
        {!c && (
          <Field label="قيمة الوحدة بالريال السعودي" hint="يمكن تحديثه لاحقا من تحديث السعر">
            <Input type="number" step="any" value={f.rates[0]?.rate || 0} onChange={(e) => setF({ ...f, rates: [{ from: today(), rate: Number(e.target.value) }] })} />
          </Field>
        )}
        <Field label="الترتيب">
          <Input type="number" value={f.order} onChange={(e) => setF({ ...f, order: Number(e.target.value) })} />
        </Field>
        {!f.base && (
          <>
            <Field label="عملة رئيسية؟">
              <Select value={f.main ? '1' : '0'} onChange={(e) => setF({ ...f, main: e.target.value === '1' })}>
                <option value="0">لا</option>
                <option value="1">نعم</option>
              </Select>
            </Field>
            <Field label="الحالة">
              <Select value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}>
                <option value="1">مفعلة</option>
                <option value="0">موقوفة</option>
              </Select>
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
