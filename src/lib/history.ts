/**
 * بناء بيانات الأكاديمية السابقة (الدورات، الطلاب، التسجيلات، العملاء، طلبات الخدمات)
 * من سندات القبض المرحلة من النظام المحاسبي السابق (fin_entries.source = 'archive').
 *
 * - كل سند قبض على حساب إيراد دورات (حضوري/أونلاين/دبلوم) → دورة + طالب + تسجيل + دفعة مؤرشفة.
 * - سندات الخدمات (قوقل، كانفا، جيميناي، استشارة، كتب، إعلان) → عميل + طلب خدمة مسدد.
 * - الجهات (مدارس، شركات، برامج...) التي دفعت عن دورة → عميل من نوع جهة + طلب "دورة: ...".
 * - المعرفات ثابتة فالاستيراد آمن للتكرار، والسندات المربوطة مسبقا بدفعات حالية تُتجاهل.
 */
import type { Account, Course, Customer, Enrollment, FinEntry, Order, Payment, Student } from './types';
import { ACC, hashKey } from './finance';
import { normalize } from './format';

export const HISTORY_BY = 'الأرشيف (النظام السابق)';

const COURSE_ACCOUNTS = [ACC.revInPerson, ACC.revOnline, ACC.revDiploma];
const SERVICE_RE = /قوقل|جوجل|كانفا|جيميناي|جيمناي|gemini|استشار|كتاب|اعلان|إعلان/i;
// كلمات تدل على جهة (بداية كلمة فقط حتى لا يُعد "عبدالعالم" جهة)
const ENTITY_RE = /(?:^|[\s/])(مدارس|مدرسة|مؤسسة|برنامج|شركة|مركز|جمعية|للتجارة|ثانوية|حلقات|مكتب|منصة|عالم|اكاديمية|أكاديمية|جامعة|كلية|كليه|اتحاد|نادي|دار)(?:\s|$)/;

function serviceName(text: string) {
  if (/قوقل|جوجل/.test(text)) return 'اشتراك قوقل المدفوع';
  if (/كانفا/.test(text)) return 'اشتراك كانفا';
  if (/جيميناي|جيمناي|gemini/i.test(text)) return 'اشتراك جيميناي';
  if (/استشار/.test(text)) return 'استشارة';
  if (/كتاب/.test(text)) return 'كتب ومطبوعات';
  if (/اعلان|إعلان/.test(text)) return 'إعلان';
  return 'خدمة أخرى';
}

/** اسم الدورة الموحد من بيان السند وحساب الإيراد */
export function courseTitle(notes: string, account: string): { title: string; mode: string; revenue: string } {
  const t = notes || '';
  const online = account === ACC.revOnline;
  const r = (title: string, mode = online ? 'أونلاين' : 'حضوري', revenue = account) => ({ title, mode, revenue });
  if (/دبلوم/.test(t) || account === ACC.revDiploma) return r('دبلوم الذكاء الاصطناعي', 'حضوري', ACC.revDiploma);
  if (/محاسب/.test(t)) return r('دورة المحاسب في عصر الذكاء الاصطناعي');
  if (/البحث (العلمي|العملي)/.test(t)) return r(online ? 'دورة البحث العلمي (أونلاين)' : 'دورة البحث العلمي (حضوري)');
  if (/تصميم/.test(t)) return r('دورة التصميم بالذكاء الاصطناعي');
  if (/مونتاج|مقاطع|فيديو|الفيديو|القديو/.test(t)) return r('دورة المونتاج وصناعة الفيديو');
  if (/برنامج حضرموت/.test(t)) return r('برنامج حضرموت');
  if (/حلقات/.test(t)) return r('دورة طلاب حلقات مسجد محمد بن عمر');
  if (/النهضة/.test(t)) return r('دورة معلمي ثانوية النهضة');
  if (/تريم/.test(t)) return r('دورة في تريم');
  if (/ورشة/.test(t)) return r('ورشة عمل');
  if (/كلي[هة] الدرا?سات العليا/.test(t)) return r('دورة كلية الدراسات العليا');
  if (/الدفعه الاولى|الدفعة الأولى|في الذكاء الاصطناعي/.test(t)) return r('دورة في الذكاء الاصطناعي');
  return r(online ? 'دورات أونلاين متنوعة' : 'دورات حضورية متنوعة');
}

