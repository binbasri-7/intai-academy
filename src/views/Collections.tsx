import { useMemo, useState } from 'react';
import { go, useSettings } from '../lib/hooks';
import { useReceivables, DUE_KIND, type Due } from '../lib/receivables';
import { CURRENCY_LABEL, fmtDate, money, normalize, num, reminderMessage, waLink } from '../lib/format';
import { exportExcel, exportPdf, type Report } from '../lib/exporter';
import { Badge, Button, Card, Empty, Input, Select, Table, Td } from '../ui';
import type { FinCurrency } from '../lib/types';

/** زر واتساب يفتح محادثة خاصة برسالة تذكير جاهزة */
export function RemindButton({ name, phone, amount, currency, reason, size = 'sm' }: { name: string; phone?: string; amount: number; currency: FinCurrency; reason: string; size?: 'sm' | 'md' }) {
  const settings = useSettings();
  if (!phone) return <span className="text-xs text-muted">لا يوجد رقم</span>;
  return (
    <a
      target="_blank"
      rel="noreferrer"
      href={waLink(phone, reminderMessage(settings.reminderText, name, money(amount, currency), reason))}
      className={`inline-flex items-center rounded-lg bg-emerald-600 font-bold text-white hover:bg-emerald-700 ${size === 'sm' ? 'h-8 px-3 text-sm' : 'h-10 px-4'}`}
    >
      تذكير واتساب
    </a>
  );
}

/** قائمة المطلوب تحصيله (لمن عليهم مبالغ) مع الأسماء والأرقام وزر التذكير */
export default function Collections({ limit, title = 'المطلوب تحصيله', withFees = true }: { limit?: number; title?: string; withFees?: boolean }) {
  const settings = useSettings();
  const { list, totals, loading } = useReceivables(true, withFees);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [all, setAll] = useState(false);
  const shown = useMemo(() => {
    const n = normalize(q);
    return list.filter((d) => (!kind || d.kind === kind) && (!n || normalize(`${d.name} ${d.reason}`).includes(n) || (d.phone || '').includes(q.trim())));
  }, [list, q, kind]);
  const visible = limit && !all ? shown.slice(0, limit) : shown;

  const report = (): Report => ({
    title: 'كشف المطلوب تحصيله',
    info: [['الإجمالي', Object.entries(totals).map(([c, v]) => money(v, c as FinCurrency)).join(' + ') || '0']],
    headers: ['م', 'الاسم', 'الجوال', 'النوع', 'المقابل', 'المبلغ', 'العملة'],
    rows: shown.map((d: Due, i) => [i + 1, d.name, d.phone || '', DUE_KIND[d.kind], d.reason, d.amount, CURRENCY_LABEL[d.currency]]),
    filename: 'المطلوب_تحصيله',
  });

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
        <div>
          <div className="font-extrabold">{title} ({list.length})</div>
          <div className="text-sm text-muted">{Object.entries(totals).map(([c, v]) => money(v, c as FinCurrency)).join(' + ') || 'لا يوجد'}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input className="h-8 w-40 text-sm" placeholder="بحث" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select className="h-8 w-32 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">الكل</option>
            {Object.entries(DUE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Button size="sm" variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
          <Button size="sm" variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
        </div>
      </div>
      {loading ? (
        <Empty>جار التحميل…</Empty>
      ) : visible.length === 0 ? (
        <Empty>لا توجد مبالغ مطلوب تحصيلها.</Empty>
      ) : (
        <Table head={['الاسم', 'الجوال', 'المقابل', 'المبلغ', '']}>
          {visible.map((d) => (
            <tr key={d.key}>
              <Td>
                <button className="font-bold hover:text-brand" onClick={() => go(d.link)}>{d.name}</button>
                <div><Badge>{DUE_KIND[d.kind]}</Badge>{d.date && <span className="mr-2 text-xs text-muted">{fmtDate(d.date)}</span>}</div>
              </Td>
              <Td className="ltr whitespace-nowrap text-right">{d.phone || '—'}</Td>
              <Td className="max-w-[16rem] text-sm">{d.reason}</Td>
              <Td className="whitespace-nowrap font-bold text-amber-700">
                <span className="ltr">{num(d.amount)}</span> {CURRENCY_LABEL[d.currency]}
              </Td>
              <Td className="text-left">
                <RemindButton name={d.name} phone={d.phone} amount={d.amount} currency={d.currency} reason={d.reason} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {limit && shown.length > limit && (
        <button className="w-full border-t border-line py-2 text-sm font-bold text-brand" onClick={() => setAll((v) => !v)}>
          {all ? 'عرض أقل' : `عرض الكل (${shown.length})`}
        </button>
      )}
    </Card>
  );
}
