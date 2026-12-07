import { useMemo } from 'react';
import { useCollection } from './store';
import { applyEntries } from './finance';
import type { Balances, FinAccount, FinEntry, FinMonth } from './types';

export function useFinAccounts() {
  const q = useCollection<FinAccount>('fin_accounts');
  const list = useMemo(() => [...q.data].sort((a, b) => a.number.localeCompare(b.number)), [q.data]);
  const map = useMemo(() => new Map(list.map((a) => [a.id, a])), [list]);
  const leaves = useMemo(() => list.filter((a) => !a.group), [list]);
  const cash = useMemo(() => list.filter((a) => a.cash && !a.group), [list]);
  const names = useMemo(() => Object.fromEntries(list.map((a) => [a.id, a.name])), [list]);
  return { ...q, list, map, leaves, cash, names };
}

export function useFinMonths() {
  const q = useCollection<FinMonth>('fin_months');
  const map = useMemo(() => new Map(q.data.map((m) => [m.id, m])), [q.data]);
  /** آخر شهر مقفل (الأشهر تُقفل بالتسلسل) */
  const lastLocked = useMemo(
    () => q.data.filter((m) => m.locked).map((m) => m.id).sort().pop() || null,
    [q.data]
  );
  return { ...q, map, lastLocked };
}

/**
 * الأرصدة الحالية لكل حساب وعملة = أرصدة إقفال آخر شهر مقفل + قيود الأشهر المفتوحة فقط.
 * بهذا لا تُقرأ قيود الأشهر المقفلة مرة أخرى (توفير القراءات في الخطة المجانية).
 */
export function useBalances(enabled = true) {
  const months = useFinMonths();
  const last = months.lastLocked;
  const ready = enabled && !months.loading;
  const open = useCollection<FinEntry>('fin_entries', last ? [['month', '>', last]] : [], ready);
  const balances: Balances = useMemo(
    () => applyEntries((last && months.map.get(last)?.closing) || {}, open.data),
    [last, months.map, open.data]
  );
  return { balances, loading: months.loading || open.loading, lastLocked: last, openEntries: open.data, error: open.error || months.error };
}

export const useMonthEntries = (month: string, enabled = true) =>
  useCollection<FinEntry>('fin_entries', [['month', '==', month]], enabled && !!month);

export const useYearEntries = (year: string, enabled = true) =>
  useCollection<FinEntry>('fin_entries', [['month', '>=', `${year}-01`], ['month', '<=', `${year}-12`]], enabled && !!year);

export const useDrafts = (enabled = true) => useCollection<FinEntry>('fin_entries', [['status', '==', 'draft']], enabled);

export const useAccountEntries = (account: string) =>
  useCollection<FinEntry>('fin_entries', [['accounts', 'array-contains', account]], !!account);

/* ---------- دليل العملات ---------- */
import { useEffect as useEffectC, useSyncExternalStore as useSESC } from 'react';
import { currenciesVersion, onCurrenciesChange, setCurrencies, type CurrencyDef } from './currency';

/** يحمّل دليل العملات من قاعدة البيانات ويحدّث السجل العام (مرة واحدة في التطبيق) */
export function useCurrencySync(enabled: boolean) {
  const q = useCollection<CurrencyDef>('currencies', [], enabled);
  useEffectC(() => {
    if (q.data.length) setCurrencies(q.data);
  }, [q.data]);
  return useSESC(onCurrenciesChange, currenciesVersion);
}
