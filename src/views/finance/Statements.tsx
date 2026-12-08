import { useEffect, useMemo, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useSettings } from '../../lib/hooks';
import { accountMoves, balanceSheet, incomeStatement, trialBalance, type Line } from '../../lib/statements';
import { fmtDate, num, today } from '../../lib/format';
import { exportExcel, exportPdf, type Report } from '../../lib/exporter';
import type { FinEntry } from '../../lib/types';
import type { useFinAccounts } from '../../lib/finHooks';
import { Badge, Button, Card, Empty, Field, Input, Select, Table, Td, cx, errorText, toast } from '../../ui';

type Accs = ReturnType<typeof useFinAccounts>;
type Kind = 'tb' | 'is' | 'bs';

const KINDS: { key: Kind; label: string }[] = [
  { key: 'tb', label: 'ميزان المراجعة' },
  { key: 'is', label: 'قائمة الدخل' },
  { key: 'bs', label: 'قائمة المركز المالي' },
];

const LEVELS = [
  { v: 0, label: 'تفصيلي (كل الحسابات الفرعية)' },
  { v: 2, label: 'المستوى 2 (مجمع)' },
  { v: 3, label: 'المستوى 3' },
  { v: 4, label: 'المستوى 4' },
];

const n0 = (v: number) => (Math.abs(v) > 0.004 ? num(v) : '');

