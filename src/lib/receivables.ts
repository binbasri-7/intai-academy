import { useMemo } from 'react';
import { useCollection } from './store';
import { accountTotals } from './format';
import { debtRemaining } from './ops';
import type { Account, Debt, Enrollment, FinCurrency, Order, Sale } from './types';

export interface Due {
  key: string;
  kind: 'student' | 'customer' | 'sale' | 'debt';
  name: string;
  phone?: string;
  amount: number;
  currency: FinCurrency;
  reason: string;
  link: string;
  date?: string;
}

export const DUE_KIND: Record<Due['kind'], string> = { student: 'رسوم طالب', customer: 'خدمة عميل', sale: 'منتج', debt: 'دين' };

/** كل ما هو مستحق لنا ولم يُسدد: رسوم الطلاب، طلبات العملاء، المبيعات الآجلة، الديون */
export function useReceivables(enabled = true, withFees = true) {
  const accounts = useCollection<Account>('accounts', [], enabled && withFees);
  const enrollments = useCollection<Enrollment>('enrollments', [], enabled && withFees);
  const orders = useCollection<Order>('orders', [], enabled);
  const sales = useCollection<Sale>('sales', [], enabled);
  const debts = useCollection<Debt>('debts', [], enabled);
  const list = useMemo(() => {
    const out: Due[] = [];
    const enr = new Map(enrollments.data.map((e) => [e.id, e]));
    accounts.data.forEach((a) => {
      const r = accountTotals(a).remaining;
      const e = enr.get(a.id);
      if (r > 0.004 && e)
        out.push({ key: `s_${a.id}`, kind: 'student', name: e.studentName, phone: e.studentPhone, amount: r, currency: a.currency, reason: `رسوم ${e.courseName}`, link: `courses/${e.courseId}` });
    });
    orders.data.forEach((o) => {
      const r = o.total - o.paid;
      if (r > 0.004) out.push({ key: `o_${o.id}`, kind: 'customer', name: o.customerName, phone: o.customerPhone, amount: r, currency: o.currency, reason: o.service, link: `customers/${o.customerId}`, date: o.date });
    });
    sales.data.forEach((s) => {
      const r = s.total - s.paid;
      if (r > 0.004)
        out.push({ key: `p_${s.id}`, kind: 'sale', name: s.buyer, phone: s.customerPhone, amount: r, currency: s.currency, reason: `شراء ${s.productName}`, link: s.customerId ? `customers/${s.customerId}` : 'products', date: s.date });
    });
    debts.data.forEach((d) => {
      if (d.direction !== 'in' || d.status === 'requested') return;
      const r = debtRemaining(d);
      if (r > 0.004) out.push({ key: `d_${d.id}`, kind: 'debt', name: d.party, phone: d.phone, amount: r, currency: d.currency, reason: d.reason, link: 'finance', date: d.dueDate || d.date });
    });
    return out.sort((a, b) => b.amount - a.amount);
  }, [accounts.data, enrollments.data, orders.data, sales.data, debts.data]);
  const totals = useMemo(() => {
    const t: Partial<Record<FinCurrency, number>> = {};
    list.forEach((d) => (t[d.currency] = Math.round(((t[d.currency] || 0) + d.amount) * 100) / 100));
    return t;
  }, [list]);
  return { list, totals, debts: debts.data, loading: accounts.loading || orders.loading || sales.loading || debts.loading };
}
