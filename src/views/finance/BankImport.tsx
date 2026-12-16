import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs, query, runTransaction, setDoc, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { ACC, cutoffOf, makeEntry, simpleLines } from '../../lib/finance';
import { actor, reserveNumbers } from '../../lib/finApi';
import { notify } from '../../lib/ops';
import { addDays, classify, lockKey, sourceKey, trustedRef, type Classified, type ExistingMove } from '../../lib/dedupe';
import { EXISTING_HEADERS, EXISTING_SHEET, MATCHED_SHEET, TEMPLATE_HEADERS, buildAIPrompt, existingSheetRows, movesFromEntries, type ImportScope } from '../../lib/bankImport';
import { CURRENCY_LABEL, fmtDate, nowISO, num, toISO, today } from '../../lib/format';
import type { FinCurrency, FinEntry } from '../../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Select, Table, Tabs, Td, errorText, toast } from '../../ui';
import { AccountPicker } from './common';
import type { useFinAccounts } from '../../lib/finHooks';
import { audit } from '../../lib/audit';

type Accs = ReturnType<typeof useFinAccounts>;
export { TEMPLATE_HEADERS };

type Status = Classified['status'] | 'archive' | 'check';
const STATUS_LABEL: Record<Status, string> = {
  new: 'جديد',
  duplicate: 'مكرر (مستورد أو مسجل)',
  conflict: 'تعارض مرجع',
  possible: 'مكرر محتمل',
  out_of_range: 'خارج النطاق',
  invalid: 'غير صالح',
  archive: 'ضمن فترة الأرشيف',
  check: 'الرصيد لا يتسلسل',
};
const REVIEW: Status[] = ['possible', 'conflict', 'out_of_range', 'check'];
type Decision = 'import' | 'link' | 'exclude' | 'pending';

