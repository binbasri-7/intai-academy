import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, deleteDoc, deleteField, doc, getDoc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

let env: RulesTestEnvironment;
const ROLES = ['admin', 'deputy', 'accountant', 'registrar', 'secretary', 'trainer', 'ai_agent'] as const;
const as = (role: (typeof ROLES)[number]) => env.authenticatedContext(role).firestore();

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-intai',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    for (const r of ROLES) await setDoc(doc(db, 'users', r), { role: r, active: true, name: r });
    await setDoc(doc(db, 'counters', 'inc'), { member: 1, voucher: 1 });
    await setDoc(doc(db, 'inc_sessions', 'open1'), { status: 'open', startAt: Timestamp.fromMillis(1), customerId: 'c1' });
    await setDoc(doc(db, 'inc_sessions', 'closed1'), { status: 'closed', startAt: Timestamp.fromMillis(1), endAt: Timestamp.fromMillis(2), debt: 500, debtPaid: 0 });
    await setDoc(doc(db, 'buf_counts', 'done'), { status: 'confirmed' });
    await setDoc(doc(db, 'inc_locks', 'seat_T1S1'), { sessionId: 'x' });
  });
});

describe('حاضنة الأعمال', () => {
  it('السكرتير يبدأ جلسة بوقت الخادم فقط', async () => {
    await assertSucceeds(setDoc(doc(as('secretary'), 'inc_sessions', 's1'), { status: 'open', startAt: serverTimestamp(), customerId: 'c1' }));
    await assertFails(setDoc(doc(as('secretary'), 'inc_sessions', 's2'), { status: 'open', startAt: Timestamp.fromMillis(Date.now() - 3600_000), customerId: 'c1' }));
  });
  it('وقت الخروج من الخادم، والإلغاء مسموح', async () => {
    await assertFails(updateDoc(doc(as('registrar'), 'inc_sessions', 'open1'), { status: 'closing', endAt: Timestamp.fromMillis(5) }));
    await assertSucceeds(updateDoc(doc(as('registrar'), 'inc_sessions', 'open1'), { status: 'closing', endAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(as('registrar'), 'inc_sessions', 'open1'), { status: 'open', endAt: deleteField() }));
  });
  it('تعديل وقت البداية للإدارة فقط', async () => {
    await assertFails(updateDoc(doc(as('secretary'), 'inc_sessions', 'open1'), { startAt: Timestamp.fromMillis(9) }));
    await assertSucceeds(updateDoc(doc(as('deputy'), 'inc_sessions', 'open1'), { startAt: Timestamp.fromMillis(9) }));
  });
  it('الجلسة المغلقة لا تتغير إلا بسداد المتبقي', async () => {
    await assertFails(updateDoc(doc(as('admin'), 'inc_sessions', 'closed1'), { debt: 0 }));
    await assertSucceeds(updateDoc(doc(as('secretary'), 'inc_sessions', 'closed1'), { debtPaid: 500 }));
  });
  it('المقعد المقفل لا يُحجز مرتين', async () => {
    await assertFails(setDoc(doc(as('secretary'), 'inc_locks', 'seat_T1S1'), { sessionId: 'y' }));
    await assertSucceeds(setDoc(doc(as('secretary'), 'inc_locks', 'seat_T1S2'), { sessionId: 'y' }));
  });
  it('التعرفة وتأكيد سعر المقعد للإدارة فقط', async () => {
    await assertFails(setDoc(doc(as('secretary'), 'inc_tariffs', 't1'), { seat: 1000, seatConfirmed: true }));
    await assertFails(setDoc(doc(as('accountant'), 'inc_tariffs', 't1'), { seat: 1000 }));
    await assertSucceeds(setDoc(doc(as('admin'), 'inc_tariffs', 't1'), { seat: 1000, seatConfirmed: true }));
  });
  it('المدرب لا يرى الحاضنة، والمحاسب يقرأ فقط', async () => {
    await assertFails(getDoc(doc(as('trainer'), 'inc_sessions', 'open1')));
    await assertSucceeds(getDoc(doc(as('accountant'), 'inc_sessions', 'open1')));
    await assertFails(setDoc(doc(as('accountant'), 'inc_members', 'm1'), { name: 'x' }));
  });
  it('عداد الإشعارات لا ينقص', async () => {
    await assertSucceeds(updateDoc(doc(as('secretary'), 'counters', 'inc'), { voucher: 2 }));
    await assertFails(updateDoc(doc(as('secretary'), 'counters', 'inc'), { voucher: 1 }));
  });
  it('سجل الحركات إضافة فقط', async () => {
    await assertSucceeds(setDoc(doc(as('secretary'), 'inc_moves', 'mv1'), { type: 'topup' }));
    await assertFails(updateDoc(doc(as('admin'), 'inc_moves', 'mv1'), { type: 'x' }));
  });
});

describe('القيود من الحاضنة والبوفيه', () => {
  const entry = (status: string, source: string) => ({ status, source, type: 'receipt', month: '2026-12', lines: [] });
  it('الموظف ينشئ مسودة فقط', async () => {
    await assertSucceeds(setDoc(doc(as('secretary'), 'fin_entries', 'e1'), entry('draft', 'incubator')));
    await assertSucceeds(setDoc(doc(as('registrar'), 'fin_entries', 'e2'), entry('draft', 'buffet')));
    await assertFails(setDoc(doc(as('secretary'), 'fin_entries', 'e3'), entry('posted', 'incubator')));
    await assertFails(setDoc(doc(as('secretary'), 'fin_entries', 'e4'), entry('draft', 'manual')));
  });
  it('الموظف لا يثبت القيد', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'fin_entries', 'd1'), entry('draft', 'incubator')));
    await assertFails(updateDoc(doc(as('secretary'), 'fin_entries', 'd1'), { status: 'posted' }));
    await assertSucceeds(updateDoc(doc(as('accountant'), 'fin_entries', 'd1'), { status: 'posted' }));
  });
});

