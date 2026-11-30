import { useMemo, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { ACC, cutoffOf, hashKey, makeEntry, simpleLines } from '../../lib/finance';
import { actor, reserveNumbers, writeEntries } from '../../lib/finApi';
import { CURRENCY_LABEL, fmtDate, num, toISO } from '../../lib/format';
import type { FinCurrency, FinEntry } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Table, Td, errorText, toast } from '../../ui';
import { AccountPicker } from './common';
import { nameScore } from './Migration';
import type { useFinAccounts } from '../../lib/finHooks';

type Accs = ReturnType<typeof useFinAccounts>;

/** أعمدة قالب الاستيراد الموحد */
export const TEMPLATE_HEADERS = ['التاريخ', 'المرجع', 'البيان', 'سحب (مدين)', 'إيداع (دائن)', 'العملة', 'المصرف', 'الحساب المقابل', 'الشخص', 'ملاحظات'];

type Status = 'new' | 'exists' | 'match' | 'archive' | 'invalid';
const STATUS_LABEL: Record<Status, string> = {
  new: 'جديد',
  exists: 'مستورد سابقا',
  match: 'مسجل مسبقا (دفعة/سند)',
  archive: 'ضمن فترة الأرشيف',
  invalid: 'غير صالح',
};

interface Row {
  i: number;
  id: string;
  date: string;
  ref: string;
  desc: string;
  person: string;
  notes: string;
  amount: number;
  dir: 'in' | 'out';
  currency: FinCurrency;
  bank: string;
  counter: string;
  status: Status;
  reason?: string;
  include: boolean;
}

function parseCurrency(v: unknown): FinCurrency | null {
  const s = String(v ?? '').trim().toUpperCase();
  if (!s) return null;
  if (s.includes('SAR') || s.includes('ر.س') || s.includes('سعود')) return 'SAR';
  if (s.includes('YER') || s.includes('ر.ي') || s.includes('يمن')) return 'YER';
  if (s.includes('USD') || s.includes('$') || s.includes('دولار')) return 'USD';
  return null;
}

function parseDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(+v)) return toISO(v);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return toISO(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

const toNum = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[,\s٬]/g, '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
  return isFinite(n) ? Math.abs(n) : 0;
};

export async function downloadTemplate(accounts: Accs) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] } as any;
  const ws = XLSX.utils.aoa_to_sheet([
    TEMPLATE_HEADERS,
    ['2026-11-17', '8-12345678-1234567', 'تسديد رسوم دورة ... للطالب ...', '', 13500, 'YER', 'المشقاص', ACC.revInPerson, 'اسم الطالب', ''],
    ['2026-11-18', '8-87654321-7654321', 'تجديد اشتراك النت', 7000, '', 'YER', 'المشقاص', '312004', 'مزود الإنترنت', ''],
    ['2026-11-19', '', 'تحويل إلى الحساب الشخصي', 100, '', 'SAR', 'المشقاص', ACC.partnerAhmed, '', 'سحب شريك'],
  ]);
  ws['!cols'] = [12, 22, 44, 12, 12, 8, 10, 14, 22, 20].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws, 'الكشف');
  const accs = XLSX.utils.aoa_to_sheet([
    ['رقم الحساب', 'اسم الحساب', 'النوع'],
    ...accounts.leaves.filter((a) => a.active).map((a) => [a.number, a.name, a.kind === 'revenue' ? 'إيراد' : a.kind === 'expense' ? 'مصروف' : a.kind === 'asset' ? 'أصل' : 'حقوق/خصوم']),
  ]);
  accs['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, accs, 'الحسابات');
  const help = XLSX.utils.aoa_to_sheet([
    ['تعليمات تعبئة قالب استيراد كشف الحساب'],
    ['- كل سطر عملية واحدة من كشف المصرف. ضع المبلغ في عمود السحب (الصادر) أو الإيداع (الوارد) فقط.'],
    ['- التاريخ بصيغة 2026-11-17. العملة: SAR أو YER أو USD (أو ر.س / ر.ي / $).'],
    ['- المصرف: المشقاص أو العمقي. يمكن ترك العمود فارغا واختيار المصرف من الشاشة.'],
    ['- المرجع: رقم العملية كما في كشف المصرف (يمنع تكرار الاستيراد).'],
    ['- الحساب المقابل: رقم الحساب من ورقة "الحسابات". اتركه فارغا إن لم تعرف، فيُستورد كمسودة على حساب الفروقات.'],
    ['- التحويل إلى الحساب الشخصي أو منه: الحساب المقابل ' + ACC.partnerAhmed + ' (جاري الشريك).'],
    ['- بيع عملة داخل المصرف (مصارفة): سطر في كل عملة، والحساب المقابل لكليهما ' + ACC.exchange + ' (وسيط الصرافة).'],
    ['- رسوم الطلاب المسجلة في النظام لا تُستورد مرة أخرى؛ تكتشفها الشاشة تلقائيا.'],
  ]);
  help['!cols'] = [{ wch: 110 }];
  XLSX.utils.book_append_sheet(wb, help, 'تعليمات');
  XLSX.writeFile(wb, 'قالب_استيراد_كشف_الحساب.xlsx');
}

