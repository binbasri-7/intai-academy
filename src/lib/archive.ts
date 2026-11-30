/**
 * تحويل أرشيف النظام المحاسبي السابق (IBSTraderNet / SchoolsDBV4.5)
 * من الملف المضغوط intai-academy-accounting-extracted.zip — مجلد academy_only فقط.
 *
 * يعمل بالكامل داخل المتصفح، ولا تُرفع بيانات الأرشيف إلى GitHub ولا إلى ملفات الموقع.
 * معرف كل قيد ثابت (arch_<رقم القيد الأصلي>) فالترحيل آمن للتكرار.
 */
import { unzipSync, strFromU8 } from 'fflate';
import type { EntryLine, FinAccount, FinCurrency, FinEntry, EntryType } from './types';
import { ACC, BASE_ACCOUNTS, imbalance, kindOf, makeEntry } from './finance';

export const ARCHIVE_BY = 'الأرشيف (النظام السابق)';

interface Voucher {
  id: number;
  type: 'receiving' | 'spending' | 'simple_tie';
  voucherNumber: number;
  date: string;
  amount: number;
  currencyCode: FinCurrency;
  exchangeAmount?: number;
  exchangeCurrencyCode?: FinCurrency;
  accountNumber?: number;
  accountName?: string;
  counterAccountNumber?: number;
  counterAccountName?: string;
  debitAccountNumber?: number;
  creditAccountNumber?: number;
  person: string | null;
  notes: string | null;
  refNumber: string | null;
  entryId: number;
  enterTime: string;
}
interface JE {
  id: number;
  entryNumber: number;
  documentName: string;
  recordNumber: number;
  date: string;
  notes: string | null;
  enterTime: string;
}
interface JL {
  entryId: number;
  accountNumber: number;
  accountName: string;
  amount: number;
  currencyCode: FinCurrency;
  mainCurrencyAmount_SAR: number;
  notes: string | null;
}
interface ChartRow {
  id: number;
  accountNumber: number;
  fatherNumber: number;
  accountName: string;
  accountType: string;
}

export interface ArchiveSummaryFile {
  academyBranch3_Summary?: {
    receivingCount: number;
    spendingCount: number;
    simpleTiesCount: number;
    journalEntriesCount: number;
    receivingTotalsByCurrency: Record<string, number>;
    spendingTotalsByCurrency: Record<string, number>;
    dateRange: { from: string; to: string };
  };
}

export interface ArchiveResult {
  accounts: FinAccount[];
  entries: { id: string; data: Omit<FinEntry, 'id'> }[];
  counters: { receipt: number; payment: number; journal: number };
  /** سندات القبض الأصلية (للمطابقة مع دفعات الطلاب) */
  receipts: { id: string; date: string; amount: number; currency: FinCurrency; person: string; notes: string; counter: string }[];
  checks: { label: string; expected: string; actual: string; ok: boolean }[];
  skipped: string[];
  cashBalances: Record<string, Partial<Record<FinCurrency, number>>>;
  dateRange: { from: string; to: string };
}