const entityType = (name: string) =>
  /مدارس|مدرسة|ثانوية/.test(name) ? 'مدرسة' : /شركة|للتجارة|مكتب/.test(name) ? 'شركة' : /برنامج/.test(name) ? 'برنامج' : /مؤسسة|جمعية/.test(name) ? 'مؤسسة' : 'جهة';

const cleanName = (p?: string) => {
  const s = (p || '').trim().replace(/\s+/g, ' ');
  return !s || s === 'نفسة' || s === 'نفسه' || s.startsWith('مقابل') ? '' : s;
};

export interface HistoryPlan {
  courses: (Omit<Course, 'id'> & { id: string; receipts: number; students: number })[];
  students: (Omit<Student, 'id'> & { id: string })[];
  reusedStudents: number;
  enrollments: { id: string; enrollment: Omit<Enrollment, 'id'>; account: Omit<Account, 'id'> }[];
  customers: (Omit<Customer, 'id'> & { id: string })[];
  reusedCustomers: number;
  orders: (Omit<Order, 'id'> & { id: string })[];
  skipped: { linked: number; other: number };
  totalReceipts: number;
}

export function buildHistory(
  archive: FinEntry[],
  existing: { students: Student[]; customers: Customer[]; linkedRefs: Set<string> }
): HistoryPlan {
  const receipts = archive.filter((e) => e.type === 'receipt' && e.source === 'archive').sort((a, b) => a.date.localeCompare(b.date));
  const studentByName = new Map(existing.students.map((s) => [normalize(s.name), s.id]));
  const customerByName = new Map(existing.customers.map((c) => [normalize(c.name), c.id]));
  const plan: HistoryPlan = {
    courses: [],
    students: [],
    reusedStudents: 0,
    enrollments: [],
    customers: [],
    reusedCustomers: 0,
    orders: [],
    skipped: { linked: 0, other: 0 },
    totalReceipts: receipts.length,
  };
  const newStudents = new Map<string, Omit<Student, 'id'> & { id: string }>();
  const newCustomers = new Map<string, Omit<Customer, 'id'> & { id: string }>();
  const reusedS = new Set<string>();
  const reusedC = new Set<string>();

  const studentId = (name: string, date: string) => {
    const key = normalize(name);
    const ex = studentByName.get(key);
    if (ex) {
      reusedS.add(ex);
      return ex;
    }
    let s = newStudents.get(key);
    if (!s) {
      s = { id: `arch_s_${hashKey(key)}`, name, phone: '', notes: 'مستورد من الأرشيف المحاسبي', createdAt: `${date}T00:00:00`, createdBy: HISTORY_BY };
      newStudents.set(key, s);
    }
    return s.id;
  };
  const customerId = (name: string, type: string, date: string) => {
    const key = normalize(name);
    const ex = customerByName.get(key);
    if (ex) {
      reusedC.add(ex);
      return ex;
    }
    let c = newCustomers.get(key);
    if (!c) {
      c = { id: `arch_cu_${hashKey(key)}`, name, phone: '', type, notes: 'مستورد من الأرشيف المحاسبي', source: 'archive', createdAt: `${date}T00:00:00`, createdBy: HISTORY_BY };
      newCustomers.set(key, c);
    }
    return c.id;
  };

  type CR = { e: FinEntry; title: string; mode: string; revenue: string; payer: string; entity: boolean };
  const courseReceipts: CR[] = [];

  for (const e of receipts) {
    if (existing.linkedRefs.has(e.id)) {
      plan.skipped.linked++;
      continue;
    }
    const counter = e.lines.find((l) => l.account !== e.cashAccount && l.credit > 0)?.account || '';
    // في بعض السندات كُتب البيان في خانة الاسم
    const personIsNote = (e.person || '').trim().startsWith('مقابل');
    const notes = ((personIsNote ? e.person : e.notes) || '').replace(/^مقابل\s*/, '');
    const text = `${notes} ${e.person || ''}`;
    const depositor = notes.match(/المودع\s+(.+)$/)?.[1]?.trim();
    const entityInNote = notes.match(/(كلي[هة] [^\s]+ [^\s]+|مدرسة [^\s]+ [^\s]+|ثانوية [^\s]+ [^\s]+)/)?.[1];
    const payer = cleanName(personIsNote ? '' : e.person) || entityInNote?.replace('الدرسات', 'الدراسات') || depositor || `غير مسمى - سند ${e.number}`;
    const isService = ['4210005', '4210007', '4210008'].includes(counter) || (SERVICE_RE.test(notes) && !/دورة|دوره|دبلوم/.test(notes));
    if (isService && counter.startsWith('42')) {
      const entity = ENTITY_RE.test(payer);
      const unnamed = payer.startsWith('غير مسمى');
      const cid = customerId(unnamed ? 'عملاء غير مسمين (من الأرشيف)' : payer, entity ? entityType(payer) : 'فرد', e.date);
      plan.orders.push({
        id: `arch_o_${e.id}`,
        customerId: cid,
        customerName: unnamed ? 'عملاء غير مسمين (من الأرشيف)' : payer,
        customerPhone: '',
        service: serviceName(text),
        revenueAccount: counter,
        date: e.date,
        currency: e.currency,
        total: e.amount,
        paid: e.amount,
        receipts: [{ no: e.number, amount: e.amount, date: e.date, method: 'الأرشيف', archiveRef: e.id }],
        notes: e.notes || '',
        by: HISTORY_BY,
        source: 'archive',
        createdAt: e.createdAt,
      });
      continue;
    }
    if (!COURSE_ACCOUNTS.includes(counter as never)) {
      plan.skipped.other++;
      continue;
    }
    const { title, mode, revenue } = courseTitle(notes, counter);
    const entity = ENTITY_RE.test(payer) || /عمل دورة|لعدد \d+/.test(notes);
    if (personIsNote && !entityInNote && depositor) courseReceipts.push({ e, title: courseTitle(notes, counter).title, mode: courseTitle(notes, counter).mode, revenue: courseTitle(notes, counter).revenue, payer, entity: true });
    if (personIsNote && !entityInNote && depositor) continue;
    courseReceipts.push({ e, title, mode, revenue, payer, entity });
  }

  // تقسيم كل دورة إلى دفعات (Cohorts) إذا تباعدت السندات أكثر من 45 يوما
  const byTitle = new Map<string, CR[]>();
  courseReceipts.forEach((r) => byTitle.set(r.title, [...(byTitle.get(r.title) || []), r]));
  const cohortOf = new Map<CR, string>();
  const cohorts = new Map<string, { title: string; list: CR[] }>();
  byTitle.forEach((list, title) => {
    const groups: CR[][] = [];
    let cur: CR[] = [];
    let last = '';
    list.forEach((r) => {
      if (last && (+new Date(r.e.date) - +new Date(last)) / 86400000 > 45) {
        groups.push(cur);
        cur = [];
      }
      cur.push(r);
      last = r.e.date;
    });
    if (cur.length) groups.push(cur);
    groups.forEach((g, i) => {
      const t = groups.length > 1 ? `${title} - الدفعة ${i + 1}` : title;
      cohorts.set(t, { title: t, list: g });
      g.forEach((r) => cohortOf.set(r, t));
    });
  });

  const enrollMap = new Map<string, HistoryPlan['enrollments'][number]>();
  cohorts.forEach(({ title, list }) => {
    const first = list[0];
    const cid = `arch_c_${hashKey(title)}`;
    const entities = [...new Set(list.filter((r) => r.entity).map((r) => normalize(r.payer)))];
    const onlyEntity = list.every((r) => r.entity) && entities.length === 1;
    let custId: string | undefined;
    let custName: string | undefined;
    const studentsSet = new Set<string>();
    const maxPaid: Record<string, number> = {};

    list.forEach((r) => {
      if (r.entity) {
        const custIdR = customerId(r.payer, entityType(r.payer), r.e.date);
        if (onlyEntity) {
          custId = custIdR;
          custName = r.payer;
        }
        plan.orders.push({
          id: `arch_o_${r.e.id}`,
          customerId: custIdR,
          customerName: r.payer,
          customerPhone: '',
          courseId: cid,
          service: `دورة: ${title}`,
          revenueAccount: r.revenue,
          date: r.e.date,
          currency: r.e.currency,
          total: r.e.amount,
          paid: r.e.amount,
          receipts: [{ no: r.e.number, amount: r.e.amount, date: r.e.date, method: 'الأرشيف', archiveRef: r.e.id }],
          notes: r.e.notes || '',
          by: HISTORY_BY,
          source: 'archive',
          createdAt: r.e.createdAt,
        });
        return;
      }
      const sid = studentId(r.payer, r.e.date);
      studentsSet.add(sid);
      const eid = `arch_e_${hashKey(`${cid}|${sid}|${r.e.currency}`)}`;
      let en = enrollMap.get(eid);
      if (!en) {
        en = {
          id: eid,
          enrollment: {
            courseId: cid,
            courseName: title,
            studentId: sid,
            studentName: r.payer,
            studentPhone: '',
            trainerId: '',
            createdAt: `${r.e.date}T00:00:00`,
            createdBy: HISTORY_BY,
          },
          account: { courseId: cid, studentId: sid, currency: r.e.currency === 'SAR' ? 'SAR' : 'YER', price: 0, discount: 0, payments: [] },
        };
        enrollMap.set(eid, en);
      }
      const p: Payment = {
        id: `arch_${r.e.id}`,
        amount: r.e.amount,
        date: r.e.date,
        method: 'الأرشيف',
        by: HISTORY_BY,
        receiptNo: r.e.number,
        archiveRef: r.e.id,
        ...(r.e.notes ? { note: r.e.notes } : {}),
      };
      en.account.payments.push(p);
      en.account.price = Math.round((en.account.price + r.e.amount) * 100) / 100;
      maxPaid[en.account.currency] = Math.max(maxPaid[en.account.currency] || 0, en.account.price);
    });

    const dates = list.map((r) => r.e.date);
    plan.courses.push({
      id: cid,
      name: title,
      trainerId: '',
      trainerName: '',
      mode: first.mode,
      location: '',
      time: '',
      startDate: dates[0],
      daysCount: 0,
      weekdays: [],
      sessionDates: [],
      priceSAR: maxPaid.SAR || 0,
      priceYER: maxPaid.YER || 0,
      seats: 0,
      status: 'done',
      revenueAccount: first.revenue,
      ...(custId ? { customerId: custId, customerName: custName } : {}),
      notes: `مستورد من الأرشيف المحاسبي: ${list.length} سند قبض من ${dates[0]} إلى ${dates[dates.length - 1]}.`,
      source: 'archive',
      createdAt: `${dates[0]}T00:00:00`,
      receipts: list.length,
      students: studentsSet.size,
    });
  });

  // الطالب المستخدم في دورة مؤرشفة لم يعد "جديدا" إذا لم يكن له تسجيل (لا يحدث عادة)
  plan.students = [...newStudents.values()];
  plan.customers = [...newCustomers.values()];
  plan.enrollments = [...enrollMap.values()];
  plan.reusedStudents = reusedS.size;
  plan.reusedCustomers = reusedC.size;
  plan.courses.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return plan;
}

