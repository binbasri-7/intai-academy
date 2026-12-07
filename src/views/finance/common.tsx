import { useEffect, useState } from 'react';
import { CURRENCY_LABEL, num, today } from '../../lib/format';
import { BASE_KEY, finCurrencies, monthName } from '../../lib/finance';
import { nameOf } from '../../lib/currency';
import type { FinAccount, FinCurrency } from '../../lib/types';
import { Input, Select, cx } from '../../ui';

/** اختيار حساب بالبحث بالرقم أو الاسم */
export function AccountPicker({
  value,
  onChange,
  accounts,
  placeholder = 'ابحث برقم الحساب أو اسمه',
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  accounts: FinAccount[];
  placeholder?: string;
  className?: string;
}) {
  const label = (a: FinAccount) => `${a.number} - ${a.name}`;
  const current = accounts.find((a) => a.id === value);
  const [text, setText] = useState(current ? label(current) : '');
  const [listId] = useState(() => 'acc' + Math.random().toString(36).slice(2, 8));
  useEffect(() => {
    setText(current ? label(current) : '');
  }, [value, current?.name]);
  const commit = (t: string) => {
    const n = t.split(' - ')[0].trim();
    const a = accounts.find((x) => x.number === n) || accounts.find((x) => x.name === t.trim());
    if (a) onChange(a.id);
    else if (!t.trim()) onChange('');
  };
  return (
    <>
      <Input
        className={cx(!current && text ? 'border-amber-400' : '', className)}
        list={listId}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          commit(e.target.value);
        }}
        onBlur={() => setText(current ? label(current) : text)}
      />
      <datalist id={listId}>
        {accounts.map((a) => (
          <option key={a.id} value={label(a)} />
        ))}
      </datalist>
    </>
  );
}

export function CurrencySelect({ value, onChange, list }: { value: FinCurrency; onChange: (c: FinCurrency) => void; list?: FinCurrency[] }) {
  const codes = list || finCurrencies();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as FinCurrency)}>
      {codes.map((c) => (
        <option key={c} value={c}>
          {nameOf(c)}
        </option>
      ))}
    </Select>
  );
}

export const thisMonth = () => today().slice(0, 7);

export function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export const FIRST_MONTH = '2026-01';

export function MonthSelect({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  const list = monthsBetween(FIRST_MONTH, thisMonth()).reverse();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className="sm:w-48">
      {list.map((m) => (
        <option key={m} value={m}>{monthName(m)}</option>
      ))}
    </Select>
  );
}

/** عرض مبالغ عدة عملات، ومعها المعادل بالسعودي إن وُجد */
export function Amounts({ v, empty = '—', className, withBase }: { v: Record<string, number>; empty?: string; className?: string; withBase?: boolean }) {
  const items = finCurrencies().filter((c) => Math.abs(v[c] || 0) > 0.004);
  if (!items.length) return <span className="text-muted">{empty}</span>;
  const showBase = withBase && v[BASE_KEY] !== undefined && !(items.length === 1 && items[0] === 'SAR');
  return (
    <span className={cx('inline-flex flex-col leading-tight', className)}>
      {items.map((c) => (
        <span key={c} className="whitespace-nowrap">
          <span className="ltr">{num(v[c])}</span> {CURRENCY_LABEL[c]}
        </span>
      ))}
      {showBase && (
        <span className="whitespace-nowrap text-xs text-muted">
          ≈ <span className="ltr">{num(v[BASE_KEY])}</span> {CURRENCY_LABEL.SAR}
        </span>
      )}
    </span>
  );
}