describe('البوفيه', () => {
  it('الجرد المعتمد لا يعدل ولا يحذف', async () => {
    await assertFails(updateDoc(doc(as('admin'), 'buf_counts', 'done'), { status: 'draft' }));
    await assertFails(deleteDoc(doc(as('secretary'), 'buf_counts', 'done')));
    await assertSucceeds(setDoc(doc(as('secretary'), 'buf_counts', 'draft1'), { status: 'draft' }));
    await assertSucceeds(updateDoc(doc(as('secretary'), 'buf_counts', 'draft1'), { collected: 100 }));
  });
  it('حركات الصندوق لا تعدل', async () => {
    await assertSucceeds(setDoc(doc(as('registrar'), 'buf_moves', 'm1'), { kind: 'collect', amount: 1 }));
    await assertFails(updateDoc(doc(as('admin'), 'buf_moves', 'm1'), { amount: 2 }));
  });
});

describe('منع تكرار الاستيراد', () => {
  it('مفتاح الاستيراد يُنشأ مرة واحدة', async () => {
    await assertSucceeds(setDoc(doc(as('accountant'), 'import_keys', 'k1'), { entryId: 'e' }));
    await assertFails(setDoc(doc(as('accountant'), 'import_keys', 'k1'), { entryId: 'f' }));
    await assertFails(setDoc(doc(as('secretary'), 'import_keys', 'k2'), { entryId: 'f' }));
  });
});

describe('سجل العميل', () => {
  it('رقم العميل يزيد بواحد للموظف', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'counters', 'customers'), { next: 10 }));
    await assertSucceeds(updateDoc(doc(as('secretary'), 'counters', 'customers'), { next: 11 }));
    await assertFails(updateDoc(doc(as('secretary'), 'counters', 'customers'), { next: 20 }));
  });
  it('سجلات الترحيل للإدارة فقط', async () => {
    await assertFails(setDoc(doc(as('deputy'), 'migrations', 'r1'), { x: 1 }));
    await assertSucceeds(setDoc(doc(as('admin'), 'migrations', 'r1'), { x: 1 }));
  });
});