export default function BankImport({ accounts }: { accounts: Accs }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const cutoff = cutoffOf(settings);
  const [bank, setBank] = useState<string>(ACC.mashqas);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const banks = accounts.cash;

  const resolveBank = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (!s) return bank;
    if (s.includes('مشقاص')) return ACC.mashqas;
    if (s.includes('عمقي') || s.includes('عقمي')) return ACC.omqi;
    const n = s.match(/^\d+/)?.[0];
    if (n && accounts.map.get(n)?.cash) return n;
    const byName = accounts.cash.find((a) => s.includes(a.name) || a.name.includes(s));
    return byName?.id || bank;
  };

  const onFile = async (file: File) => {
    setBusy(true);
    setFileName(file.name);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' });
      const hi = aoa.findIndex((r) => r.some((c) => String(c).includes('التاريخ')));
      if (hi < 0) throw new Error('لم يُعثر على صف العناوين (عمود "التاريخ"). استخدم قالب الاستيراد.');
      const head = aoa[hi].map((c) => String(c));
      const col = (...keys: string[]) => head.findIndex((h) => keys.some((k) => h.includes(k)));
      const C = {
        date: col('التاريخ'),
        ref: col('المرجع'),
        desc: col('البيان'),
        out: col('سحب', 'مدين'),
        in: col('إيداع', 'ايداع', 'دائن'),
        cur: col('العملة'),
        bank: col('المصرف', 'البنك'),
        counter: col('الحساب المقابل', 'التصنيف'),
        person: col('الشخص'),
        notes: col('ملاحظات'),
      };
      if (C.out < 0 && C.in < 0) throw new Error('لم يُعثر على عمودي السحب والإيداع.');

      // القيود الموجودة في نفس المصارف لاكتشاف التكرار
      const existing = new Map<string, FinEntry[]>();
      const loadBank = async (b: string) => {
        if (!existing.has(b)) {
          const s = await getDocs(query(collection(db, 'fin_entries'), where('cashAccount', '==', b)));
          existing.set(b, s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) })));
        }
        return existing.get(b)!;
      };

      const out: Row[] = [];
      const seen = new Set<string>();
      const pairs: { row: Row; e: FinEntry; score: number; days: number }[] = [];
      for (let r = hi + 1; r < aoa.length; r++) {
        const x = aoa[r];
        if (!x || x.every((c) => String(c).trim() === '')) continue;
        const date = parseDate(x[C.date]);
        const outAmt = C.out >= 0 ? toNum(x[C.out]) : 0;
        const inAmt = C.in >= 0 ? toNum(x[C.in]) : 0;
        const currency = (C.cur >= 0 ? parseCurrency(x[C.cur]) : null) || 'YER';
        const b = resolveBank(C.bank >= 0 ? x[C.bank] : '');
        const counterRaw = C.counter >= 0 ? String(x[C.counter] ?? '').match(/^\s*(\d+)/)?.[1] || '' : '';
        const counter = counterRaw && accounts.map.get(counterRaw) && !accounts.map.get(counterRaw)!.group ? counterRaw : '';
        const ref = C.ref >= 0 ? String(x[C.ref] ?? '').trim() : '';
        const desc = C.desc >= 0 ? String(x[C.desc] ?? '').trim() : '';
        const dir: 'in' | 'out' = inAmt > 0 ? 'in' : 'out';
        const amount = inAmt > 0 ? inAmt : outAmt;
        const key = ref ? ref.replace(/[^\w-]/g, '_').slice(0, 80) : hashKey(`${date}|${dir}|${amount}|${desc}`);
        let id = `bank_${b}_${currency}_${dir}_${key}`;
        if (seen.has(id)) id = `${id}_${r}`;
        seen.add(id);
        const row: Row = {
          i: r + 1,
          id,
          date: date || '',
          ref,
          desc,
          person: C.person >= 0 ? String(x[C.person] ?? '').trim() : '',
          notes: C.notes >= 0 ? String(x[C.notes] ?? '').trim() : '',
          amount,
          dir,
          currency,
          bank: b,
          counter,
          status: 'new',
          include: true,
        };
        if (!date || !amount || (inAmt > 0 && outAmt > 0)) {
          row.status = 'invalid';
          row.reason = !date ? 'تاريخ غير مفهوم' : !amount ? 'لا يوجد مبلغ' : 'سحب وإيداع في نفس السطر';
        } else if (date <= cutoff) {
          row.status = 'archive';
          row.reason = `قبل ${fmtDate(cutoff)}: موجود في الأرشيف`;
        } else {
          const list = await loadBank(b);
          if (list.some((e) => e.id === id)) row.status = 'exists';
          else {
            // مرشحون: قيد مسجل مسبقا (دفعة طالب/بيع/سند يدوي) بنفس المبلغ والعملة والاتجاه خلال 3 أيام
            const text = `${desc} ${C.person >= 0 ? String(x[C.person] ?? '') : ''}`;
            list
              .filter(
                (e) =>
                  e.source !== 'bank' &&
                  e.currency === currency &&
                  Math.abs(e.amount - amount) < 0.01 &&
                  (dir === 'in' ? e.type === 'receipt' : e.type === 'payment') &&
                  Math.abs((+new Date(e.date) - +new Date(date)) / 86400000) <= 3
              )
              .forEach((e) =>
                pairs.push({ row, e, score: nameScore(e.person || '', text), days: Math.abs(+new Date(e.date) - +new Date(date)) })
              );
          }
        }
        out.push(row);
      }
      // توزيع المطابقات: كل قيد موجود يطابق سطرا واحدا فقط، الأقرب اسما ثم تاريخا
      const usedE = new Set<string>();
      const usedR = new Set<Row>();
      pairs
        .sort((a, b) => b.score - a.score || a.days - b.days)
        .forEach(({ row, e }) => {
          if (usedE.has(e.id) || usedR.has(row)) return;
          usedE.add(e.id);
          usedR.add(row);
          row.status = 'match';
          row.reason = `${e.person || e.notes || ''} (${fmtDate(e.date)}${e.number ? `، سند ${e.number}` : ''})`;
        });
      out.forEach((row) => (row.include = row.status === 'new'));
      setRows(out);

    } catch (e) {
      toast(errorText(e), true);
      setRows(null);
    } finally {
      setBusy(false);
    }
  };

  const selected = rows?.filter((r) => r.include && r.status !== 'invalid') || [];
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    rows?.forEach((r) => (c[r.status] = (c[r.status] || 0) + 1));
    return c;
  }, [rows]);

  const doImport = async () => {
    if (!selected.length) return toast('لا توجد أسطر محددة للاستيراد', true);
    setBusy(true);
    try {
      const { by, agent } = actor(profile!);
      const need = {
        receipt: selected.filter((r) => r.dir === 'in').length,
        payment: selected.filter((r) => r.dir === 'out').length,
        journal: 0,
      };
      const start = agent ? null : await reserveNumbers(need);
      let rn = start?.receipt || 0;
      let pn = start?.payment || 0;
      const items = selected.map((r) => {
        const counter = r.counter || ACC.suspense;
        const status: 'posted' | 'draft' = agent || !r.counter ? 'draft' : 'posted';
        return {
          id: r.id,
          data: makeEntry({
            type: r.dir === 'in' ? 'receipt' : 'payment',
            number: start ? (r.dir === 'in' ? rn++ : pn++) : undefined,
            date: r.date,
            lines: simpleLines(r.dir, r.bank, counter, r.amount, r.currency, accounts.names),
            cashAccount: r.bank,
            person: r.person || undefined,
            notes: [r.desc, r.notes].filter(Boolean).join(' - ') || undefined,
            ref: r.ref || undefined,
            source: 'bank',
            status,
            by,
          }),
        };
      });
      const res = await writeEntries(items, new Set(), (d, t) => setProgress(`${d} / ${t}`));
      toast(`تم استيراد ${res.written} عملية${items.some((i) => i.data.status === 'draft') ? '، وبعضها مسودات بانتظار الاعتماد' : ''}`);
      setRows(null);
      setFileName('');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const setRow = (i: number, p: Partial<Row>) => setRows((rs) => rs!.map((r) => (r.i === i ? { ...r, ...p } : r)));

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="المصرف الافتراضي" hint="يُستخدم إذا كان عمود المصرف فارغا">
            <AccountPicker value={bank} onChange={setBank} accounts={banks} />
          </Field>
          <Field label="ملف Excel" hint="بصيغة قالب الاستيراد الموحد">
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={busy}
              className="block w-full text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-ink file:px-3 file:py-2 file:font-bold file:text-white"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onFile(f);
              }}
            />
          </Field>
          <div className="flex items-end">
            <Button variant="outline" onClick={() => downloadTemplate(accounts)}>تنزيل قالب الاستيراد (Excel)</Button>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted">
          يقبل كشف مصرف المشقاص أو العمقي بكل العملات في ملف واحد. العمليات حتى {fmtDate(cutoff)} تُتجاهل لأنها في الأرشيف، والمكرر يُكتشف تلقائيا.
          {profile?.role === 'ai_agent' && ' كل ما تستورده يُحفظ كمسودات باسم "ذكاء اصطناعي".'}
        </p>
      </Card>

      {busy && !rows && <Empty>جار قراءة الملف…</Empty>}
      {rows && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <div className="text-sm">
              <b>{fileName}</b> · {rows.length} سطر ·{' '}
              {Object.entries(counts).map(([k, v]) => `${STATUS_LABEL[k as Status]} ${v}`).join(' · ')}
            </div>
            <div className="flex items-center gap-2">
              {progress && <span className="text-sm text-muted">{progress}</span>}
              <Button variant="outline" onClick={() => setRows(null)}>إلغاء</Button>
              <Button onClick={doImport} busy={busy}>استيراد المحدد ({selected.length})</Button>
            </div>
          </div>
          {rows.length === 0 ? (
            <Empty>الملف فارغ.</Empty>
          ) : (
            <Table head={['', 'التاريخ', 'البيان', 'وارد', 'صادر', 'المصرف', 'الحساب المقابل', 'الحالة']}>
              {rows.map((r) => (
                <tr key={r.i} className={r.include ? '' : 'opacity-60'}>
                  <Td>
                    <input type="checkbox" checked={r.include} disabled={r.status === 'invalid'} onChange={(e) => setRow(r.i, { include: e.target.checked })} />
                  </Td>
                  <Td className="whitespace-nowrap">{r.date ? fmtDate(r.date) : '—'}</Td>
                  <Td className="max-w-xs">
                    <div className="truncate text-sm">{r.desc || r.person}</div>
                    {r.ref && <div className="ltr truncate text-right text-xs text-muted">{r.ref}</div>}
                  </Td>
                  <Td className="whitespace-nowrap text-emerald-700">{r.dir === 'in' ? `${num(r.amount)} ${CURRENCY_LABEL[r.currency]}` : ''}</Td>
                  <Td className="whitespace-nowrap text-red-700">{r.dir === 'out' ? `${num(r.amount)} ${CURRENCY_LABEL[r.currency]}` : ''}</Td>
                  <Td className="whitespace-nowrap text-sm">{accounts.names[r.bank] || r.bank}</Td>
                  <Td className="min-w-[14rem]">
                    <AccountPicker
                      value={r.counter}
                      onChange={(v) => setRow(r.i, { counter: v })}
                      accounts={accounts.leaves.filter((a) => a.active)}
                      placeholder="غير مصنف (مسودة)"
                    />
                  </Td>
                  <Td className="text-sm">
                    <Badge tone={r.status === 'new' ? 'green' : r.status === 'invalid' ? 'red' : r.status === 'match' ? 'amber' : 'gray'}>
                      {STATUS_LABEL[r.status]}
                    </Badge>
                    {r.reason && <div className="mt-1 max-w-[12rem] text-xs text-muted">{r.reason}</div>}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
    </div>
  );
}
