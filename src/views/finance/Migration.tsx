import { useState } from 'react';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { saveSettings, linkExistingPayment, linkExistingSale } from '../../lib/api';
import { convertArchive, readArchiveZip, type ArchiveResult } from '../../lib/archive';
import { ACC, DEFAULT_CUTOFF, DEFAULT_METHOD_ACCOUNTS, cutoffOf, monthName, prevMonth } from '../../lib/finance';
import { ensureCounters, existingEntryIds, lockMonth, writeEntries } from '../../lib/finApi';
import { CURRENCY_LABEL, fmtDate, normalize, num } from '../../lib/format';
import { useFinMonths } from '../../lib/finHooks';
import { buildHistory, writeHistory, type HistoryPlan } from '../../lib/history';
import type { Account, Course, Customer, Enrollment, FinEntry, Payment, Sale, Student } from '../../lib/types';
import { Badge, Button, Card, Table, Td, errorText, toast } from '../../ui';
import { FIRST_MONTH, monthsBetween } from './common';

/* ---------- مطابقة الأسماء ---------- */
const tokens = (s: string) =>
  normalize(s)
    .replace(/[^؀-ۿa-z0-9 ]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^ال/, ''))
    .filter((t) => t.length > 1 && !['بن', 'ابن', 'بنت', 'ابو', 'عبد'].includes(t));

export function nameScore(a: string, b: string) {
  const A = tokens(a);
  const B = new Set(tokens(b));
  if (!A.length || !B.size) return 0;
  const common = A.filter((t) => B.has(t)).length;
  return common / Math.min(A.length, B.size);
}

interface PayRow {
  accountId: string;
  index: number;
  payment: Payment;
  student: string;
  course: string;
  currency: string;
  match?: { id: string; person: string; date: string; amount: number; number?: number; score: number };
}