/* ===================== الكتابة (آمنة للتكرار) ===================== */
import { collection, doc, getDocs, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { markDirty } from './session';

export async function writeHistory(plan: HistoryPlan, onProgress?: (t: string) => void) {
  const ids = async (name: string) => new Set((await getDocs(collection(db, name))).docs.map((d) => d.id));
  const [cs, ss, es, cus, os] = await Promise.all([ids('courses'), ids('students'), ids('enrollments'), ids('customers'), ids('orders')]);
  const jobs: { label: string; run: () => Promise<void> }[] = [];
  const clean = (o: object) => JSON.parse(JSON.stringify(o));
  plan.courses.filter((c) => !cs.has(c.id)).forEach(({ id, receipts: _r, students: _s, ...c }) => jobs.push({ label: 'الدورات', run: () => setDoc(doc(db, 'courses', id), clean(c)) }));
  plan.students.filter((s) => !ss.has(s.id)).forEach(({ id, ...s }) => jobs.push({ label: 'الطلاب', run: () => setDoc(doc(db, 'students', id), clean(s)) }));
  plan.customers.filter((c) => !cus.has(c.id)).forEach(({ id, ...c }) => jobs.push({ label: 'العملاء', run: () => setDoc(doc(db, 'customers', id), clean(c)) }));
  plan.enrollments
    .filter((e) => !es.has(e.id))
    .forEach((e) =>
      jobs.push({
        label: 'التسجيلات',
        run: async () => {
          await setDoc(doc(db, 'enrollments', e.id), clean(e.enrollment));
          await setDoc(doc(db, 'accounts', e.id), clean(e.account));
        },
      })
    );
  plan.orders.filter((o) => !os.has(o.id)).forEach(({ id, ...o }) => jobs.push({ label: 'طلبات العملاء', run: () => setDoc(doc(db, 'orders', id), clean(o)) }));
  let done = 0;
  for (let i = 0; i < jobs.length; i += 10) {
    await Promise.all(jobs.slice(i, i + 10).map((j) => j.run()));
    done += jobs.slice(i, i + 10).length;
    onProgress?.(`${jobs[Math.min(i, jobs.length - 1)].label} ${done} / ${jobs.length}`);
  }
  markDirty();
  return { written: jobs.length };
}