interface Row {
  i: number;
  date: string;
  time: string;
  ref: string;
  desc: string;
  person: string;
  partyNo: string;
  notes: string;
  amount: number;
  dir: 'in' | 'out';
  currency: FinCurrency;
  counter: string;
  status: Status;
  reason?: string;
  match?: ExistingMove;
  linkable?: boolean;
  /** حسمها الذكاء الاصطناعي بأنها مسجلة مسبقا */
  aiMatched?: boolean;
  key: string;
  decision: Decision;
  balance?: number;
  sheet: string;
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

export async function downloadTemplate(accounts: Accs, ctx?: { scope: ImportScope; existing: ExistingMove[] }) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] } as any;
  const ws = XLSX.utils.aoa_to_sheet([
    TEMPLATE_HEADERS,
    ['2026-11-17', '8-12345678-1234567', 'تسديد رسوم دورة ... للطالب ...', '', 13500, 65310, 'YER', 'المشقاص', ACC.revInPerson, 'اسم الطالب', '', '10:42', '777000000'],
    ['2026-11-18', '8-87654321-7654321', 'تجديد اشتراك النت', 7000, '', 58310, 'YER', 'المشقاص', '312004', 'مزود الإنترنت', '', '', ''],
  ]);
  ws['!cols'] = [12, 22, 44, 12, 12, 12, 8, 10, 14, 22, 20, 8, 16].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws, 'الكشف');
  if (ctx) {
    const rowsX = existingSheetRows(ctx.existing, ctx.scope);
    const ex = XLSX.utils.aoa_to_sheet([
      [`العمليات المسجلة في النظام: ${ctx.scope.source} ${ctx.scope.account} (${ctx.scope.currency}) من ${ctx.scope.from} إلى ${ctx.scope.to} ±3 أيام — للمقارنة فقط، لا تُعدل`],
      EXISTING_HEADERS,
      ...rowsX,
    ]);
    ex['!cols'] = [26, 12, 20, 36, 12, 12, 8, 22, 14, 36].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ex, EXISTING_SHEET);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([TEMPLATE_HEADERS]), MATCHED_SHEET);
  }
  const accs = XLSX.utils.aoa_to_sheet([
    ['رقم الحساب', 'اسم الحساب', 'النوع'],
    ...accounts.leaves.filter((a) => a.active).map((a) => [a.number, a.name, a.kind === 'revenue' ? 'إيراد' : a.kind === 'expense' ? 'مصروف' : a.kind === 'asset' ? 'أصل' : 'حقوق/خصوم']),
  ]);
  accs['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, accs, 'الحسابات');
  const help = XLSX.utils.aoa_to_sheet([
    ['تعليمات تعبئة قالب استيراد كشف الحساب'],
    ['- كل سطر عملية واحدة من كشف المصرف. ضع المبلغ في عمود السحب (الصادر) أو الإيداع (الوارد) فقط.'],
    ['- مصرف المشقاص يصدر كشفا لكل عملة: املأ ملفا لكل كشف، والعملة نفسها في كل أسطره.'],
    ['- الرصيد: الرصيد بعد العملية كما في الكشف؛ يستخدمه النظام للتحقق من صحة النقل.'],
    ['- احذف أسطر المثال قبل الاستيراد.'],
    ['- التاريخ بصيغة 2026-11-17. العملة: SAR أو YER أو USD (أو ر.س / ر.ي / $).'],
    ['- المصرف: المشقاص أو العمقي. يمكن ترك العمود فارغا واختيار المصرف من الشاشة.'],
    ['- المرجع: رقم العملية كما في كشف المصرف (يمنع تكرار الاستيراد).'],
    ['- الحساب المقابل: رقم الحساب من ورقة "الحسابات". اتركه فارغا إن لم تعرف، فيُستورد كمسودة على حساب الفروقات.'],
    ['- التحويل إلى الحساب الشخصي أو منه: الحساب المقابل ' + ACC.partnerAhmed + ' (جاري الشريك).'],
    ['- بيع عملة داخل المصرف (مصارفة): سطر في كل عملة، والحساب المقابل لكليهما ' + ACC.exchange + ' (وسيط الصرافة).'],
    ['- رسوم الطلاب المسجلة في النظام لا تُستورد مرة أخرى؛ تكتشفها الشاشة تلقائيا.'],
    ['- المرجع يُكتب نصا كما هو (بالأصفار الأولى). العمودان الأخيران: الوقت (إن وجد) ورقم الطرف (إن وجد).'],
    ['- ورقة "مراجعة" (اختيارية): الحالات غير الواضحة أو خارج النطاق أو المشتبه بتكرارها، بنفس الأعمدة.'],
    ['- ورقة "' + EXISTING_SHEET + '": ما سجله النظام مسبقا للفترة (لا تُعدل). ما يطابقها من الكشف يوضع في ورقة "' + MATCHED_SHEET + '" مع رقم النظام في عمود "مطابق في النظام"، ولا يُستورد.'],
  ]);
  help['!cols'] = [{ wch: 110 }];
  XLSX.utils.book_append_sheet(wb, help, 'تعليمات');
  XLSX.writeFile(wb, ctx ? `قالب_استيراد_${ctx.scope.currency}_${ctx.scope.from}_${ctx.scope.to}.xlsx` : 'قالب_استيراد_كشف_الحساب.xlsx');
}

