/**
 * اختبارات تكامل على المحاكي (Auth + Firestore) بالقواعد الحقيقية ودوال النظام الفعلية.
 * تُشغَّل بـ: npm run test:integration
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDoc, getDocs, collection, query, setDoc, where } from 'firebase/firestore';
import { auth, db, usernameToEmail } from '../../src/lib/firebase';
import { DEFAULT_SETTINGS } from '../../src/lib/api';
import { createCustomer } from '../../src/lib/peopleApi';
import { DEFAULT_TARIFF, type Tariff } from '../../src/lib/incubator';
import { confirmExit, confirmSeatPrice, coverageFor, createMember, payLaterDebt, previewSettlement, requestExit, saveTariff, startSeatSession, type IncSession } from '../../src/lib/incApi';
import { addPurchase, boxMove, saveItem } from '../../src/lib/bufApi';
import { approveEntry, rejectEntry } from '../../src/lib/finApi';
import type { FinEntry } from '../../src/lib/types';

let env: RulesTestEnvironment;
const uids: Record<string, string> = {};
const ROLES = ['admin', 'accountant', 'secretary'] as const;
const me = (r: string) => ({ id: uids[r], name: r });
const as = async (r: string) => {
  await signOut(auth).catch(() => {});
  await signInWithEmailAndPassword(auth, usernameToEmail(`t_${r}`), 'pass1234');
};
const settings = { ...DEFAULT_SETTINGS };

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-intai', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
  await env.clearFirestore();
  for (const r of ROLES) {
    const email = usernameToEmail(`t_${r}`);
    const cred = await createUserWithEmailAndPassword(auth, email, 'pass1234').catch(() => signInWithEmailAndPassword(auth, email, 'pass1234'));
    uids[r] = cred.user.uid;
  }
  await env.withSecurityRulesDisabled(async (c) => {
    const d = c.firestore();
    for (const r of ROLES) await setDoc(doc(d, 'users', uids[r]), { role: r, active: true, name: r, username: `t_${r}` });
    await setDoc(doc(d, 'counters', 'fin'), { receipt: 100, payment: 50, journal: 10 });
  });
}, 60000);
afterAll(async () => {
  await signOut(auth).catch(() => {});
  await env?.cleanup();
});

describe('حاضنة الأعمال: من البدء حتى الإشعار والسداد', () => {
  let tariff: Tariff;
  let customer: { id: string; name: string };
  let sessionId = '';

  it('التعرفة لا تُشغل قبل تأكيد الإدارة لسعر المقعد', async () => {
    await as('admin');
    const t = { ...DEFAULT_TARIFF, effectiveFrom: '2026-01-01T00:00', open: '00:00', close: '23:59', workdays: [0, 1, 2, 3, 4, 5, 6], seatConfirmed: false };
    const id = await saveTariff(me('admin'), t as Omit<Tariff, 'id'>);
    tariff = { ...(t as Omit<Tariff, 'id'>), id: typeof id === 'string' ? id : (id as any).id } as Tariff;
    if (!tariff.id) {
      const s = await getDocs(collection(db, 'inc_tariffs'));
      tariff.id = s.docs[0].id;
    }
    await as('secretary');
    customer = await createCustomer('secretary', { name: 'سالم أحمد', phone: '777123456' });
    await createMember(me('secretary'), customer as any);
    await expect(startSeatSession(me('secretary'), customer, 'T1S1', null, tariff)).rejects.toThrow('لم تؤكده');
    await expect(confirmSeatPrice(me('secretary'), tariff.id)).rejects.toThrow();
    await as('admin');
    await confirmSeatPrice(me('admin'), tariff.id);
    tariff.seatConfirmed = true;
  });

  it('بدء الجلسة بوقت الخادم، ومنع حجز المقعد أو الشخص مرتين', async () => {
    await as('secretary');
    await startSeatSession(me('secretary'), customer, 'T1S1', null, tariff);
    const s = await getDocs(query(collection(db, 'inc_sessions'), where('customerId', '==', customer.id)));
    expect(s.size).toBe(1);
    sessionId = s.docs[0].id;
    expect(s.docs[0].data().startAt).toBeTruthy();
    await expect(startSeatSession(me('secretary'), customer, 'T1S2', null, tariff)).rejects.toThrow();
    const other = await createCustomer('secretary', { name: 'خالد', phone: '777999888' });
    await expect(startSeatSession(me('secretary'), other, 'T1S1', null, tariff)).rejects.toThrow();
  });

  it('الخروج: الحد الأدنى 60 دقيقة = 1,000، دفع جزئي ثم متبقٍ، وتأكيد متكرر لا يكرر', async () => {
    const closing = await requestExit(sessionId);
    expect(closing.status).toBe('closing');
    const cov = await coverageFor(customer.id, new Date().toISOString());
    const pv = previewSettlement(closing as IncSession, cov, { paidNow: 600, useSubscription: true, useGifts: true, usePaidMinutes: true, useWallet: true });
    expect(pv.charge.billed).toBe(60);
    expect(pv.st.gross).toBe(1000);
    const o = { paidNow: 600, method: 'نقد', useSubscription: true, useGifts: true, usePaidMinutes: true, useWallet: true, opId: 'op-exit-1' };
    await confirmExit(me('secretary'), sessionId, o, settings);
    await confirmExit(me('secretary'), sessionId, o, settings);
    const s = (await getDoc(doc(db, 'inc_sessions', sessionId))).data() as IncSession;
    expect(s.status).toBe('closed');
    expect(s.voucherNo).toBe(1);
    expect(s.debt).toBe(400);
    const c = (await getDoc(doc(db, 'counters', 'inc'))).data()!;
    expect(c.voucher).toBe(2);
    expect((await getDoc(doc(db, 'inc_locks', 'seat_T1S1'))).exists()).toBe(false);
    await payLaterDebt(me('secretary'), sessionId, 400, 'نقد', settings, 'op-debt-1');
    const s2 = (await getDoc(doc(db, 'inc_sessions', sessionId))).data() as IncSession;
    expect(s2.debtPaid).toBe(400);
  });

  it('القيود مسودات؛ المحاسب يثبت أو يرفض بسبب، والموظف لا يثبت', async () => {
    await as('accountant');
    const es = (await getDocs(query(collection(db, 'fin_entries'), where('source', '==', 'incubator')))).docs.map((d) => ({ id: d.id, ...(d.data() as FinEntry) }));
    expect(es.length).toBeGreaterThanOrEqual(2);
    expect(es.every((e) => e.status === 'draft')).toBe(true);
    const receipt = es.find((e) => e.type === 'receipt' && e.amount === 600)!;
    expect(receipt.cashAccount).toBe('1211003');
    await as('secretary');
    await expect(approveEntry(receipt.id, 'secretary')).rejects.toThrow();
    await as('accountant');
    await approveEntry(receipt.id, 'accountant');
    await approveEntry(receipt.id, 'accountant'); // متكرر بلا أثر
    expect(((await getDoc(doc(db, 'fin_entries', receipt.id))).data() as FinEntry).status).toBe('posted');
    const other = es.find((e) => e.id !== receipt.id)!;
    await expect(rejectEntry(other.id, 'accountant', '')).rejects.toThrow();
    await rejectEntry(other.id, 'accountant', 'اختبار الرفض');
    expect(((await getDoc(doc(db, 'fin_entries', other.id))).data() as FinEntry).status).toBe('rejected');
  });
});

describe('البوفيه: صندوق منفصل وتمويل الأكاديمية', () => {
  it('شراء تموله الأكاديمية ثم سداد جزئي: النقد والتمويل والصافي', async () => {
    await as('secretary');
    await saveItem(me('secretary'), { name: 'ماء', category: 'مشروبات', unit: 'حبة', precision: 0, mode: 'sale', prices: [{ from: '2026-01-01', price: 200, by: 'x' }], alert: 0, active: true } as any);
    const item = (await getDocs(collection(db, 'buf_items'))).docs[0];
    await addPurchase(me('secretary'), { date: '2026-12-15', funding: 'academy', lines: [{ itemId: item.id, name: 'ماء', qty: 10, totalCost: 1000, unitCost: 100 }] }, undefined, 'pur-1');
    await addPurchase(me('secretary'), { date: '2026-12-15', funding: 'academy', lines: [{ itemId: item.id, name: 'ماء', qty: 10, totalCost: 1000, unitCost: 100 }] }, undefined, 'pur-1'); // نفس العملية
    const it = (await getDoc(doc(db, 'buf_items', item.id))).data()!;
    expect(it.stock).toBe(10);
    let st = (await getDoc(doc(db, 'buf_state', 'main'))).data()!;
    expect(st.funding).toBe(1000);
    expect(st.cash).toBe(0);
    await expect(boxMove(me('secretary'), 'repay', 100, 'سداد', 'mv-1')).rejects.toThrow();
    await as('accountant');
    const ents = (await getDocs(query(collection(db, 'fin_entries'), where('source', '==', 'buffet')))).docs.map((d) => d.data() as FinEntry);
    expect(ents.every((e) => e.status === 'draft')).toBe(true);
    expect(ents.some((e) => e.lines.some((l) => l.account === '1211001' || l.account === '1211003'))).toBe(false);
    st = (await getDoc(doc(db, 'buf_state', 'main'))).data()!;
    expect(st.cash - st.funding).toBe(-1000);
  });
});
