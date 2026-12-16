import { arrayRemove, arrayUnion, collection, deleteField, doc, getDoc, getDocs, query, runTransaction, setDoc, where, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import type { Customer, Enrollment, Student } from './types';
import { nowISO } from './format';
import { nameKey, phoneKey } from './people';
import { mergeFields, newCustomerId, type Decision, type PlanRow } from './customerMigration';
import { markDirty } from './session';
import { logged } from './audit';

export interface MigrationLog {
  id: string;
  kind: 'customers';
  by: string;
  at: string;
  status: 'running' | 'done' | 'rolled_back';
  created: string[];
  linked: { sid: string; cid: string; prev: Record<string, unknown> }[];
  students: string[];
  enrollments: string[];
  counts: { new: number; link: number; skip: number };
}

/**
 * تنفيذ الترحيل على دفعات (400 عملية لكل دفعة) مع سجل migrations/{runId} للتراجع.
 * قابل للاستئناف: كل دفعة تُكتب مع تحديث السجل، والمعرفات ثابتة.
 */
async function applyCustomerPlan_(rows: PlanRow[], decisions: Record<string, Decision>, by: string, onProgress?: (t: string) => void) {
  const runId = `customers_${Date.now()}`;
  const logRef = doc(db, 'migrations', runId);
  const log: Omit<MigrationLog, 'id'> = { kind: 'customers', by, at: nowISO(), status: 'running', created: [], linked: [], students: [], enrollments: [], counts: { new: 0, link: 0, skip: 0 } };
  await setDoc(logRef, log);

  const todo = rows.filter((r) => r.kind !== 'linked' && (decisions[r.student.id]?.action || 'skip') !== 'skip');
  const news = todo.filter((r) => decisions[r.student.id].action === 'new');
  // حجز أرقام العملاء دفعة واحدة
  const firstNo = await runTransaction(db, async (tx) => {
    const ref = doc(db, 'counters', 'customers');
    const s = await tx.get(ref);
    let n = s.exists() ? (s.data().next as number) : 1;
    if (!s.exists()) {
      // أول مرة: يبدأ بعد أكبر رقم موجود
      const all = await getDocs(collection(db, 'customers'));
      n = Math.max(0, ...all.docs.map((d) => Number(d.data().customerNo) || 0)) + 1;
    }
    tx.set(ref, { next: n + news.length });
    return n;
  });
  let no = firstNo;

  const enrSnap = await getDocs(collection(db, 'enrollments'));
  const enrBy = new Map<string, Enrollment[]>();
  enrSnap.docs.forEach((d) => {
    const e = { id: d.id, ...(d.data() as Omit<Enrollment, 'id'>) };
    enrBy.set(e.studentId, [...(enrBy.get(e.studentId) || []), e]);
  });

  let batch = writeBatch(db);
  let ops = 0;
  const flush = async (force = false) => {
    if (ops === 0 || (!force && ops < 400)) return;
    await batch.commit();
    await setDoc(logRef, log);
    batch = writeBatch(db);
    ops = 0;
    onProgress?.(`تم ${log.students.length} من ${todo.length}`);
  };

  for (const r of todo) {
    const s = r.student;
    const d = decisions[s.id];
    let cid: string;
    if (d.action === 'new') {
      cid = newCustomerId(s.id);
      const ex = await getDoc(doc(db, 'customers', cid));
      if (!ex.exists()) {
        const c: Omit<Customer, 'id'> = JSON.parse(
          JSON.stringify({
            name: s.name,
            phone: s.phone || '',
            whatsapp: s.whatsapp,
            gender: s.gender,
            city: s.city,
            idNumber: s.idNumber,
            qualification: s.qualification,
            notes: s.notes,
            type: 'فرد',
            customerNo: no++,
            phoneKey: phoneKey(s.phone),
            nameKey: nameKey(s.name),
            studentIds: [s.id],
            createdAt: s.createdAt || nowISO(),
            createdBy: by,
            migratedFrom: s.id,
          })
        );
        batch.set(doc(db, 'customers', cid), c);
        ops++;
        log.created.push(cid);
      }
      log.counts.new++;
    } else if (d.action === 'link') {
      cid = d.customerId;
      if (log.created.includes(cid)) {
        // ربط طالب مكرر بعميل أُنشئ في نفس التشغيل لطالب آخر (دمج قرره المراجع)
        batch.update(doc(db, 'customers', cid), { studentIds: arrayUnion(s.id) });
        ops++;
        log.linked.push({ sid: s.id, cid, prev: {} });
        log.counts.link++;
        batch.update(doc(db, 'students', s.id), { customerId: cid });
        ops++;
        log.students.push(s.id);
        for (const e of enrBy.get(s.id) || []) {
          batch.update(doc(db, 'enrollments', e.id), { customerId: cid });
          ops++;
          log.enrollments.push(e.id);
        }
        await flush();
        continue;
      }
      const cs = await getDoc(doc(db, 'customers', cid));
      if (!cs.exists()) throw new Error(`العميل ${cid} غير موجود`);
      const c = cs.data() as Customer;
      const add = mergeFields(c, s);
      const prev: Record<string, unknown> = {};
      Object.keys(add).forEach((k) => (prev[k] = (c as any)[k] ?? null));
      batch.update(doc(db, 'customers', cid), { ...add, studentIds: arrayUnion(s.id), updatedAt: nowISO() });
      ops++;
      log.linked.push({ sid: s.id, cid, prev });
      log.counts.link++;
    } else continue;
    batch.update(doc(db, 'students', s.id), { customerId: cid });
    ops++;
    log.students.push(s.id);
    for (const e of enrBy.get(s.id) || []) {
      if (e.customerId === cid) continue;
      batch.update(doc(db, 'enrollments', e.id), { customerId: cid });
      ops++;
      log.enrollments.push(e.id);
    }
    await flush();
  }
  log.counts.skip = rows.length - log.counts.new - log.counts.link;
  log.status = 'done';
  await flush(true);
  await setDoc(logRef, log);
  markDirty();
  return { runId, ...log.counts };
}

/** التراجع عن تشغيل ترحيل: يحذف العملاء المنشئين ويزيل الربط ويعيد الحقول السابقة */
async function rollbackCustomerRun_(runId: string) {
  const logRef = doc(db, 'migrations', runId);
  const s = await getDoc(logRef);
  if (!s.exists()) throw new Error('سجل الترحيل غير موجود');
  const log = s.data() as MigrationLog;
  if (log.status === 'rolled_back') return;
  const ops: ((b: ReturnType<typeof writeBatch>) => void)[] = [];
  // لا يُحذف عميل أُنشئ إذا صار له تعاملات جديدة (طلبات/مبيعات/عضوية) بعد الترحيل
  for (const cid of log.created) {
    const [o, sa] = await Promise.all([
      getDocs(query(collection(db, 'orders'), where('customerId', '==', cid))),
      getDocs(query(collection(db, 'sales'), where('customerId', '==', cid))),
    ]);
    if (!o.empty || !sa.empty) throw new Error(`لا يمكن التراجع: العميل ${cid} له تعاملات جديدة بعد الترحيل. عالجها أولا.`);
    ops.push((b) => b.delete(doc(db, 'customers', cid)));
  }
  log.linked.forEach((l) => ops.push((b) => b.update(doc(db, 'customers', l.cid), { ...Object.fromEntries(Object.entries(l.prev).map(([k, v]) => [k, v === null ? deleteField() : v])), studentIds: arrayRemove(l.sid) })));
  log.students.forEach((sid) => ops.push((b) => b.update(doc(db, 'students', sid), { customerId: deleteField() })));
  log.enrollments.forEach((id) => ops.push((b) => b.update(doc(db, 'enrollments', id), { customerId: deleteField() })));
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((o) => o(b));
    await b.commit();
  }
  await setDoc(logRef, { ...log, status: 'rolled_back', rolledBackAt: nowISO() });
  markDirty();
}

export async function listCustomerRuns(): Promise<MigrationLog[]> {
  const s = await getDocs(query(collection(db, 'migrations'), where('kind', '==', 'customers')));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MigrationLog, 'id'>) })).sort((a, b) => b.at.localeCompare(a.at));
}

export type { Student };

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const applyCustomerPlan = logged('migration', 'تطبيق ترحيل العملاء', applyCustomerPlan_);
export const rollbackCustomerRun = logged('migration', 'التراجع عن ترحيل العملاء', rollbackCustomerRun_);
