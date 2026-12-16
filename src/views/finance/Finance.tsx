import CurrencyFix from './CurrencyFix';
import { Fragment, useMemo, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/roles';
import { useSettings } from '../../lib/hooks';
import { useAccountEntries, useBalances, useDrafts, useFinAccounts, useFinMonths, useMonthEntries, useYearEntries } from '../../lib/finHooks';
import { BASE_KEY, KIND_LABEL, SOURCE_LABEL, TYPE_LABEL, baseOf, finCurrencies, kindOf, lineBase, monthName, natural, rollUp } from '../../lib/finance';
import { lockMonth, saveFinAccount, unlockMonth, ensureBaseAccounts } from '../../lib/finApi';
import { CURRENCY_LABEL, CURRENCY_NAME, fmtDate, normalize, num, today } from '../../lib/format';
import { exportExcel, exportPdf, type Report } from '../../lib/exporter';
import type { FinAccount, FinCurrency, FinEntry } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Table, Tabs, Td, cx, errorText, toast } from '../../ui';
import { AccountPicker, Amounts, FIRST_MONTH, MonthSelect, monthsBetween, thisMonth } from './common';
import EntryForm from './EntryForm';
import BankImport from './BankImport';
import Migration from './Migration';
import Debts from './Debts';
import Confirm from './Confirm';
import Statements from './Statements';
import BackupPanel from '../BackupPanel';

type Tab = 'summary' | 'confirm' | 'entries' | 'debts' | 'statement' | 'reports' | 'chart' | 'import' | 'months' | 'migration' | 'currencyfix';

export default function Finance() {
  const { profile } = useAuth();
  const role = profile?.role;
  const accounts = useFinAccounts();
  const drafts = useDrafts();
  const [tab, setTab] = useState<Tab>('summary');

  const tabs: { key: Tab; label: string }[] = [
    { key: 'summary', label: 'الملخص المالي' },
    { key: 'confirm', label: `بانتظار التثبيت${drafts.data.length ? ` (${drafts.data.length})` : ''}` },
    { key: 'entries', label: 'السندات والقيود' },
    { key: 'debts', label: 'الديون' },
    { key: 'statement', label: 'كشف حساب' },
    { key: 'reports', label: 'القوائم المالية' },
    { key: 'chart', label: 'دليل الحسابات' },
    { key: 'import', label: 'استيراد من Excel' },
    { key: 'months', label: 'إقفال الأشهر' },
    ...(can.postEntries(role) ? [{ key: 'currencyfix' as Tab, label: 'تصحيح العملات' }] : []),
    ...(can.migrate(role) ? [{ key: 'migration' as Tab, label: 'الترحيل والمطابقة' }] : []),
  ];

  const empty = !accounts.loading && accounts.list.length === 0;

  return (
    <>
      <PageHeader title="المالية" subtitle="الصناديق، السندات والقيود، كشوف الحسابات، والتقارير بالمعادل السعودي (العملة الأساسية)" />
      {empty && tab !== 'migration' ? (
        <Card className="p-6">
          <p className="font-bold">لم يُهيأ دليل الحسابات بعد.</p>
          <p className="mt-1 text-sm text-muted">
            {can.migrate(role)
              ? 'ابدأ من تبويب "الترحيل والمطابقة" لترحيل أرشيف النظام السابق، أو أنشئ الحسابات الأساسية فقط.'
              : 'تواصل مع الإدارة لترحيل أرشيف النظام السابق.'}
          </p>
          {can.migrate(role) && (
            <div className="mt-4 flex gap-2">
              <Button onClick={() => setTab('migration')}>الترحيل والمطابقة</Button>
              <Button variant="outline" onClick={() => ensureBaseAccounts(new Set()).then(() => toast('تم إنشاء الحسابات الأساسية'), (e) => toast(errorText(e), true))}>
                إنشاء الحسابات الأساسية فقط
              </Button>
            </div>
          )}
        </Card>
      ) : (
        <>
          <Tabs value={tab} onChange={setTab} items={tabs} />
          {tab === 'summary' && <Summary accounts={accounts} />}
          {tab === 'confirm' && <Confirm accounts={accounts} drafts={drafts.data} />}
          {tab === 'entries' && <Entries accounts={accounts} drafts={drafts.data} />}
          {tab === 'debts' && <Debts accounts={accounts} />}
          {tab === 'statement' && <Statement accounts={accounts} />}
          {tab === 'reports' && <Statements accounts={accounts} />}
          {tab === 'chart' && <Chart accounts={accounts} />}
          {tab === 'import' && <BankImport accounts={accounts} />}
          {tab === 'months' && <Months />}
          {tab === 'migration' && <Migration />}
          {tab === 'currencyfix' && <CurrencyFix />}
        </>
      )}
      {can.backup(role) && tab === 'summary' && <BackupPanel className="mt-6" />}
    </>
  );
}