/** قراءة الملف المضغوط واستخراج ملفات academy_only */
export function readArchiveZip(buf: ArrayBuffer) {
  const files = unzipSync(new Uint8Array(buf));
  const get = (name: string) => {
    const key = Object.keys(files).find((k) => k.endsWith(`academy_only/${name}.json`) || (name === 'SUMMARY' && k.endsWith('SUMMARY.json')));
    if (!key) throw new Error(`الملف ${name} غير موجود في الأرشيف. اختر الملف المضغوط الأصلي (intai-academy-accounting-extracted.zip).`);
    return JSON.parse(strFromU8(files[key]).replace(/^﻿/, ''));
  };
  return {
    receiving: get('receiving') as Voucher[],
    spending: get('spending') as Voucher[],
    simpleTies: get('simple_ties') as Voucher[],
    journal: get('journal_entries') as JE[],
    lines: get('journal_entry_lines') as JL[],
    chart: get('accounts_chart') as ChartRow[],
    summary: get('SUMMARY') as ArchiveSummaryFile,
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const isPL = (num: string) => num.startsWith('3') || num.startsWith('4');

export function convertArchive(a: ReturnType<typeof readArchiveZip>): ArchiveResult {
  const skipped: string[] = [];

  /* ---------- دليل الحسابات: الحسابات المستخدمة وآباؤها + الأساسية ---------- */
  const byNo = new Map(a.chart.map((c) => [String(c.accountNumber), c]));
  const used = new Set(a.lines.map((l) => String(l.accountNumber)));
  const need = new Set<string>();
  used.forEach((n) => {
    let c = byNo.get(n);
    while (c && c.accountNumber !== 0) {
      need.add(String(c.accountNumber));
      c = c.fatherNumber === -1 ? undefined : byNo.get(String(c.fatherNumber));
    }
  });
  const accounts = new Map<string, FinAccount>();
  need.forEach((n) => {
    const c = byNo.get(n)!;
    const parent = c.fatherNumber > 0 ? String(c.fatherNumber) : null;
    accounts.set(n, {
      id: n,
      number: n,
      name: c.accountName.trim(),
      parent,
      kind: kindOf(n),
      group: c.accountType === 'رئيسي',
      active: true,
      archiveId: c.id,
      ...(n.startsWith('1211') && c.accountType !== 'رئيسي' ? { cash: 'box' as const } : {}),
    });
  });
  BASE_ACCOUNTS.forEach((b) => {
    if (!accounts.has(b.number)) accounts.set(b.number, { ...b, id: b.number });
    else if (b.cash) accounts.set(b.number, { ...accounts.get(b.number)!, cash: b.cash });
  });
  const names: Record<string, string> = {};
  accounts.forEach((v, k) => (names[k] = v.name));

  /* ---------- القيود ---------- */
  const vouchers = new Map<number, Voucher>();
  [...a.receiving, ...a.spending, ...a.simpleTies].forEach((v) => vouchers.set(v.entryId, v));
  const linesBy = new Map<number, JL[]>();
  a.lines.forEach((l) => linesBy.set(l.entryId, [...(linesBy.get(l.entryId) || []), l]));

  const entries: ArchiveResult['entries'] = [];
  const receipts: ArchiveResult['receipts'] = [];
  let maxJournal = 0;

  for (const je of a.journal) {
    const jl = linesBy.get(je.id) || [];
    if (!jl.length) {
      skipped.push(`القيد رقم ${je.entryNumber} (${je.documentName}، ${je.date}) بلا أسطر في الأرشيف — لم يُرحل`);
      continue;
    }
    const v = vouchers.get(je.id);
    let lines: EntryLine[] = jl.map((l) => ({
      account: String(l.accountNumber),
      accountName: names[String(l.accountNumber)] || l.accountName,
      currency: l.currencyCode,
      debit: l.amount < 0 ? r2(-l.amount) : 0,
      credit: l.amount > 0 ? r2(l.amount) : 0,
      ...(l.notes ? { note: l.notes.slice(0, 200) } : {}),
    }));

    let type: EntryType = 'journal';
    let cashAccount: string | undefined;
    let archiveSAR: number | undefined;

    if (v && (v.type === 'receiving' || v.type === 'spending')) {
      type = v.type === 'receiving' ? 'receipt' : 'payment';
      cashAccount = String(v.accountNumber);
      const counter = String(v.counterAccountNumber);
      if (v.exchangeCurrencyCode && v.exchangeCurrencyCode !== v.currencyCode) {
        archiveSAR = v.exchangeCurrencyCode === 'SAR' ? v.exchangeAmount : undefined;
        // الإيراد والمصروف يُعاد إثباتهما بعملة السند الأصلية (قرار الإدارة)
        if (isPL(counter)) {
          lines = lines.map((l) =>
            l.account === counter
              ? {
                  ...l,
                  currency: v.currencyCode,
                  debit: l.debit ? v.amount : 0,
                  credit: l.credit ? v.amount : 0,
                }
              : l
          );
        }
      }
    } else if (v && v.type === 'simple_tie') {
      const d = String(v.debitAccountNumber);
      const c = String(v.creditAccountNumber);
      if (d.startsWith('1211') && c.startsWith('1211')) type = 'transfer';
    }

    // ما بقي غير متوازن بعملته (تحويل بين عملتين) يُوازن عبر حساب وسيط الصرافة
    const diff = imbalance(lines);
    const diffKeys = Object.keys(diff) as FinCurrency[];
    if (diffKeys.length) {
      if (type === 'journal' || type === 'transfer') type = 'exchange';
      diffKeys.forEach((cur) => {
        const d = diff[cur]!;
        lines.push({
          account: ACC.exchange,
          accountName: names[ACC.exchange],
          currency: cur,
          debit: d < 0 ? r2(-d) : 0,
          credit: d > 0 ? r2(d) : 0,
          note: 'موازنة فرق العملة (مصارفة)',
        });
      });
    }

    const number = v ? v.voucherNumber : je.recordNumber;
    if (!v || v.type === 'simple_tie') maxJournal = Math.max(maxJournal, number || 0);

    const id = `arch_${je.id}`;
    entries.push({
      id,
      data: makeEntry({
        type,
        number,
        date: je.date,
        lines,
        cashAccount,
        person: v?.person?.trim() || undefined,
        notes: (v?.notes || je.notes || '').trim() || undefined,
        ref: v?.refNumber || undefined,
        source: 'archive',
        status: 'posted',
        by: ARCHIVE_BY,
        archiveSAR,
        createdAt: (v?.enterTime || je.enterTime || je.date).replace(' ', 'T'),
      }),
    });

    if (v?.type === 'receiving') {
      receipts.push({
        id,
        date: v.date,
        amount: v.amount,
        currency: v.currencyCode,
        person: (v.person || '').trim(),
        notes: (v.notes || '').trim(),
        counter: String(v.counterAccountNumber),
      });
    }
  }

  /* ---------- التحقق مقابل SUMMARY.json ---------- */
  const s = a.summary.academyBranch3_Summary;
  const total = (list: Voucher[], cur: string) => r2(list.filter((x) => x.currencyCode === cur).reduce((t, x) => t + x.amount, 0));
  const checks: ArchiveResult['checks'] = [];
  const add = (label: string, expected: number | string, actual: number | string) =>
    checks.push({ label, expected: String(expected), actual: String(actual), ok: String(expected) === String(actual) });
  if (s) {
    add('عدد سندات القبض', s.receivingCount, a.receiving.length);
    add('عدد سندات الصرف', s.spendingCount, a.spending.length);
    add('عدد القيود البسيطة', s.simpleTiesCount, a.simpleTies.length);
    add('عدد القيود الكلي', s.journalEntriesCount, a.journal.length);
    ['SAR', 'YER', 'USD'].forEach((c) => {
      add(`مجموع القبض ${c}`, r2(s.receivingTotalsByCurrency[c] || 0), total(a.receiving, c));
      add(`مجموع الصرف ${c}`, r2(s.spendingTotalsByCurrency[c] || 0), total(a.spending, c));
    });
  }
  const unbalanced = entries.filter((e) => Object.keys(imbalance(e.data.lines)).length).length;
  add('قيود غير متوازنة بعد التحويل', 0, unbalanced);
  add('القيود المجهزة للترحيل', a.journal.length - skipped.length, entries.length);

  /* ---------- أرصدة الصناديق في نهاية الأرشيف ---------- */
  const cashBalances: ArchiveResult['cashBalances'] = {};
  entries.forEach((e) =>
    e.data.lines.forEach((l) => {
      if (!l.account.startsWith('1211')) return;
      const b = (cashBalances[l.account] ||= {});
      b[l.currency] = r2((b[l.currency] || 0) + l.debit - l.credit);
    })
  );

  const maxNo = (list: Voucher[]) => Math.max(0, ...list.map((x) => x.voucherNumber));
  const dates = a.journal.map((j) => j.date).sort();
  return {
    accounts: [...accounts.values()],
    entries,
    counters: {
      receipt: maxNo(a.receiving) + 1,
      payment: maxNo(a.spending) + 1,
      journal: Math.max(maxJournal, maxNo(a.simpleTies)) + 1,
    },
    receipts,
    checks,
    skipped,
    cashBalances,
    dateRange: { from: dates[0], to: dates[dates.length - 1] },
  };
}