describe('سجل العمليات', () => {
  const row = (uid: string) => ({ at: serverTimestamp(), uid, name: 'x', role: 'secretary', area: 'auth', action: 'تسجيل دخول', details: {} });
  it('إضافة باسم صاحب الجلسة وبوقت الخادم فقط', async () => {
    await assertSucceeds(addDoc(collection(as('secretary'), 'audit_log'), row('secretary')));
    await assertFails(addDoc(collection(as('secretary'), 'audit_log'), row('admin')));
    await assertFails(addDoc(collection(as('secretary'), 'audit_log'), { ...row('secretary'), at: Timestamp.fromMillis(1) }));
  });
  it('لا يعدل ولا يحذف، وتقرؤه الإدارة فقط', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'audit_log', 'a1'), { uid: 'secretary', action: 'x' }));
    await assertFails(updateDoc(doc(as('admin'), 'audit_log', 'a1'), { action: 'y' }));
    await assertFails(deleteDoc(doc(as('admin'), 'audit_log', 'a1')));
    await assertFails(getDoc(doc(as('accountant'), 'audit_log', 'a1')));
    await assertSucceeds(getDoc(doc(as('deputy'), 'audit_log', 'a1')));
  });
});

describe('البصمة', () => {
  const p = (uid: string, extra = {}) => ({ uid, name: uid, type: 'in', at: serverTimestamp(), clientAt: 1, day: '2026-12-16', method: 'device', ...extra });
  it('الموظف يبصم لنفسه بوقت الخادم فقط', async () => {
    await assertSucceeds(addDoc(collection(as('secretary'), 'att_punches'), p('secretary')));
    await assertFails(addDoc(collection(as('secretary'), 'att_punches'), p('registrar')));
    await assertFails(addDoc(collection(as('secretary'), 'att_punches'), p('secretary', { at: Timestamp.fromMillis(5) })));
    await assertFails(addDoc(collection(as('secretary'), 'att_punches'), p('secretary', { method: 'manual', reason: 'x' })));
  });
  it('اليدوية للإدارة بسبب، والإلغاء بعلامة لا بالحذف', async () => {
    await assertSucceeds(addDoc(collection(as('deputy'), 'att_punches'), p('secretary', { method: 'manual', at: Timestamp.fromMillis(5), reason: 'نسي' })));
    await assertFails(addDoc(collection(as('deputy'), 'att_punches'), p('secretary', { method: 'manual', at: Timestamp.fromMillis(5), reason: '' })));
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'att_punches', 'k1'), { uid: 'secretary', type: 'in' }));
    await assertFails(deleteDoc(doc(as('admin'), 'att_punches', 'k1')));
    await assertFails(updateDoc(doc(as('secretary'), 'att_punches', 'k1'), { voided: true, voidReason: 'x', voidBy: 'x' }));
    await assertFails(updateDoc(doc(as('admin'), 'att_punches', 'k1'), { type: 'out' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'att_punches', 'k1'), { voided: true, voidReason: 'خطأ', voidBy: 'admin' }));
  });
  it('الموظف يقرأ بصماته فقط', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'att_punches', 'k2'), { uid: 'registrar', type: 'in' }));
    await assertFails(getDoc(doc(as('secretary'), 'att_punches', 'k2')));
    await assertSucceeds(getDoc(doc(as('registrar'), 'att_punches', 'k2')));
  });
  it('طلب التصحيح معلق ويقرر فيه المدير', async () => {
    await assertSucceeds(setDoc(doc(as('secretary'), 'att_requests', 'r1'), { uid: 'secretary', status: 'pending', day: '2026-12-16' }));
    await assertFails(setDoc(doc(as('secretary'), 'att_requests', 'r2'), { uid: 'secretary', status: 'approved' }));
    await assertFails(updateDoc(doc(as('secretary'), 'att_requests', 'r1'), { status: 'approved' }));
    await assertSucceeds(updateDoc(doc(as('deputy'), 'att_requests', 'r1'), { status: 'approved', decidedBy: 'd', decidedAt: 'x', note: '' }));
  });
  it('الدوام يحدده المدير، والموظف لا يغيّر دوامه', async () => {
    await assertFails(updateDoc(doc(as('secretary'), 'users', 'secretary'), { schedule: { enabled: false } }));
    await assertSucceeds(updateDoc(doc(as('deputy'), 'users', 'secretary'), { schedule: { enabled: true }, updatedAt: 'x' }));
    await assertFails(updateDoc(doc(as('deputy'), 'users', 'secretary'), { role: 'admin' }));
  });
});