type Accs = ReturnType<typeof useFinAccounts>;

/* ===================== الملخص ===================== */

const isCashAcc = (id: string, map: Accs['map']) => !!map.get(id)?.cash;
type Money = Record<string, number>;
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * إجماليات فترة: الواردات والصادرات النقدية (بكل عملة + المعادل بالسعودي تحت BASE_KEY)،
 * والإيرادات والمصروفات بالمعادل السعودي، وتفصيلها لكل حساب.
 */
export function periodTotals(entries: FinEntry[], map: Accs['map']) {
  const t = { inflow: {} as Money, outflow: {} as Money, revenue: {} as Money, expense: {} as Money, byAccount: {} as Record<string, Money> };
  const add = (o: Money, c: string, v: number) => (o[c] = r2((o[c] || 0) + v));
  for (const e of entries) {
    if (e.status !== 'posted') continue;
    // الحركة بين الصناديق نفسها (تحويل/مصارفة/افتتاحي) ليست واردا ولا صادرا
    const internal = e.type === 'transfer' || e.type === 'exchange' || e.type === 'opening' || e.lines.every((l) => isCashAcc(l.account, map));
    for (const l of e.lines) {
      const k = kindOf(l.account);
      const b = lineBase(l, e.date);
      if (!internal && isCashAcc(l.account, map)) {
        if (l.debit) (add(t.inflow, l.currency, l.debit), add(t.inflow, BASE_KEY, b));
        if (l.credit) (add(t.outflow, l.currency, l.credit), add(t.outflow, BASE_KEY, b));
      }
      if (k === 'revenue' || k === 'expense') {
        const sign = (k === 'revenue') === !!l.credit ? 1 : -1;
        const target = k === 'revenue' ? t.revenue : t.expense;
        add(target, BASE_KEY, sign * b);
        const acc = (t.byAccount[l.account] ||= {});
        add(acc, BASE_KEY, sign * b);
        add(acc, l.currency, sign * (l.debit || l.credit));
      }
    }
  }
  return t;
}