export default function Statements({ accounts }: { accounts: Accs }) {
  const settings = useSettings();
  const year = today().slice(0, 4);
  const [kind, setKind] = useState<Kind>('tb');
  const [from, setFrom] = useState(`${year}-01-01`);
  const [to, setTo] = useState(today());
  const [level, setLevel] = useState(0);
  const [entries, setEntries] = useState<FinEntry[] | null>(null);
  const [loadedTo, setLoadedTo] = useState('');
  const [busy, setBusy] = useState(false);

  // تُقرأ القيود حتى نهاية شهر "إلى" مرة واحدة عند الطلب (لا اشتراك دائم)
  const load = async () => {
    setBusy(true);
    try {
      const s = await getDocs(query(collection(db, 'fin_entries'), where('month', '<=', to.slice(0, 7))));
      setEntries(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) })));
      setLoadedTo(to.slice(0, 7));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!entries || to.slice(0, 7) > loadedTo) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to]);

  const moves = useMemo(() => (entries ? accountMoves(entries, kind === 'bs' ? '0000-01-01' : from, to) : null), [entries, from, to, kind]);
  const tb = useMemo(() => (moves ? trialBalance(moves, accounts.list, level, accounts.names) : null), [moves, accounts.list, level, accounts.names]);
  const is = useMemo(() => (moves ? incomeStatement(moves, accounts.list, level, accounts.names) : null), [moves, accounts.list, level, accounts.names]);
  const bs = useMemo(() => (moves ? balanceSheet(moves, accounts.list, level, accounts.names) : null), [moves, accounts.list, level, accounts.names]);
  const drafts = entries?.filter((e) => e.status === 'draft' && e.date <= to).length || 0;
  const period = `من ${fmtDate(from)} إلى ${fmtDate(to)}`;
  const info: [string, string][] = [
    ['العملة', 'الريال السعودي (المعادل بسعر يوم كل قيد)'],
    [kind === 'bs' ? 'كما في' : 'الفترة', kind === 'bs' ? fmtDate(to) : period],
    ['المستوى', LEVELS.find((l) => l.v === level)!.label],
  ];

  const report = (): Report | null => {
    if (kind === 'tb' && tb)
      return {
        title: 'ميزان المراجعة',
        info,
        headers: ['م', 'الحساب', 'رقم الحساب', 'رصيد أول المدة مدين', 'رصيد أول المدة دائن', 'حركة الفترة مدين', 'حركة الفترة دائن', 'الرصيد مدين', 'الرصيد دائن'],
        rows: tb.rows.map((r, i) => [i + 1, r.name, r.id, r.openD, r.openC, r.debit, r.credit, r.closeD, r.closeC]),
        totals: ['', 'الإجمالي', '', tb.totals.openD, tb.totals.openC, tb.totals.debit, tb.totals.credit, tb.totals.closeD, tb.totals.closeC],
        orientation: 'landscape',
        filename: `ميزان_المراجعة_${to}`,
      };
    if (kind === 'is' && is)
      return {
        title: 'قائمة الدخل',
        info,
        headers: ['م', 'البند', 'رقم الحساب', 'المبلغ ر.س'],
        rows: [
          ['', 'الإيرادات', '', ''],
          ...is.revenues.map((l, i) => [i + 1, l.name, l.id, l.amount]),
          ['', 'إجمالي الإيرادات', '', is.totalRevenue],
          ['', 'المصروفات', '', ''],
          ...is.expenses.map((l, i) => [i + 1, l.name, l.id, l.amount]),
          ['', 'إجمالي المصروفات', '', is.totalExpense],
        ],
        totals: ['', is.net >= 0 ? 'صافي الربح' : 'صافي الخسارة', '', is.net],
        filename: `قائمة_الدخل_${from}_${to}`,
      };
    if (kind === 'bs' && bs)
      return {
        title: 'قائمة المركز المالي',
        info,
        headers: ['م', 'البند', 'رقم الحساب', 'المبلغ ر.س'],
        rows: [
          ['', 'الأصول', '', ''],
          ...bs.assets.map((l, i) => [i + 1, l.name, l.id, l.amount]),
          ['', 'إجمالي الأصول', '', bs.totalAssets],
          ['', 'الخصوم', '', ''],
          ...bs.liabilities.map((l, i) => [i + 1, l.name, l.id, l.amount]),
          ['', 'إجمالي الخصوم', '', bs.totalLiab],
          ['', 'حقوق الملكية', '', ''],
          ...bs.equity.map((l, i) => [i + 1, l.name, l.id, l.amount]),
          ['', 'صافي الربح (الخسارة) المتراكم', '', bs.profit],
          ['', 'إجمالي حقوق الملكية', '', Math.round((bs.totalEquity + bs.profit) * 100) / 100],
        ],
        totals: ['', 'إجمالي الخصوم وحقوق الملكية', '', bs.totalLE],
        filename: `المركز_المالي_${to}`,
      };
    return null;
  };

  const exp = (fn: typeof exportPdf) => {
    const r = report();
    if (r) fn(r, settings).catch((e) => toast(errorText(e), true));
  };

  const section = (title: string, lines: Line[], total: number, totalLabel: string, tone = '') => (
    <>
      <tr className="bg-paper/60">
        <Td className="font-extrabold">{title}</Td>
        <Td />
        <Td />
      </tr>
      {lines.map((l) => (
        <tr key={title + l.id}>
          <Td className="pr-6">{l.name}</Td>
          <Td className="text-sm text-muted">{l.id}</Td>
          <Td className={cx('ltr text-right', l.amount < 0 && 'text-red-700')}>{num(l.amount)}</Td>
        </tr>
      ))}
      <tr>
        <Td className="font-bold">{totalLabel}</Td>
        <Td />
        <Td className={cx('ltr text-right font-extrabold', tone)}>{num(total)}</Td>
      </tr>
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <button
            key={k.key}
            onClick={() => setKind(k.key)}
            className={cx('rounded-lg border px-4 py-2 text-sm font-bold', kind === k.key ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-2 hover:border-ink')}
          >
            {k.label}
          </button>
        ))}
      </div>

      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-5">
          {kind !== 'bs' && (
            <Field label="من">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
          )}
          <Field label={kind === 'bs' ? 'كما في تاريخ' : 'إلى'}>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="المستوى">
            <Select value={level} onChange={(e) => setLevel(Number(e.target.value))}>
              {LEVELS.map((l) => <option key={l.v} value={l.v}>{l.label}</option>)}
            </Select>
          </Field>
          <div className={cx('flex items-end gap-2', kind === 'bs' ? 'sm:col-span-3' : 'sm:col-span-2')}>
            <Button variant="outline" size="sm" onClick={() => (setFrom(`${year}-01-01`), setTo(today()))}>هذه السنة</Button>
            <Button variant="outline" size="sm" onClick={() => (setFrom(`${today().slice(0, 7)}-01`), setTo(today()))}>هذا الشهر</Button>
            <Button variant="ghost" size="sm" onClick={load} busy={busy}>تحديث</Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
          <span>بالمعادل السعودي، من القيود المعتمدة فقط{drafts ? ` (${drafts} قيد بانتظار التثبيت غير محسوب)` : ''}.</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => exp(exportPdf)} disabled={!moves}>PDF</Button>
            <Button variant="outline" size="sm" onClick={() => exp(exportExcel)} disabled={!moves}>Excel</Button>
          </div>
        </div>
      </Card>

      {!moves ? (
        <Card><Empty>{busy ? 'جار تحميل القيود…' : 'لا توجد بيانات.'}</Empty></Card>
      ) : kind === 'tb' && tb ? (
        <Card>
          <div className="flex items-center justify-between border-b border-line p-4">
            <div className="font-extrabold">ميزان المراجعة <span className="text-sm font-normal text-muted">· {period}</span></div>
            {tb.balanced ? <Badge tone="green">متوازن</Badge> : <Badge tone="red">غير متوازن</Badge>}
          </div>
          {tb.rows.length === 0 ? (
            <Empty>لا توجد حركات.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead>
                  <tr className="border-b border-line bg-paper/60 text-muted">
                    <th rowSpan={2} className="px-3 py-2">الحساب</th>
                    <th colSpan={2} className="px-3 py-1 text-center">رصيد أول المدة</th>
                    <th colSpan={2} className="px-3 py-1 text-center">حركة الفترة</th>
                    <th colSpan={2} className="px-3 py-1 text-center">الرصيد</th>
                  </tr>
                  <tr className="border-b border-line bg-paper/60 text-xs text-muted">
                    {['مدين', 'دائن', 'مدين', 'دائن', 'مدين', 'دائن'].map((h, i) => <th key={i} className="px-3 py-1 text-center">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {tb.rows.map((r) => (
                    <tr key={r.id}>
                      <Td><span className="text-muted">{r.id}</span> {r.name}</Td>
                      {[r.openD, r.openC, r.debit, r.credit, r.closeD, r.closeC].map((v, i) => (
                        <Td key={i} className={cx('ltr text-right', i >= 4 && 'font-bold')}>{n0(v)}</Td>
                      ))}
                    </tr>
                  ))}
                  <tr className="bg-brand-soft font-extrabold">
                    <Td>الإجمالي</Td>
                    {[tb.totals.openD, tb.totals.openC, tb.totals.debit, tb.totals.credit, tb.totals.closeD, tb.totals.closeC].map((v, i) => (
                      <Td key={i} className="ltr text-right">{num(v)}</Td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : kind === 'is' && is ? (
        <Card>
          <div className="border-b border-line p-4 font-extrabold">قائمة الدخل <span className="text-sm font-normal text-muted">· {period}</span></div>
          <Table head={['البند', 'رقم الحساب', 'المبلغ ر.س']}>
            {section('الإيرادات', is.revenues, is.totalRevenue, 'إجمالي الإيرادات', 'text-emerald-700')}
            {section('المصروفات', is.expenses, is.totalExpense, 'إجمالي المصروفات', 'text-red-700')}
            <tr className="bg-brand-soft">
              <Td className="font-extrabold">{is.net >= 0 ? 'صافي الربح' : 'صافي الخسارة'}</Td>
              <Td />
              <Td className={cx('ltr text-right text-lg font-extrabold', is.net < 0 && 'text-red-700')}>{num(is.net)}</Td>
            </tr>
          </Table>
        </Card>
      ) : kind === 'bs' && bs ? (
        <Card>
          <div className="flex items-center justify-between border-b border-line p-4">
            <div className="font-extrabold">قائمة المركز المالي <span className="text-sm font-normal text-muted">· كما في {fmtDate(to)}</span></div>
            {bs.balanced ? <Badge tone="green">متوازنة</Badge> : <Badge tone="red">غير متوازنة</Badge>}
          </div>
          <Table head={['البند', 'رقم الحساب', 'المبلغ ر.س']}>
            {section('الأصول', bs.assets, bs.totalAssets, 'إجمالي الأصول', 'text-ink')}
            {section('الخصوم', bs.liabilities, bs.totalLiab, 'إجمالي الخصوم')}
            {section('حقوق الملكية', bs.equity, bs.totalEquity, 'إجمالي رأس المال والجاري')}
            <tr>
              <Td className="pr-6">صافي الربح (الخسارة) المتراكم</Td>
              <Td />
              <Td className={cx('ltr text-right', bs.profit < 0 && 'text-red-700')}>{num(bs.profit)}</Td>
            </tr>
            <tr className="bg-brand-soft">
              <Td className="font-extrabold">إجمالي الخصوم وحقوق الملكية</Td>
              <Td />
              <Td className="ltr text-right text-lg font-extrabold">{num(bs.totalLE)}</Td>
            </tr>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