function Step({ n, title, children, done }: { n: number; title: string; children: React.ReactNode; done?: boolean }) {
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-3">
        <span className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-extrabold ${done ? 'bg-emerald-600 text-white' : 'bg-ink text-white'}`}>
          {done ? '✓' : n}
        </span>
        <h3 className="text-lg font-extrabold">{title}</h3>
      </div>
      {children}
    </Card>
  );
}

export default function Migration() {
  const { profile } = useAuth();
  const settings = useSettings();
  const months = useFinMonths();
  const cutoff = cutoffOf(settings);
  const [arch, setArch] = useState<ArchiveResult | null>(null);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [migrated, setMigrated] = useState<string>('');
  const [pays, setPays] = useState<PayRow[] | null>(null);
  const [sync, setSync] = useState<string>('');
  const [hist, setHist] = useState<HistoryPlan | null>(null);
  const [histDone, setHistDone] = useState('');

  /* 7. بناء الدورات والطلاب والعملاء السابقين من سندات الأرشيف */
  const analyzeHistory = () =>
    run('hist', async () => {
      const [archSnap, stSnap, cuSnap, accSnap] = await Promise.all([
        getDocs(query(collection(db, 'fin_entries'), where('source', '==', 'archive'))),
        getDocs(collection(db, 'students')),
        getDocs(collection(db, 'customers')),
        getDocs(collection(db, 'accounts')),
      ]);
      const linkedRefs = new Set<string>();
      // السندات المربوطة بدفعات طلاب حاليين (الخطوة 5) لا تُكرر
      accSnap.docs.forEach((d) => {
        if (d.id.startsWith('arch_e_')) return;
        ((d.data() as Account).payments || []).forEach((p) => p.archiveRef && linkedRefs.add(p.archiveRef));
      });
      setHist(
        buildHistory(
          archSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) })),
          {
            students: stSnap.docs.filter((d) => !d.id.startsWith('arch_s_')).map((d) => ({ id: d.id, ...(d.data() as Omit<Student, 'id'>) })),
            customers: cuSnap.docs.filter((d) => !d.id.startsWith('arch_cu_')).map((d) => ({ id: d.id, ...(d.data() as Omit<Customer, 'id'>) })),
            linkedRefs,
          }
        )
      );
    });
  const importHistory = () =>
    run('histw', async () => {
      if (!hist) return;
      const r = await writeHistory(hist, setProgress);
      setHistDone(r.written ? `أُضيف ${r.written} سجل (دورات وطلاب وتسجيلات وعملاء وطلبات).` : 'كل البيانات موجودة مسبقا، لم يُضف شيء.');
      toast('تم بناء البيانات السابقة');
    });

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
      setProgress('');
    }
  };

  /* 1. قراءة الأرشيف */
  const onFile = (f: File) =>
    run('read', async () => {
      const r = convertArchive(readArchiveZip(await f.arrayBuffer()));
      setArch(r);
    });

  /* 2. الترحيل */
  const migrate = () =>
    run('migrate', async () => {
      if (!arch) return;
      if (arch.checks.some((c) => !c.ok) && !window.confirm('بعض نتائج التحقق لا تطابق. المتابعة؟')) return;
      // الحسابات: الناقصة فقط حتى لا تُمسح تعديلات المحاسب
      const existingAcc = new Set((await getDocs(collection(db, 'fin_accounts'))).docs.map((d) => d.id));
      const accs = arch.accounts.filter((a) => !existingAcc.has(a.id));
      for (let i = 0; i < accs.length; i += 10) {
        await Promise.all(accs.slice(i, i + 10).map(({ id, ...a }) => setDoc(doc(db, 'fin_accounts', id), JSON.parse(JSON.stringify(a)))));
        setProgress(`الحسابات ${Math.min(i + 10, accs.length)} / ${accs.length}`);
      }
      const ids = await existingEntryIds(['source', 'archive']);
      const res = await writeEntries(arch.entries, ids, (d, t) => setProgress(`القيود ${d} / ${t}`));
      await ensureCounters(arch.counters);
      await saveSettings({
        ...settings,
        cutoffDate: settings.cutoffDate || DEFAULT_CUTOFF,
        methodAccounts: { ...DEFAULT_METHOD_ACCOUNTS, ...(settings.methodAccounts || {}) },
        paymentMethods: settings.paymentMethods.includes('المشقاص') || settings.paymentMethods.includes('مصرف المشقاص') ? settings.paymentMethods : [...settings.paymentMethods, 'المشقاص'],
        financeEnabled: true,
      });
      setMigrated(`أُضيف ${accs.length} حساب، وتُرحل ${res.written} قيد (وتُجوهل ${res.skipped} موجود مسبقا).`);
      toast('تم ترحيل الأرشيف');
    });

  /* 3. حساب المشقاص هو الصندوق الرئيسي: دمج أي حساب مصرف مشقاص منفصل أُنشئ سابقا */
  const [merged, setMerged] = useState('');
  const mergeMashqas = () =>
    run('merge', async () => {
      const [withAcc, openings] = await Promise.all([
        getDocs(query(collection(db, 'fin_entries'), where('accounts', 'array-contains', ACC.mashqas))),
        getDocs(query(collection(db, 'fin_entries'), where('source', '==', 'opening'))),
      ]);
      let moved = 0;
      let removed = 0;
      for (const d of openings.docs) {
        await deleteDoc(d.ref);
        removed++;
      }
      for (const d of withAcc.docs) {
        if (openings.docs.some((o) => o.id === d.id)) continue;
        const e = d.data() as FinEntry;
        const lines = e.lines.map((l) => (l.account === ACC.mashqas || l.account === ACC.omqi ? { ...l, account: ACC.mainBox, accountName: 'الصندوق الرئيسي' } : l));
        await updateDoc(d.ref, {
          lines,
          accounts: [...new Set(lines.map((l) => l.account))],
          ...(e.cashAccount === ACC.mashqas || e.cashAccount === ACC.omqi ? { cashAccount: ACC.mainBox } : {}),
        });
        moved++;
      }
      for (const id of [ACC.mashqas, ACC.omqi, ACC.banksGroup]) {
        if ((await getDoc(doc(db, 'fin_accounts', id))).exists()) await updateDoc(doc(db, 'fin_accounts', id), { active: false, cash: null, note: 'أُلغي: حساب المشقاص هو الصندوق الرئيسي' });
      }
      const fixMap = Object.fromEntries(Object.entries(settings.methodAccounts || {}).map(([k, v]) => [k, v === ACC.mashqas || v === ACC.omqi ? ACC.mainBox : v]));
      await saveSettings({ ...settings, methodAccounts: { ...fixMap, 'المشقاص': ACC.mainBox, 'مصرف المشقاص': ACC.mainBox, 'نقدا': ACC.pettyBox } });
      setMerged(`نُقل ${moved} قيد إلى الصندوق الرئيسي، وحُذف ${removed} قيد افتتاحي قديم، وأُوقف حساب المصرف المنفصل.`);
    });

  /* 4. إقفال أشهر الأرشيف */
  const lastArchiveMonth = prevMonth(cutoff.slice(0, 7));
  const toLock = monthsBetween(FIRST_MONTH, lastArchiveMonth).filter((m) => !months.map.get(m)?.locked);
  const lockArchive = () =>
    run('lock', async () => {
      for (const m of toLock) {
        setProgress(`إقفال ${monthName(m)}`);
        await lockMonth(m, profile!.name);
      }
      toast(`تم إقفال الأشهر حتى ${monthName(lastArchiveMonth)}`);
    });

  /* 5. مطابقة دفعات الطلاب قبل تاريخ الأرشيف */
  const analyze = () =>
    run('analyze', async () => {
      const [accSnap, enrSnap, archSnap] = await Promise.all([
        getDocs(collection(db, 'accounts')),
        getDocs(collection(db, 'enrollments')),
        getDocs(query(collection(db, 'fin_entries'), where('source', '==', 'archive'))),
      ]);
      const enr = new Map(enrSnap.docs.map((d) => [d.id, d.data() as Enrollment]));
      const receipts = archSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) }))
        .filter((e) => e.type === 'receipt');
      const used = new Set<string>();
      // الإيصالات المربوطة مسبقا لا تُستخدم مرة أخرى
      accSnap.docs.forEach((d) => ((d.data() as Account).payments || []).forEach((p) => p.archiveRef && used.add(p.archiveRef)));
      const rows: PayRow[] = [];
      accSnap.docs.forEach((d) => {
        const acc = d.data() as Account;
        const e = enr.get(d.id);
        (acc.payments || []).forEach((p, index) => {
          if (p.date > cutoff || p.entryId || p.archiveRef) return;
          const cands = receipts
            .filter((r) => !used.has(r.id) && r.currency === acc.currency && Math.abs(r.amount - p.amount) < 0.01)
            .map((r) => ({
              r,
              days: Math.abs((+new Date(r.date) - +new Date(p.date)) / 86400000),
              score: nameScore(e?.studentName || '', r.person || ''),
            }))
            .filter((c) => c.days <= 7 && c.score >= 0.5)
            .sort((a, b) => b.score - a.score || a.days - b.days);
          const best = cands[0];
          if (best) used.add(best.r.id);
          rows.push({
            accountId: d.id,
            index,
            payment: p,
            student: e?.studentName || '—',
            course: e?.courseName || '—',
            currency: acc.currency,
            match: best
              ? { id: best.r.id, person: best.r.person || '', date: best.r.date, amount: best.r.amount, number: best.r.number, score: best.score }
              : undefined,
          });
        });
      });
      setPays(rows);
    });

  const applyMatches = () =>
    run('apply', async () => {
      if (!pays) return;
      const byAcc = new Map<string, PayRow[]>();
      pays.filter((r) => r.match).forEach((r) => byAcc.set(r.accountId, [...(byAcc.get(r.accountId) || []), r]));
      let n = 0;
      for (const [accId, rows] of byAcc) {
        const acc = (await getDoc(doc(db, 'accounts', accId))).data() as Account;
        const payments = (acc.payments || []).map((p, i) => {
          const r = rows.find((x) => x.index === i);
          return { ...p, id: p.id || `legacy${i}`, ...(r?.match ? { archiveRef: r.match.id } : {}) };
        });
        await updateDoc(doc(db, 'accounts', accId), { payments });
        n += rows.length;
      }
      toast(`تم ربط ${n} دفعة بسنداتها في الأرشيف`);
      await analyze();
    });

  /* 6. مزامنة الدفعات والمبيعات بعد تاريخ الأرشيف */
  const doSync = () =>
    run('sync', async () => {
      const [accSnap, enrSnap, courseSnap, salesSnap] = await Promise.all([
        getDocs(collection(db, 'accounts')),
        getDocs(collection(db, 'enrollments')),
        getDocs(collection(db, 'courses')),
        getDocs(collection(db, 'sales')),
      ]);
      const enr = new Map(enrSnap.docs.map((d) => [d.id, d.data() as Enrollment]));
      const courses = new Map(courseSnap.docs.map((d) => [d.id, { id: d.id, ...(d.data() as Omit<Course, 'id'>) }]));
      let p = 0;
      let s = 0;
      for (const d of accSnap.docs) {
        const acc = d.data() as Account;
        const e = enr.get(d.id);
        const c = courses.get(acc.courseId);
        if (!e || !c) continue;
        for (let i = 0; i < (acc.payments || []).length; i++) {
          const pay = acc.payments[i];
          if (pay.entryId || pay.date <= cutoff) continue;
          if (await linkExistingPayment(d.id, i, e, c, settings)) p++;
          setProgress(`دفعات الطلاب ${p}`);
        }
      }
      for (const d of salesSnap.docs) {
        const sale = d.data() as Sale;
        if (!sale.paid || sale.receipts?.length || sale.date <= cutoff) continue;
        if (await linkExistingSale(d.id, settings)) s++;
      }
      setSync(`أُنشئ ${p} سند قبض لدفعات الطلاب و${s} لمبيعات المنتجات.`);
      toast('تمت المزامنة');
    });

  const unmatched = pays?.filter((r) => !r.match) || [];
  const matched = pays?.filter((r) => r.match) || [];

  return (
    <div className="space-y-4">
      <Card className="p-4 text-sm leading-7 text-ink-2">
        تاريخ فاصل الأرشيف: <b>{fmtDate(cutoff)}</b>. كل ما قبله وفي يومه يأتي من أرشيف النظام السابق فقط، وما بعده من هذا النظام وكشوف مصرف المشقاص.
        كل الخطوات آمنة للتكرار: إعادة تشغيلها لا تكرر أي سجل.
      </Card>

      <Step n={1} title="قراءة ملف الأرشيف" done={!!arch}>
        <p className="mb-3 text-sm text-muted">
          اختر الملف المضغوط الأصلي (intai-academy-accounting-extracted.zip). يُقرأ على جهازك فقط، ويُرحل منه مجلد الأكاديمية (academy_only) فقط.
        </p>
        <input
          type="file"
          accept=".zip"
          disabled={!!busy}
          className="block text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-ink file:px-3 file:py-2 file:font-bold file:text-white"
          onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onFile(f);
              }}
        />
        {arch && (
          <div className="mt-4 space-y-3">
            <Table head={['التحقق', 'المتوقع (SUMMARY.json)', 'الناتج', '']}>
              {arch.checks.map((c) => (
                <tr key={c.label}>
                  <Td>{c.label}</Td>
                  <Td className="ltr text-right">{c.expected}</Td>
                  <Td className="ltr text-right">{c.actual}</Td>
                  <Td>{c.ok ? <Badge tone="green">مطابق</Badge> : <Badge tone="red">غير مطابق</Badge>}</Td>
                </tr>
              ))}
            </Table>
            <p className="text-sm">
              الفترة {fmtDate(arch.dateRange.from)} - {fmtDate(arch.dateRange.to)} · {arch.accounts.length} حساب · {arch.entries.length} قيد ·
              أرقام السندات القادمة: قبض {arch.counters.receipt}، صرف {arch.counters.payment}، قيود {arch.counters.journal}
            </p>
            {arch.skipped.map((s) => (
              <p key={s} className="text-sm text-amber-700">{s}</p>
            ))}
            <div className="text-sm">
              أرصدة الصناديق في نهاية الأرشيف:{' '}
              {Object.entries(arch.cashBalances).map(([acc, b]) => (
                <span key={acc} className="ml-4">
                  <b>{arch.accounts.find((a) => a.id === acc)?.name}</b>:{' '}
                  {Object.entries(b).filter(([, v]) => v).map(([c, v]) => `${num(v)} ${CURRENCY_LABEL[c as 'SAR']}`).join(' · ')}
                </span>
              ))}
            </div>
          </div>
        )}
      </Step>

      <Step n={2} title="ترحيل الأرشيف" done={!!migrated}>
        <p className="mb-3 text-sm text-muted">
          يضيف دليل الحسابات والقيود (قبض، صرف، قيود بسيطة ومزدوجة)، ويضبط أرقام السندات لتكمل من الأرشيف، ويفعّل ربط دفعات الدورات والمبيعات بالمالية.
        </p>
        <Button onClick={migrate} busy={busy === 'migrate'} disabled={!arch || !!busy}>ترحيل الأرشيف</Button>
        {progress && busy === 'migrate' && <span className="mr-3 text-sm text-muted">{progress}</span>}
        {migrated && <p className="mt-3 text-sm font-bold text-emerald-700">{migrated}</p>}
      </Step>

      <Step n={3} title="المشقاص هو الصندوق الرئيسي" done={!!merged}>
        <p className="mb-3 text-sm text-muted">
          حساب الأكاديمية في مصرف المشقاص (العمقي سابقا) هو "الصندوق الرئيسي"، وصندوق النثريات للنقد. إذا كان قد أُنشئ سابقا حساب "مصرف المشقاص" منفصل أو قيد
          افتتاحي له، فهذه الخطوة تنقل كل قيوده إلى الصندوق الرئيسي وتحذف القيد الافتتاحي وتوقف الحساب المنفصل. آمنة للتكرار، ولا تمس الأشهر المقفلة.
        </p>
        <Button variant="outline" onClick={mergeMashqas} busy={busy === 'merge'} disabled={!!busy}>دمج المشقاص في الصندوق الرئيسي</Button>
        {merged && <p className="mt-3 text-sm font-bold text-emerald-700">{merged}</p>}
      </Step>

      <Step n={4} title="إقفال أشهر الأرشيف" done={toLock.length === 0}>
        <p className="mb-3 text-sm text-muted">
          يقفل الأشهر من {monthName(FIRST_MONTH)} حتى {monthName(lastArchiveMonth)} ويحفظ أرصدتها، فلا تُعدل ولا تُعاد قراءتها. شهر {monthName(cutoff.slice(0, 7))} يبقى مفتوحا لأنه يضم ما بعد الأرشيف.
        </p>
        <Button onClick={lockArchive} busy={busy === 'lock'} disabled={!!busy || toLock.length === 0}>
          {toLock.length ? `إقفال ${toLock.length} شهر` : 'كل أشهر الأرشيف مقفلة'}
        </Button>
        {progress && busy === 'lock' && <span className="mr-3 text-sm text-muted">{progress}</span>}
      </Step>

      <Step n={5} title="مطابقة دفعات الطلاب المسجلة قبل تاريخ الأرشيف">
        <p className="mb-3 text-sm text-muted">
          الدفعات المسجلة في هذا النظام بتاريخ {fmtDate(cutoff)} أو قبله موجودة في الأرشيف، فلا يُنشأ لها سند جديد. هنا تُربط كل دفعة بسند القبض الأصلي (بالاسم
          والمبلغ والعملة وفارق 7 أيام على الأكثر) للتوثيق.
        </p>
        <Button variant="outline" onClick={analyze} busy={busy === 'analyze'} disabled={!!busy}>تحليل الدفعات</Button>
        {pays && (
          <div className="mt-4 space-y-3">
            <p className="text-sm">
              دفعات قبل التاريخ غير مربوطة: <b>{pays.length}</b> · وُجد لها مطابق: <b className="text-emerald-700">{matched.length}</b> · بلا مطابق:{' '}
              <b className="text-amber-700">{unmatched.length}</b>
            </p>
            {pays.length > 0 && (
              <Table head={['الطالب', 'الدورة', 'الدفعة', 'السند المطابق في الأرشيف']}>
                {pays.map((r) => (
                  <tr key={`${r.accountId}_${r.index}`}>
                    <Td className="font-bold">{r.student}</Td>
                    <Td className="text-sm">{r.course}</Td>
                    <Td className="whitespace-nowrap">
                      {num(r.payment.amount)} {CURRENCY_LABEL[r.currency as 'SAR']} · {fmtDate(r.payment.date)}
                    </Td>
                    <Td className="text-sm">
                      {r.match ? (
                        <>
                          <Badge tone="green">سند {r.match.number}</Badge> {r.match.person} · {fmtDate(r.match.date)}
                        </>
                      ) : (
                        <Badge tone="amber">لا يوجد مطابق — يراجعه المحاسب</Badge>
                      )}
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
            {matched.length > 0 && (
              <Button onClick={applyMatches} busy={busy === 'apply'} disabled={!!busy}>اعتماد الربط ({matched.length})</Button>
            )}
            {unmatched.length > 0 && (
              <p className="text-sm text-muted">
                الدفعات بلا مطابق تبقى كما هي (لا يُنشأ لها سند لأن تاريخها ضمن فترة الأرشيف). راجعها مع سجل الأرشيف: قد يكون اسم الطالب مكتوبا بشكل مختلف أو
                دُفعت على عدة سندات.
              </p>
            )}
          </div>
        )}
      </Step>

      <Step n={6} title="مزامنة الدفعات والمبيعات بعد تاريخ الأرشيف" done={!!sync}>
        <p className="mb-3 text-sm text-muted">
          ينشئ سند قبض واحدا لكل دفعة طالب وكل بيعة مسجلة بعد {fmtDate(cutoff)} ولم تُربط بالمالية بعد. من الآن فصاعدا يحدث هذا تلقائيا عند تسجيل أي دفعة.
        </p>
        <Button onClick={doSync} busy={busy === 'sync'} disabled={!!busy || !settings.financeEnabled}>مزامنة</Button>
        {progress && busy === 'sync' && <span className="mr-3 text-sm text-muted">{progress}</span>}
        {sync && <p className="mt-3 text-sm font-bold text-emerald-700">{sync}</p>}
      </Step>

      <Step n={7} title="بناء الدورات والطلاب والعملاء السابقين من الأرشيف" done={!!histDone}>
        <p className="mb-3 text-sm text-muted">
          يقرأ سندات القبض المرحلة، ويُنشئ منها: الدورات السابقة (بأسماء موحدة، وتُقسم إلى دفعات إذا تباعدت التواريخ)، والطلاب وتسجيلاتهم ودفعاتهم المؤرشفة،
          والعملاء (أفراد وجهات) وطلبات خدماتهم (اشتراكات قوقل وكانفا وجيميناي، استشارات، كتب، إعلانات، ودورات الجهات). الطالب أو العميل الموجود بنفس الاسم يُربط
          ولا يُكرر، والسندات المربوطة بدفعات حالية لا تُكرر. لا يُنشئ أي قيد مالي جديد.
        </p>
        <Button variant="outline" onClick={analyzeHistory} busy={busy === 'hist'} disabled={!!busy}>تحليل الأرشيف</Button>
        {hist && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              <div className="rounded-lg bg-paper p-3"><div className="text-muted">دورات</div><b className="text-lg">{hist.courses.length}</b></div>
              <div className="rounded-lg bg-paper p-3"><div className="text-muted">طلاب جدد</div><b className="text-lg">{hist.students.length}</b>{hist.reusedStudents ? <div className="text-xs text-muted">+ {hist.reusedStudents} موجود</div> : null}</div>
              <div className="rounded-lg bg-paper p-3"><div className="text-muted">تسجيلات</div><b className="text-lg">{hist.enrollments.length}</b></div>
              <div className="rounded-lg bg-paper p-3"><div className="text-muted">عملاء جدد</div><b className="text-lg">{hist.customers.length}</b>{hist.reusedCustomers ? <div className="text-xs text-muted">+ {hist.reusedCustomers} موجود</div> : null}</div>
              <div className="rounded-lg bg-paper p-3"><div className="text-muted">طلبات خدمات/جهات</div><b className="text-lg">{hist.orders.length}</b></div>
            </div>
            <p className="text-xs text-muted">
              من {hist.totalReceipts} سند قبض: {hist.skipped.linked} مربوط مسبقا بدفعات حالية، و{hist.skipped.other} ليست إيرادات (رأس مال، مؤسسة حياة...) فلا تُستورد.
            </p>
            <Table head={['الدورة', 'النوع', 'البداية', 'سندات', 'طلاب', 'الجهة']}>
              {hist.courses.map((c) => (
                <tr key={c.id}>
                  <Td className="font-bold">{c.name}</Td>
                  <Td>{c.mode}</Td>
                  <Td className="whitespace-nowrap">{fmtDate(c.startDate)}</Td>
                  <Td>{c.receipts}</Td>
                  <Td>{c.students || '—'}</Td>
                  <Td className="text-sm">{c.customerName || ''}</Td>
                </tr>
              ))}
            </Table>
            <Button onClick={importHistory} busy={busy === 'histw'} disabled={!!busy}>استيراد البيانات السابقة</Button>
            {progress && busy === 'histw' && <span className="mr-3 text-sm text-muted">{progress}</span>}
            {histDone && <p className="text-sm font-bold text-emerald-700">{histDone}</p>}
          </div>
        )}
      </Step>
    </div>
  );
}