export default function BankImport({ accounts }: { accounts: Accs }) {
  const { profile } = useAuth();
  const settings = useSettings();
  const cutoff = cutoffOf(settings);
  const canLink = profile?.role !== 'ai_agent';
  const [bank, setBank] = useState<string>(ACC.mainBox);
  const [scope, setScope] = useState<ImportScope>({ source: 'مصرف المشقاص', account: '254304583', currency: 'YER', from: '', to: today() });
  const src = sourceKey(scope.source, scope.account, scope.currency);
  const [last, setLast] = useState<{ to: string; at: string; by: string } | null | undefined>(undefined);
  useEffect(() => {
    let off = false;
    setLast(undefined);
    getDocs(query(collection(db, 'imports'), where('source', '==', src)))
      .then((s) => {
        if (off) return;
        const l = s.docs.map((d) => d.data() as { to: string; at: string; by: string }).sort((a, b) => (b.to + b.at).localeCompare(a.to + a.at))[0] || null;
        setLast(l);
        setScope((sc) => (sc.from ? sc : { ...sc, from: l ? addDays(l.to, 1) : addDays(cutoff, 1) }));
      })
      .catch(() => !off && setLast(null));
    return () => {
      off = true;
    };
  }, [src, cutoff]);
  const scopeOk = !!(scope.source.trim() && scope.account.trim() && scope.from && scope.to && scope.from <= scope.to);
  const [showPrompt, setShowPrompt] = useState(false);
  const prompt = useMemo(() => buildAIPrompt(scope, accounts.leaves.filter((a) => a.active)), [scope, accounts.leaves]);
  const copyPrompt = async () => {
    if (!scopeOk) return toast('حدد المصدر والحساب والعملة والفترة أولا', true);
    try {
      await navigator.clipboard.writeText(prompt);
      toast('تم نسخ البرومت');
    } catch {
      setShowPrompt(true);
      toast('انسخ البرومت من المربع يدويا', true);
    }
  };
  const loadExisting = async () => {
    const es = await getDocs(query(collection(db, 'fin_entries'), where('accounts', 'array-contains', bank)));
    return movesFromEntries(es.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) })), bank, src);
  };
  const [tplBusy, setTplBusy] = useState(false);
  const getTemplate = async () => {
    if (!scopeOk) return toast('حدد المصدر والحساب والعملة والفترة أولا ليتضمن القالب العمليات المسجلة', true);
    setTplBusy(true);
    try {
      const existing = await loadExisting();
      await downloadTemplate(accounts, { scope, existing });
      toast(`نُزّل القالب ومعه ${existingSheetRows(existing, scope).length} عملية مسجلة في النظام للمقارنة`);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setTplBusy(false);
    }
  };
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [view, setView] = useState<'all' | 'review'>('all');

  const onFile = async (file: File) => {
    if (!scopeOk) return toast('حدد المصدر والحساب والعملة والفترة قبل رفع الملف', true);
    setBusy(true);
    setFileName(file.name);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
      // القيود الموجودة على الصندوق (كل المصادر: دفعات الدورات والمنتجات والخدمات والحاضنة والبوفيه واليدوي والمستورد والمعلق)
      const existing = await loadExisting();
      const systemIds = new Map(existing.map((m) => [m.id, m]));
      const out: Row[] = [];
      for (const sheetName of wb.SheetNames.filter((n) => !['الحسابات', 'تعليمات', EXISTING_SHEET].includes(n))) {
        const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: false, defval: '' });
        const hi = aoa.findIndex((r) => r.some((c) => String(c).includes('التاريخ')));
        if (hi < 0) continue;
        const head = aoa[hi].map((c) => String(c));
        const col = (...keys: string[]) => head.findIndex((h) => keys.some((k) => h.includes(k)));
        const C = {
          date: col('التاريخ'), ref: col('المرجع'), desc: col('البيان'), out: col('سحب', 'مدين'), in: col('إيداع', 'ايداع', 'دائن'),
          cur: col('العملة'), bal: col('الرصيد'), counter: col('الحساب المقابل', 'التصنيف'), person: col('الشخص'), notes: col('ملاحظات'),
          time: col('الوقت'), party: col('رقم الطرف'), matched: col('مطابق في النظام'),
        };
        if (C.out < 0 && C.in < 0) continue;
        const raw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, defval: '' });
        const get = (r: number, c: number) => (c >= 0 ? String(aoa[r]?.[c] ?? '').trim() : '');
        for (let r = hi + 1; r < aoa.length; r++) {
          const x = aoa[r];
          if (!x || x.every((c) => String(c).trim() === '')) continue;
          const date = parseDate(raw[r]?.[C.date]) || parseDate(x[C.date]);
          const outAmt = C.out >= 0 ? toNum(x[C.out]) : 0;
          const inAmt = C.in >= 0 ? toNum(x[C.in]) : 0;
          const currency = (C.cur >= 0 ? parseCurrency(x[C.cur]) : null) || (scope.currency as FinCurrency);
          const counterRaw = get(r, C.counter).match(/^\s*(\d+)/)?.[1] || '';
          const counter = counterRaw && accounts.map.get(counterRaw) && !accounts.map.get(counterRaw)!.group ? counterRaw : '';
          const dir: 'in' | 'out' = inAmt > 0 ? 'in' : 'out';
          const amount = inAmt > 0 ? inAmt : outAmt;
          const base = { date: date || '', dir, amount, currency, ref: get(r, C.ref), person: get(r, C.person), partyNo: get(r, C.party), desc: get(r, C.desc) };
          const row: Row = {
            ...base, i: out.length + 1, sheet: sheetName, time: get(r, C.time), notes: get(r, C.notes), counter, status: 'new', key: lockKey(src, base), decision: 'import',
            balance: get(r, C.bal) !== '' ? toNum(x[C.bal]) * (get(r, C.bal).startsWith('-') ? -1 : 1) : undefined,
          };
          const matchedId = get(r, C.matched);
          const sysMatch = matchedId ? systemIds.get(matchedId) : undefined;
          if (['8-12345678-1234567', '8-87654321-7654321'].includes(row.ref)) Object.assign(row, { status: 'invalid', reason: 'سطر مثال من القالب' });
          else if (matchedId || sheetName === MATCHED_SHEET) {
            // حسمها الذكاء الاصطناعي (بعد سؤالك) بأنها مسجلة مسبقا: لا تُستورد
            if (sysMatch && sysMatch.dir === dir && Math.abs(sysMatch.amount - amount) < 0.01)
              Object.assign(row, { status: 'duplicate', reason: `مطابقة مؤكدة في ملف الذكاء الاصطناعي: ${sysMatch.label || sysMatch.id}${!sysMatch.bankLinked && sysMatch.source !== 'bank' ? ' — تُربط بمرجع الكشف دون قيد جديد' : ''}`, match: sysMatch, linkable: !sysMatch.bankLinked && sysMatch.source !== 'bank', aiMatched: true });
            else Object.assign(row, { status: 'possible', reason: sysMatch ? `قيل إنها مطابقة لـ${sysMatch.label || matchedId} لكن المبلغ أو الاتجاه مختلف` : `رقم النظام «${matchedId || 'فارغ'}» غير موجود على هذا الصندوق`, match: sysMatch });
          }
          else if (!date || !amount || (inAmt > 0 && outAmt > 0)) Object.assign(row, { status: 'invalid', reason: !date ? 'تاريخ غير مفهوم' : !amount ? 'لا يوجد مبلغ' : 'سحب وإيداع في نفس السطر' });
          else if (currency !== scope.currency) Object.assign(row, { status: 'out_of_range', reason: `عملة ${currency} تختلف عن عملة الكشف المختارة` });
          else if (date <= cutoff) Object.assign(row, { status: 'archive', reason: `قبل ${fmtDate(cutoff)}: موجود في الأرشيف` });
          else {
            const c = classify(base, src, existing, { from: scope.from, to: scope.to });
            Object.assign(row, { status: c.status, reason: c.reason, match: c.match, linkable: c.linkable });
            if (sheetName === 'مراجعة' && row.status === 'new') Object.assign(row, { status: 'possible', reason: `أرسله الذكاء الاصطناعي للمراجعة${row.notes ? `: ${row.notes}` : ''}` });
          }
          // يدخل في المقارنة لاكتشاف التكرار داخل الملف نفسه (الصور المتداخلة)
          if (row.status !== 'invalid' && row.status !== 'archive')
            existing.push({ id: `row_${row.i}`, date: row.date, dir, amount, currency, ref: row.ref, person: row.person, desc: row.desc, importSource: src, source: 'bank', label: `سطر ${row.i} في الملف` });
          out.push(row);
        }
      }
      if (!out.length) throw new Error('لم يُعثر على أسطر. استخدم قالب الاستيراد (عمود "التاريخ" وعمودا السحب والإيداع).');
      // مفاتيح الاستيراد المحجوزة سابقا (تشمل الحركات المربوطة)
      await Promise.all(
        out.filter((r) => r.status === 'new' || r.status === 'possible').map(async (r) => {
          const k = await getDoc(doc(db, 'import_keys', r.key)).catch(() => null);
          if (k?.exists()) Object.assign(r, { status: 'duplicate', reason: `مفتاح الاستيراد محجوز سابقا (${k.data().entryId || ''})` });
        })
      );
      // تسلسل الرصيد
      let prev: number | undefined;
      out.forEach((row) => {
        if (row.status === 'invalid' || row.balance === undefined) return;
        if (prev !== undefined) {
          const expected = Math.round((prev + (row.dir === 'in' ? row.amount : -row.amount)) * 100) / 100;
          if (Math.abs(expected - row.balance) > 0.01 && row.status === 'new') Object.assign(row, { status: 'check', reason: `الرصيد في الملف ${num(row.balance)} والمتوقع ${num(expected)}` });
        }
        prev = row.balance;
      });
      out.forEach((r) => (r.decision = r.status === 'new' ? 'import' : REVIEW.includes(r.status) ? 'pending' : r.aiMatched && r.linkable && canLink ? 'link' : 'exclude'));
      setRows(out);
      setView(out.some((r) => r.decision === 'pending') ? 'review' : 'all');
    } catch (e) {
      toast(errorText(e), true);
      setRows(null);
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    rows?.forEach((r) => (c[r.status] = (c[r.status] || 0) + 1));
    return c;
  }, [rows]);
  const pending = rows?.filter((r) => r.decision === 'pending').length || 0;
  const toImport = rows?.filter((r) => r.decision === 'import') || [];
  const toLink = rows?.filter((r) => r.decision === 'link') || [];

  const doImport = async () => {
    if (!rows) return;
    if (pending) return toast(`قرر أولا في ${pending} سطر بقائمة المراجعة`, true);
    if (!toImport.length && !toLink.length) return toast('لا توجد أسطر للاستيراد أو الربط', true);
    setBusy(true);
    const batchId = `imp_${Date.now()}`;
    const { by, agent } = actor(profile!);
    let written = 0;
    let linked = 0;
    let skipped = 0;
    try {
      const start = agent ? null : await reserveNumbers({ receipt: toImport.filter((r) => r.dir === 'in').length, payment: toImport.filter((r) => r.dir === 'out').length, journal: 0 });
      let rn = start?.receipt || 0;
      let pn = start?.payment || 0;
      let n = 0;
      for (const r of [...toImport, ...toLink]) {
        setProgress(`${++n} / ${toImport.length + toLink.length}`);
        const keyRef = doc(db, 'import_keys', r.key);
        if (r.decision === 'link' && r.match) {
          const m = r.match;
          const ok = await runTransaction(db, async (tx) => {
            if ((await tx.get(keyRef)).exists()) return false;
            tx.set(keyRef, { entryId: m.id, linked: true, source: src, batch: batchId, ref: r.ref, at: nowISO(), by });
            tx.update(doc(db, 'fin_entries', m.id), { bankRef: r.ref || r.key, importKey: r.key, importBatch: batchId });
            return true;
          });
          ok ? linked++ : skipped++;
          continue;
        }
        const id = `bank_${r.key}`;
        const counter = r.counter || ACC.suspense;
        const notes = [r.desc, r.time && `الوقت ${r.time}`, r.partyNo && `رقم الطرف ${r.partyNo}`, r.notes].filter(Boolean).join(' - ');
        const data = makeEntry({
          type: r.dir === 'in' ? 'receipt' : 'payment',
          number: start ? (r.dir === 'in' ? rn++ : pn++) : undefined,
          date: r.date,
          lines: simpleLines(r.dir, bank, counter, r.amount, r.currency, accounts.names, r.date),
          cashAccount: bank,
          person: r.person || undefined,
          notes: notes || undefined,
          ref: r.ref || undefined,
          source: 'bank',
          status: 'draft',
          by,
          importSource: src,
          importBatch: batchId,
          importKey: r.key,
          // قرار «عملية مستقلة» لسطر مشتبه يبقى ظاهرا للمراجع
          ...(REVIEW.includes(r.status) ? { dupFlag: `قرار: عملية مستقلة رغم: ${r.reason || STATUS_LABEL[r.status]}` } : {}),
        });
        const ok = await runTransaction(db, async (tx) => {
          if ((await tx.get(keyRef)).exists()) return false;
          tx.set(keyRef, { entryId: id, source: src, batch: batchId, ref: r.ref, trusted: trustedRef(r.ref), at: nowISO(), by });
          tx.set(doc(db, 'fin_entries', id), data);
          return true;
        });
        ok ? written++ : skipped++;
      }
      const tally: Record<string, number> = {};
      rows.forEach((r) => (tally[r.status] = (tally[r.status] || 0) + 1));
      await setDoc(doc(db, 'imports', batchId), {
        source: src, sourceName: scope.source, account: scope.account, currency: scope.currency, from: scope.from, to: scope.to, cashAccount: bank,
        file: fileName, rows: rows.length, statuses: tally, written, linked, skipped,
        excluded: rows.filter((r) => r.decision === 'exclude').length, at: nowISO(), by,
      });
      void audit('finance', `استيراد كشف ${scope.source}`, { written, linked, skipped, file: fileName });
      toast(`استُورد ${written} عملية كمسودات، ورُبط ${linked}${skipped ? `، وتُخطي ${skipped} محجوز سابقا` : ''}`);
      await notify({ id: profile!.id, name: profile!.name }, 'finance', `استيراد ${scope.source}: ${written} عملية`, `${written} مسودة بانتظار التثبيت، ${linked} ربط بالموجود`, { link: 'finance/confirm' });
      setRows(null);
      setFileName('');
      setLast({ to: scope.to, at: nowISO(), by });
    } catch (e) {
      toast(`${errorText(e)} (كُتب ${written} قبل التوقف؛ إعادة الاستيراد لا تكررها)`, true);
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const setRow = (i: number, p: Partial<Row>) => setRows((rs) => rs!.map((r) => (r.i === i ? { ...r, ...p } : r)));
  const shown = rows?.filter((r) => (view === 'review' ? REVIEW.includes(r.status) : true)) || [];
  const money = (r: { dir: 'in' | 'out'; amount: number; currency: string }) => (
    <span className={r.dir === 'in' ? 'text-emerald-700' : 'text-red-700'}>{r.dir === 'in' ? 'وارد' : 'صادر'} {num(r.amount)} {CURRENCY_LABEL[r.currency as FinCurrency] || r.currency}</span>
  );

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="mb-3 font-extrabold">1. نطاق الاستيراد (قبل البرومت)</div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="المصدر"><Input value={scope.source} onChange={(e) => setScope({ ...scope, source: e.target.value })} /></Field>
          <Field label="رقم الحساب في المصدر"><Input value={scope.account} onChange={(e) => setScope({ ...scope, account: e.target.value })} /></Field>
          <Field label="العملة">
            <Select value={scope.currency} onChange={(e) => setScope({ ...scope, currency: e.target.value })}>
              <option value="YER">ريال يمني</option>
              <option value="SAR">ريال سعودي</option>
              <option value="USD">دولار</option>
            </Select>
          </Field>
          <Field label="من"><Input type="date" value={scope.from} onChange={(e) => setScope({ ...scope, from: e.target.value })} /></Field>
          <Field label="إلى"><Input type="date" value={scope.to} onChange={(e) => setScope({ ...scope, to: e.target.value })} /></Field>
          <Field label="الصندوق في النظام"><AccountPicker value={bank} onChange={setBank} accounts={accounts.cash} /></Field>
        </div>
        <p className="mt-2 text-sm text-muted">
          آخر استيراد لهذا المصدر:{' '}
          {last === undefined ? '…' : last ? <b>حتى {fmtDate(last.to)} ({last.by})</b> : 'لا يوجد'} · العمليات حتى {fmtDate(cutoff)} في الأرشيف.
        </p>
        <div className="mt-4 rounded-xl bg-brand-soft p-4">
          <div className="font-extrabold text-brand-dark">2. القالب والبرومت لأي ذكاء اصطناعي</div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" busy={tplBusy} disabled={!scopeOk} onClick={getTemplate}>تنزيل القالب مع العمليات المسجلة</Button>
            <Button size="sm" onClick={copyPrompt} disabled={!scopeOk}>نسخ البرومت</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowPrompt((v) => !v)}>{showPrompt ? 'إخفاء البرومت' : 'عرض البرومت'}</Button>
          </div>
          <p className="mt-2 text-xs text-ink-2">
            القالب يتضمن ورقة «{EXISTING_SHEET}» بكل ما سجله النظام على هذا الصندوق بعملة الكشف في الفترة ±3 أيام. ارفع القالب والكشف مع البرومت: يطابق الذكاء الاصطناعي كل عملية، ويضع المسجلة مسبقا في ورقة «{MATCHED_SHEET}» برقمها، ويسألك عن المشتبهات قبل أن يسلّم الملف.
          </p>
          {showPrompt && <textarea readOnly value={prompt} data-testid="ai-prompt" className="mt-3 h-64 w-full rounded-lg border border-line bg-white p-3 text-xs leading-6" />}
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Field label="3. ملف Excel العائد" hint="ورقة «الكشف» وورقة «مراجعة» إن وجدت">
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={busy || !scopeOk}
              className="block w-full text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-ink file:px-3 file:py-2 file:font-bold file:text-white"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onFile(f);
              }}
            />
          </Field>
          <p className="text-xs text-muted">المعاينة وحدها لا تنشئ أي قيد. كل ما يُستورد مسودة حتى يثبته المحاسب أو الإدارة.</p>
        </div>
      </Card>

      {busy && !rows && <Empty>جار قراءة الملف ومقارنته بالحركات الموجودة…</Empty>}
      {rows && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <div className="text-sm">
              <b>{fileName}</b> · {rows.length} سطر · {Object.entries(counts).map(([k, v]) => `${STATUS_LABEL[k as Status]} ${v}`).join(' · ')}
            </div>
            <div className="flex items-center gap-2">
              {progress && <span className="text-sm text-muted">{progress}</span>}
              <Button variant="outline" onClick={() => setRows(null)}>إلغاء</Button>
              <Button onClick={doImport} busy={busy} disabled={pending > 0}>
                {pending ? `بانتظار قرارك في ${pending}` : `استيراد ${toImport.length}${toLink.length ? ` وربط ${toLink.length}` : ''}`}
              </Button>
            </div>
          </div>
          <div className="p-3 pb-0">
            <Tabs value={view} onChange={(k) => setView(k as 'all' | 'review')} items={[{ key: 'all', label: `كل الأسطر (${rows.length})` }, { key: 'review', label: `قائمة المراجعة (${rows.filter((r) => REVIEW.includes(r.status)).length})` }]} />
          </div>
          {view === 'review' ? (
            !shown.length ? <Empty>لا توجد حالات للمراجعة.</Empty> : (
              <div className="space-y-3 p-3">
                {shown.map((r) => (
                  <div key={r.i} className="rounded-xl border border-line p-3 text-sm" data-review={r.i}>
                    <div className="mb-2 flex flex-wrap items-center gap-2"><Badge tone="amber">{STATUS_LABEL[r.status]}</Badge> <span className="text-muted">{r.reason}</span></div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg bg-bg p-2">
                        <div className="text-xs font-bold text-muted">السطر المستورد ({r.sheet} · {r.i})</div>
                        <div>{fmtDate(r.date)} {r.time} · {money(r)}</div>
                        <div className="ltr text-right text-xs">{r.ref || 'بلا مرجع'}</div>
                        <div>{r.person} {r.partyNo && `· ${r.partyNo}`}</div>
                        <div className="text-xs text-muted">{r.desc}</div>
                      </div>
                      <div className="rounded-lg bg-bg p-2">
                        <div className="text-xs font-bold text-muted">الموجود في النظام</div>
                        {r.match ? (
                          <>
                            <div>{fmtDate(r.match.date)} · {money(r.match)}</div>
                            <div className="ltr text-right text-xs">{r.match.ref || 'بلا مرجع'}</div>
                            <div>{r.match.label}</div>
                            <div className="text-xs text-muted">{r.match.desc}</div>
                          </>
                        ) : <div className="text-muted">لا يوجد مقابل</div>}
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {r.match && !r.match.id.startsWith('row_') && canLink && r.linkable !== false && r.status !== 'conflict' && (
                        <Button size="sm" variant={r.decision === 'link' ? 'dark' : 'outline'} onClick={() => setRow(r.i, { decision: 'link' })}>ربط بالموجود دون قيد جديد</Button>
                      )}
                      <Button size="sm" variant={r.decision === 'exclude' ? 'dark' : 'outline'} onClick={() => setRow(r.i, { decision: 'exclude' })}>استبعاد</Button>
                      <Button size="sm" variant={r.decision === 'import' ? 'dark' : 'outline'} onClick={() => setRow(r.i, { decision: 'import' })}>عملية مستقلة</Button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <Table head={['', 'التاريخ', 'البيان', 'المبلغ', 'الحساب المقابل', 'الحالة']}>
              {shown.map((r) => (
                <tr key={r.i} className={r.decision === 'import' || r.decision === 'link' ? '' : 'opacity-60'}>
                  <Td>
                    <input type="checkbox" checked={r.decision === 'import'} disabled={r.status !== 'new'} onChange={(e) => setRow(r.i, { decision: e.target.checked ? 'import' : 'exclude' })} />
                  </Td>
                  <Td className="whitespace-nowrap">{r.date ? fmtDate(r.date) : '—'}{r.time && <div className="text-xs text-muted">{r.time}</div>}</Td>
                  <Td className="max-w-xs">
                    <div className="truncate text-sm">{r.desc || r.person}</div>
                    {r.ref && <div className="ltr truncate text-right text-xs text-muted">{r.ref}</div>}
                  </Td>
                  <Td className="whitespace-nowrap">{money(r)}</Td>
                  <Td className="min-w-[14rem]">
                    <AccountPicker value={r.counter} onChange={(v) => setRow(r.i, { counter: v })} accounts={accounts.leaves.filter((a) => a.active)} placeholder="غير مصنف (حساب الفروقات)" />
                  </Td>
                  <Td className="text-sm">
                    <Badge tone={r.status === 'new' ? 'green' : r.status === 'invalid' || r.status === 'conflict' ? 'red' : REVIEW.includes(r.status) ? 'amber' : 'gray'}>{STATUS_LABEL[r.status]}</Badge>
                    {r.decision === 'pending' && <Badge tone="amber">بانتظار قرار</Badge>}
                    {r.decision === 'link' && <Badge tone="blue">ربط</Badge>}
                    {r.reason && <div className="mt-1 max-w-[14rem] text-xs text-muted">{r.reason}</div>}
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