function Summary({ accounts }: { accounts: Accs }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const [mode, setMode] = useState<'month' | 'year'>('month');
  const [month, setMonth] = useState(thisMonth());
  const [year, setYear] = useState(today().slice(0, 4));
  const [newBox, setNewBox] = useState(false);
  const monthQ = useMonthEntries(month, mode === 'month');
  const yearQ = useYearEntries(year, mode === 'year');
  const entries = mode === 'month' ? monthQ.data : yearQ.data;
  const loading = mode === 'month' ? monthQ.loading : yearQ.loading;
  const { balances, loading: bLoading } = useBalances();
  const t = useMemo(() => periodTotals(entries, accounts.map), [entries, accounts.map]);
  const cur = finCurrencies().filter((c) => [t.inflow, t.outflow].some((o) => Math.abs(o[c] || 0) > 0.004));
  const period = mode === 'month' ? monthName(month) : `سنة ${year}`;
  const sub = (a: Money, b: Money) => Object.fromEntries([...finCurrencies(), BASE_KEY].map((c) => [c, r2((a[c] || 0) - (b[c] || 0))]));
  const net = sub(t.inflow, t.outflow);
  const profit = { [BASE_KEY]: r2((t.revenue[BASE_KEY] || 0) - (t.expense[BASE_KEY] || 0)) };
  // المبالغ التشغيلية المعلقة (لم تُثبت بعد) لكل صندوق — لا تدخل الرصيد المعتمد
  const draftsQ = useDrafts();
  const pendingBox = useMemo(() => {
    const m: Record<string, Record<string, number>> = {};
    for (const e of draftsQ.data) for (const l of e.lines) {
      if (!accounts.cash.some((a) => a.id === l.account)) continue;
      (m[l.account] ||= {})[l.currency] = Math.round(((m[l.account]?.[l.currency] || 0) + l.debit - l.credit) * 100) / 100;
    }
    return m;
  }, [draftsQ.data, accounts.cash]);
  const cashAccs = accounts.cash.filter((a) => a.active || Object.values(balances[a.id] || {}).some((v) => Math.abs(v || 0) > 0.004));
  const balCur = finCurrencies().filter((c) => cashAccs.some((a) => Math.abs(balances[a.id]?.[c] || 0) > 0.004));
  const plAccounts = Object.keys(t.byAccount).sort();
  const totalBase = r2(cashAccs.reduce((s2, a) => s2 + baseOf(balances[a.id]), 0));

  const report = (): Report => {
    const cols = [...cur, BASE_KEY];
    const head = (c: string) => (c === BASE_KEY ? 'المعادل ر.س' : CURRENCY_LABEL[c]);
    const row = (label: string, o: Money, baseOnly = false) => [label, ...cols.map((c) => (baseOnly && c !== BASE_KEY ? '' : o[c] || 0))];
    return {
      title: `الملخص المالي - ${period}`,
      info: [['العملة الأساسية', 'الريال السعودي (المعادل بسعر يوم كل قيد)']],
      headers: ['البند', ...cols.map(head)],
      rows: [
        row('إجمالي الواردات (مقبوضات)', t.inflow),
        row('إجمالي الصادرات (مدفوعات)', t.outflow),
        row('صافي الحركة النقدية', net),
        row('الإيرادات', t.revenue, true),
        row('المصروفات', t.expense, true),
        row('صافي الربح', profit, true),
        ...plAccounts.map((id) => row(`${kindOf(id) === 'revenue' ? 'إيراد' : 'مصروف'}: ${accounts.names[id] || id}`, t.byAccount[id], true)),
        ...cashAccs.map((a) => row(`الرصيد الحالي: ${a.name}`, { ...(balances[a.id] || {}), [BASE_KEY]: baseOf(balances[a.id]) })),
      ],
      filename: `الملخص_المالي_${mode === 'month' ? month : year}`,
    };
  };

  const cell = (v: number | undefined, cls = '') => (
    <Td className={cx('ltr text-right', cls, (v || 0) < 0 && 'text-red-700')}>{v ? num(v) : <span className="text-muted">—</span>}</Td>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={mode} onChange={(e) => setMode(e.target.value as 'month' | 'year')} className="sm:w-32">
          <option value="month">شهري</option>
          <option value="year">سنوي</option>
        </Select>
        {mode === 'month' ? (
          <MonthSelect value={month} onChange={setMonth} />
        ) : (
          <Select value={year} onChange={(e) => setYear(e.target.value)} className="sm:w-32">
            {[...new Set(monthsBetween(FIRST_MONTH, thisMonth()).map((m) => m.slice(0, 4)))].reverse().map((y) => <option key={y}>{y}</option>)}
          </Select>
        )}
        <div className="flex gap-2 sm:mr-auto">
          <Button variant="outline" size="sm" onClick={() => exportPdf(report(), settings)}>PDF</Button>
          <Button variant="outline" size="sm" onClick={() => exportExcel(report(), settings)}>Excel</Button>
        </div>
      </div>

      <Card>
        <div className="border-b border-line p-4 font-extrabold">
          {period} <span className="text-sm font-normal text-muted">· الإيرادات والمصروفات بالمعادل السعودي</span>
        </div>
        {loading ? (
          <Empty>جار التحميل…</Empty>
        ) : !entries.some((e) => e.status === 'posted') ? (
          <Empty>لا توجد حركات معتمدة في هذه الفترة.</Empty>
        ) : (
          <Table head={['', ...cur.map((c) => CURRENCY_LABEL[c]), 'المعادل ر.س']}>
            {(
              [
                ['إجمالي الواردات', t.inflow, 'text-emerald-700', false],
                ['إجمالي الصادرات', t.outflow, 'text-red-700', false],
                ['صافي الحركة النقدية', net, 'font-extrabold', false],
                ['الإيرادات', t.revenue, '', true],
                ['المصروفات', t.expense, '', true],
                ['صافي الربح', profit, 'font-extrabold', true],
              ] as [string, Money, string, boolean][]
            ).map(([label, o, cls, baseOnly]) => (
              <tr key={label}>
                <Td className="font-bold">{label}</Td>
                {cur.map((c) => (baseOnly ? <Td key={c} className="text-muted">—</Td> : <Fragment key={c}>{cell(o[c], cls)}</Fragment>))}
                {cell(o[BASE_KEY], cx('font-bold', cls))}
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
          <div className="font-extrabold">
            أرصدة الصناديق الحالية <span className="text-sm font-normal text-muted">· الإجمالي ≈ {num(totalBase)} ر.س</span>
          </div>
          {can.postEntries(profile?.role) && <Button size="sm" variant="outline" onClick={() => setNewBox(true)}>إضافة صندوق</Button>}
        </div>
        {bLoading ? (
          <Empty>جار الحساب…</Empty>
        ) : (
          <Table head={['الصندوق', ...balCur.map((c) => CURRENCY_LABEL[c]), 'المعادل ر.س', 'معلق (تشغيلي)']}>
            {cashAccs.map((a) => (
              <tr key={a.id}>
                <Td>
                  <div className="font-bold">{a.name} {!a.active && <Badge>موقوف</Badge>}</div>
                  {a.note && <div className="text-xs text-muted">{a.note}</div>}
                </Td>
                {balCur.map((c) => <Fragment key={c}>{cell(balances[a.id]?.[c])}</Fragment>)}
                {cell(baseOf(balances[a.id]), 'font-bold')}
                <Td className="text-xs text-amber-700">
                  {Object.entries(pendingBox[a.id] || {}).filter(([, v]) => v).map(([c, v]) => `${num(v)} ${CURRENCY_LABEL[c as keyof typeof CURRENCY_LABEL] || c}`).join(' · ') || '—'}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {plAccounts.length > 0 && (
        <Card>
          <div className="border-b border-line p-4 font-extrabold">تفصيل الإيرادات والمصروفات - {period}</div>
          <Table head={['الحساب', 'النوع', 'المعادل ر.س', 'بالعملات الأصلية']}>
            {plAccounts.map((id) => (
              <tr key={id}>
                <Td>{id} - {accounts.names[id]}</Td>
                <Td>{kindOf(id) === 'revenue' ? <Badge tone="green">إيراد</Badge> : <Badge tone="amber">مصروف</Badge>}</Td>
                {cell(t.byAccount[id][BASE_KEY], 'font-bold')}
                <Td className="text-sm"><Amounts v={t.byAccount[id]} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      {newBox && (
        <AccountForm
          account={null}
          preset={{ parent: '1211', cash: 'box', number: nextBoxNumber(accounts.list), kind: 'asset', group: false, active: true, name: '' }}
          accounts={accounts}
          onClose={() => setNewBox(false)}
        />
      )}
    </div>
  );
}

/** رقم الصندوق التالي تحت مجموعة الصناديق 1211 */
function nextBoxNumber(list: FinAccount[]) {
  const nums = list.filter((a) => a.parent === '1211').map((a) => Number(a.number)).filter((n) => n > 1211000);
  return String(Math.max(1211003, ...nums) + 1);
}

/* ===================== السندات والقيود ===================== */

function counterpart(e: FinEntry, names: Record<string, string>) {
  const other = e.lines.filter((l) => l.account !== e.cashAccount).map((l) => names[l.account] || l.accountName || l.account);
  return [...new Set(other)].join('، ');
}

function Entries({ accounts, drafts }: { accounts: Accs; drafts: FinEntry[] }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const role = profile?.role;
  const [month, setMonth] = useState(thisMonth());
  const [view, setView] = useState<'month' | 'drafts'>('month');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<FinEntry | 'new' | null>(null);
  const monthQ = useMonthEntries(month, view === 'month');
  const list = useMemo(() => {
    const n = normalize(q);
    const base = view === 'drafts' ? drafts : monthQ.data;
    return base
      .filter((e) => !type || e.type === type)
      .filter((e) => !n || normalize(`${e.person || ''} ${e.notes || ''} ${e.ref || ''} ${e.number || ''}`).includes(n))
      .sort((a, b) => (a.date + (a.number || 0).toString().padStart(6, '0')).localeCompare(b.date + (b.number || 0).toString().padStart(6, '0')));
  }, [monthQ.data, drafts, view, type, q]);

  const report = (): Report => ({
    title: view === 'drafts' ? 'المسودات بانتظار الاعتماد' : `السندات والقيود - ${monthName(month)}`,
    info: [['عدد القيود', String(list.length)]],
    headers: ['م', 'البيان', 'التاريخ', 'النوع', 'الرقم', 'الحساب المقابل', 'المبلغ', 'العملة', 'الحالة'],
    rows: list.map((e, i) => [
      i + 1,
      [e.person, e.notes].filter(Boolean).join(' - ').slice(0, 80),
      fmtDate(e.date),
      TYPE_LABEL[e.type],
      e.number || '',
      counterpart(e, accounts.names).slice(0, 40),
      e.amount,
      CURRENCY_LABEL[e.currency],
      e.status === 'draft' ? 'مسودة' : 'معتمد',
    ]),
    orientation: 'landscape',
    filename: view === 'drafts' ? 'المسودات' : `القيود_${month}`,
  });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={view} onChange={(e) => setView(e.target.value as 'month' | 'drafts')} className="sm:w-44">
          <option value="month">حسب الشهر</option>
          <option value="drafts">المسودات ({drafts.length})</option>
        </Select>
        {view === 'month' && <MonthSelect value={month} onChange={setMonth} />}
        <Select value={type} onChange={(e) => setType(e.target.value)} className="sm:w-40">
          <option value="">كل الأنواع</option>
          {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Input className="sm:max-w-56" placeholder="بحث بالاسم أو البيان أو الرقم" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex gap-2 sm:mr-auto">
          <Button variant="outline" size="sm" onClick={() => exportPdf(report(), settings)}>PDF</Button>
          <Button variant="outline" size="sm" onClick={() => exportExcel(report(), settings)}>Excel</Button>
          {(can.postEntries(role) || role === 'ai_agent') && <Button size="sm" onClick={() => setOpen('new')}>سند / قيد جديد</Button>}
        </div>
      </div>
      <Card>
        {monthQ.loading && view === 'month' ? (
          <Empty>جار التحميل…</Empty>
        ) : list.length === 0 ? (
          <Empty>لا توجد قيود.</Empty>
        ) : (
          <Table head={['التاريخ', 'النوع', 'الرقم', 'البيان', 'الحساب المقابل', 'المبلغ', '']}>
            {list.map((e) => (
              <tr key={e.id} className="cursor-pointer hover:bg-paper/50" onClick={() => setOpen(e)}>
                <Td className="whitespace-nowrap">{fmtDate(e.date)}</Td>
                <Td className="whitespace-nowrap">{TYPE_LABEL[e.type]}</Td>
                <Td className="text-muted">{e.number || ''}</Td>
                <Td>
                  <div className="font-bold">{e.person || '—'}</div>
                  <div className="max-w-xs truncate text-xs text-muted">{e.notes}</div>
                </Td>
                <Td className="max-w-[14rem] truncate text-sm">{counterpart(e, accounts.names)}</Td>
                <Td className="whitespace-nowrap">
                  <span className="ltr">{num(e.amount)}</span> {CURRENCY_LABEL[e.currency]}
                  {e.currency !== 'SAR' && <div className="text-xs text-muted">≈ {num(e.baseAmount ?? e.lines.filter((l) => l.debit).reduce((t2, l) => t2 + lineBase(l, e.date), 0))} ر.س</div>}
                </Td>
                <Td className="whitespace-nowrap">
                  {e.status === 'draft' ? <Badge tone="amber">بانتظار التثبيت</Badge> : null}{' '}
                  {e.source !== 'manual' && <Badge>{SOURCE_LABEL[e.source]}</Badge>}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && <EntryForm entry={open === 'new' ? null : open} accounts={accounts} onClose={() => setOpen(null)} />}
    </>
  );
}

/* ===================== كشف حساب ===================== */

function Statement({ accounts }: { accounts: Accs }) {
  const settings = useSettings();
  const [acc, setAcc] = useState(accounts.cash.find((a) => a.active)?.id || '');
  // BASE = كل الحركات بالمعادل السعودي، أو عملة محددة بمبالغها الأصلية
  const [currency, setCurrency] = useState<FinCurrency>(BASE_KEY);
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const q = useAccountEntries(acc);
  const a = accounts.map.get(acc);

  const rows = useMemo(() => {
    let opening = 0;
    const out: { e: FinEntry; debit: number; credit: number; bal: number }[] = [];
    const posted = q.data.filter((e) => e.status === 'posted').sort((x, y) => (x.date + x.createdAt).localeCompare(y.date + y.createdAt));
    let bal = 0;
    for (const e of posted) {
      const isBase = currency === BASE_KEY;
      const ls = e.lines.filter((l) => l.account === acc && (isBase || l.currency === currency));
      if (!ls.length) continue;
      const d = ls.reduce((s, l) => s + (l.debit ? (isBase ? lineBase(l, e.date) : l.debit) : 0), 0);
      const c = ls.reduce((s, l) => s + (l.credit ? (isBase ? lineBase(l, e.date) : l.credit) : 0), 0);
      if (e.date < from) {
        opening += d - c;
        continue;
      }
      if (e.date > to) continue;
      if (!out.length) bal = opening;
      bal += d - c;
      out.push({ e, debit: d, credit: c, bal: Math.round(bal * 100) / 100 });
    }
    return { opening: Math.round(opening * 100) / 100, out };
  }, [q.data, acc, currency, from, to]);

  const kind = a?.kind || 'asset';
  const show = (v: number) => num(natural(kind, v));
  const totD = rows.out.reduce((s, r) => s + r.debit, 0);
  const totC = rows.out.reduce((s, r) => s + r.credit, 0);
  const closing = rows.opening + totD - totC;

  const report = (): Report => ({
    title: `كشف حساب: ${a ? `${a.number} - ${a.name}` : ''}`,
    info: [
      ['العملة', currency === BASE_KEY ? 'المعادل بالريال السعودي (كل العملات)' : CURRENCY_LABEL[currency]],
      ['الفترة', `${fmtDate(from)} - ${fmtDate(to)}`],
      ['الرصيد الافتتاحي', show(rows.opening)],
      ['الرصيد الختامي', show(closing)],
    ],
    headers: ['م', 'البيان', 'التاريخ', 'النوع', 'الرقم', 'مدين', 'دائن', 'الرصيد'],
    rows: rows.out.map((r, i) => [
      i + 1,
      [r.e.person, r.e.notes].filter(Boolean).join(' - ').slice(0, 90),
      fmtDate(r.e.date),
      TYPE_LABEL[r.e.type],
      r.e.number || '',
      r.debit,
      r.credit,
      show(r.bal),
    ]),
    totals: ['', 'الإجمالي', '', '', '', totD, totC, show(closing)],
    orientation: 'landscape',
    filename: `كشف_حساب_${a?.name || acc}_${currency}`,
  });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-5">
        <Field label="الحساب" className="sm:col-span-2">
          <AccountPicker value={acc} onChange={setAcc} accounts={accounts.leaves} />
        </Field>
        <Field label="العملة">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option value={BASE_KEY}>المعادل بالسعودي (كل العملات)</option>
            {finCurrencies().map((c) => <option key={c} value={c}>{CURRENCY_NAME[c]} فقط</option>)}
          </Select>
        </Field>
        <Field label="من">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="إلى">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3 text-sm">
          <div>
            الافتتاحي <b className="ltr">{show(rows.opening)}</b> · مدين <b>{num(totD)}</b> · دائن <b>{num(totC)}</b> · الختامي{' '}
            <b className="ltr">{show(closing)}</b> {currency === BASE_KEY ? 'ر.س (معادل)' : CURRENCY_LABEL[currency]}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!acc} onClick={() => exportPdf(report(), settings)}>PDF</Button>
            <Button variant="outline" size="sm" disabled={!acc} onClick={() => exportExcel(report(), settings)}>Excel</Button>
          </div>
        </div>
        {!acc ? (
          <Empty>اختر الحساب.</Empty>
        ) : q.loading ? (
          <Empty>جار التحميل…</Empty>
        ) : rows.out.length === 0 ? (
          <Empty>لا توجد حركات بهذه العملة في الفترة.</Empty>
        ) : (
          <Table head={['التاريخ', 'النوع', 'الرقم', 'البيان', 'مدين', 'دائن', 'الرصيد']}>
            {rows.out.map((r) => (
              <tr key={r.e.id}>
                <Td className="whitespace-nowrap">{fmtDate(r.e.date)}</Td>
                <Td className="whitespace-nowrap">{TYPE_LABEL[r.e.type]}</Td>
                <Td className="text-muted">{r.e.number || ''}</Td>
                <Td className="max-w-sm">
                  <div className="truncate">{[r.e.person, r.e.notes].filter(Boolean).join(' - ')}</div>
                </Td>
                <Td className="text-emerald-700">{r.debit ? num(r.debit) : ''}</Td>
                <Td className="text-amber-700">{r.credit ? num(r.credit) : ''}</Td>
                <Td className="ltr text-right font-bold">{show(r.bal)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <p className="mt-2 text-xs text-muted">الأرصدة بإشارة طبيعة الحساب: الأصول والمصروفات موجبة عند المدين، والإيرادات والخصوم موجبة عند الدائن.</p>
    </>
  );
}

/* ===================== دليل الحسابات ===================== */

function Chart({ accounts }: { accounts: Accs }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const { balances, loading } = useBalances();
  const rolled = useMemo(() => rollUp(balances, accounts.list), [balances, accounts.list]);
  const [form, setForm] = useState<FinAccount | 'new' | null>(null);
  const [q, setQ] = useState('');
  const depth = (a: FinAccount) => {
    let d = 0;
    let p = a.parent;
    while (p && d < 8) {
      d++;
      p = accounts.map.get(p)?.parent || null;
    }
    return d;
  };
  // ترتيب شجري
  const ordered = useMemo(() => {
    const kids = new Map<string | null, FinAccount[]>();
    accounts.list.forEach((a) => kids.set(a.parent, [...(kids.get(a.parent) || []), a]));
    const out: FinAccount[] = [];
    const walk = (p: string | null) =>
      (kids.get(p) || []).sort((x, y) => x.number.localeCompare(y.number)).forEach((a) => {
        out.push(a);
        walk(a.id);
      });
    walk(null);
    // الحسابات التي أبوها غير موجود
    accounts.list.forEach((a) => !out.includes(a) && out.push(a));
    return out;
  }, [accounts.list]);
  const n = normalize(q);
  const shown = ordered.filter((a) => !n || normalize(a.name).includes(n) || a.number.includes(q.trim()));

  const report = (): Report => ({
    title: 'دليل الحسابات والأرصدة',
    headers: ['م', 'الحساب', 'الرقم', 'النوع', 'الرصيد (معادل ر.س)', ...finCurrencies().map((c) => CURRENCY_LABEL[c])],
    rows: shown.map((a, i) => [
      i + 1,
      `${'  '.repeat(depth(a))}${a.name}`,
      a.number,
      KIND_LABEL[a.kind],
      natural(a.kind, baseOf(rolled[a.id])),
      ...finCurrencies().map((c) => natural(a.kind, rolled[a.id]?.[c] || 0)),
    ]),
    orientation: 'landscape',
    filename: 'دليل_الحسابات',
  });

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input className="sm:max-w-xs" placeholder="بحث بالرقم أو الاسم" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex gap-2 sm:mr-auto">
          <Button variant="outline" size="sm" onClick={() => exportPdf(report(), settings)}>PDF</Button>
          <Button variant="outline" size="sm" onClick={() => exportExcel(report(), settings)}>Excel</Button>
          {can.postEntries(profile?.role) && <Button size="sm" onClick={() => setForm('new')}>حساب جديد</Button>}
        </div>
      </div>
      <Card>
        {loading && <div className="border-b border-line p-2 text-center text-xs text-muted">جار حساب الأرصدة…</div>}
        <Table head={['الحساب', 'النوع', 'الرصيد (معادل ر.س)', 'بالعملات الأصلية', '']}>
          {shown.map((a) => (
            <tr key={a.id} className={cx(a.group && 'bg-paper/40')}>
              <Td>
                <span style={{ paddingRight: depth(a) * 14 }} className={cx(a.group ? 'font-extrabold' : '', !a.active && 'text-muted')}>
                  <span className="text-muted">{a.number}</span> {a.name}
                </span>{' '}
                {a.cash && <Badge tone="blue">{a.cash === 'bank' ? 'مصرف' : 'صندوق'}</Badge>} {!a.active && <Badge>موقوف</Badge>}
              </Td>
              <Td className="text-sm text-muted">{KIND_LABEL[a.kind]}</Td>
              <Td className={cx('ltr text-right text-sm', a.group && 'font-bold', natural(a.kind, baseOf(rolled[a.id])) < 0 && 'text-red-700')}>
                {Math.abs(baseOf(rolled[a.id])) > 0.004 ? num(natural(a.kind, baseOf(rolled[a.id]))) : ''}
              </Td>
              <Td className="text-xs text-muted">
                {finCurrencies()
                  .filter((c) => Math.abs(rolled[a.id]?.[c] || 0) > 0.004 && !(c === 'SAR' && Object.keys(rolled[a.id] || {}).length <= 2))
                  .map((c) => `${num(natural(a.kind, rolled[a.id]![c]))} ${CURRENCY_LABEL[c]}`)
                  .join(' · ')}
              </Td>
              <Td className="text-left">
                {can.postEntries(profile?.role) && <Button size="sm" variant="ghost" onClick={() => setForm(a)}>تعديل</Button>}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {form && <AccountForm account={form === 'new' ? null : form} accounts={accounts} onClose={() => setForm(null)} />}
    </>
  );
}

function AccountForm({ account, accounts, onClose, preset }: { account: FinAccount | null; accounts: Accs; onClose: () => void; preset?: Partial<Omit<FinAccount, 'id'>> }) {
  const [f, setF] = useState<Omit<FinAccount, 'id'>>(
    account || ({ number: '', name: '', parent: null, kind: 'expense', group: false, active: true, ...(preset || {}) } as Omit<FinAccount, 'id'>)
  );
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!/^\d+$/.test(f.number)) return toast('رقم الحساب أرقام فقط', true);
    if (!f.name.trim()) return toast('اكتب اسم الحساب', true);
    if (!account && accounts.map.has(f.number)) return toast('رقم الحساب مستخدم', true);
    setBusy(true);
    try {
      const clean: any = { ...f, name: f.name.trim(), kind: kindOf(f.number) };
      if (!clean.cash) delete clean.cash;
      delete clean.id;
      await saveFinAccount(clean);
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
      title={account ? 'تعديل حساب' : 'حساب جديد'}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="رقم الحساب" hint="يبدأ بـ 1 أصول، 2 خصوم وحقوق ملكية، 3 مصروفات، 4 إيرادات">
          <Input className="ltr" value={f.number} disabled={!!account} onChange={(e) => setF({ ...f, number: e.target.value.trim() })} />
        </Field>
        <Field label="اسم الحساب">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="الحساب الأب" className="sm:col-span-2">
          <AccountPicker value={f.parent || ''} onChange={(v) => setF({ ...f, parent: v || null })} accounts={accounts.list.filter((a) => a.group)} />
        </Field>
        <Field label="النوع">
          <Select value={f.group ? 'group' : 'leaf'} onChange={(e) => setF({ ...f, group: e.target.value === 'group' })}>
            <option value="leaf">حساب فرعي (تُقيد عليه الحركات)</option>
            <option value="group">حساب تجميعي</option>
          </Select>
        </Field>
        <Field label="هل هو صندوق؟" hint="الصناديق تظهر في السندات والأرصدة وطرق الدفع">
          <Select value={f.cash ? 'box' : ''} onChange={(e) => setF({ ...f, cash: (e.target.value || undefined) as FinAccount['cash'] })}>
            <option value="">لا</option>
            <option value="box">نعم، صندوق</option>
          </Select>
        </Field>
        <Field label="الحالة">
          <Select value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}>
            <option value="1">فعال</option>
            <option value="0">موقوف (للأرشيف)</option>
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

/* ===================== إقفال الأشهر ===================== */

function Months() {
  const { profile } = useAuth();
  const role = profile?.role;
  const months = useFinMonths();
  const [busy, setBusy] = useState('');
  const list = monthsBetween(FIRST_MONTH, thisMonth()).reverse();
  const lockedList = months.data.filter((m) => m.locked).map((m) => m.id);
  const nextToLock = monthsBetween(FIRST_MONTH, thisMonth()).find((m) => !months.map.get(m)?.locked);

  const lock = async (m: string) => {
    if (!window.confirm(`إقفال ${monthName(m)}؟ لن يمكن إضافة أو تعديل أو حذف أي قيد فيه بعد الإقفال.`)) return;
    setBusy(m);
    try {
      await lockMonth(m, profile!.name);
      toast(`تم إقفال ${monthName(m)}`);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  const unlock = async (m: string) => {
    if (!window.confirm(`فتح ${monthName(m)}؟ سيُفتح معه كل شهر مقفل بعده.`)) return;
    setBusy(m);
    try {
      await unlockMonth(m, lockedList);
      toast('تم الفتح');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  return (
    <Card>
      <div className="border-b border-line p-4 text-sm text-ink-2">
        الإقفال يكون بالتسلسل. الشهر المقفل لا يقبل أي تعديل، وتُحفظ أرصدة إقفاله فلا تُعاد قراءة قيوده عند حساب الأرصدة (توفير لحدود الخطة المجانية).
      </div>
      <Table head={['الشهر', 'الحالة', '']}>
        {list.map((m) => {
          const info = months.map.get(m);
          return (
            <tr key={m}>
              <Td className="font-bold">{monthName(m)}</Td>
              <Td>
                {info?.locked ? (
                  <Badge tone="green">مقفل{info.lockedBy ? ` · ${info.lockedBy}` : ''}</Badge>
                ) : (
                  <Badge>مفتوح</Badge>
                )}
              </Td>
              <Td className="text-left">
                {!info?.locked && m === nextToLock && can.lockMonths(role) && (
                  <Button size="sm" variant="dark" busy={busy === m} onClick={() => lock(m)}>إقفال</Button>
                )}
                {info?.locked && can.unlockMonths(role) && (
                  <Button size="sm" variant="ghost" busy={busy === m} onClick={() => unlock(m)}>فتح</Button>
                )}
              </Td>
            </tr>
          );
        })}
      </Table>
    </Card>
  );
}
