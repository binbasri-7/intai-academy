import { useState } from 'react';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { saveSettings } from '../../lib/api';
import { ACC, SOURCE_LABEL, makeEntry } from '../../lib/finance';
import { MAIN_BOX, OLD_BOXES, adjustmentId, adjustmentLines, oldBoxesCleared, planBoxMerge, type MergePlan } from '../../lib/boxMerge';
import { useFinMonths } from '../../lib/finHooks';
import { CURRENCY_LABEL, fmtDate, nowISO, num, today } from '../../lib/format';
import type { FinEntry } from '../../lib/types';
import { Badge, Button, Table, Td, errorText, toast } from '../../ui';
import { audit } from '../../lib/audit';

async function loadEntries() {
  const s = await getDocs(query(collection(db, 'fin_entries'), where('accounts', 'array-contains-any', [...OLD_BOXES, MAIN_BOX])));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinEntry, 'id'>) }));
}

const bal = (m: Record<string, number>) =>
  Object.entries(m).map(([c, v]) => `${num(v)} ${CURRENCY_LABEL[c as keyof typeof CURRENCY_LABEL] || c}`).join(' · ') || '0';

/** دمج المشقاص والعمقي في الصندوق الرئيسي: معاينة ثم تنفيذ صريح، دون حذف ودون تعديل شهر مقفل */
export default function BoxMerge() {
  const { profile } = useAuth();
  const settings = useSettings();
  const months = useFinMonths();
  const [entries, setEntries] = useState<FinEntry[] | null>(null);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');
  const locked = new Set([...months.map.values()].filter((m: any) => m.locked).map((m: any) => m.id as string));
  const curMonthLocked = locked.has(today().slice(0, 7));

  const preview = async () => {
    setBusy('preview');
    try {
      const es = await loadEntries();
      setEntries(es);
      setPlan(planBoxMerge(es, locked));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  const apply = async () => {
    if (!plan || !entries) return;
    if (curMonthLocked) return toast('الشهر الحالي مقفل؛ قيد التسوية يحتاج شهرا مفتوحا', true);
    if (!window.confirm(`سيُعاد توجيه ${plan.rewrites.length} قيد في الأشهر المفتوحة، ويُنشأ قيد تسوية معلق لكل عملة للأشهر المقفلة. متابعة؟`)) return;
    setBusy('apply');
    try {
      const at = nowISO();
      for (let i = 0; i < plan.rewrites.length; i += 400) {
        const b = writeBatch(db);
        for (const r of plan.rewrites.slice(i, i + 400)) {
          b.update(doc(db, 'fin_entries', r.id), {
            lines: r.after,
            accounts: [...new Set(r.after.map((l) => l.account))],
            ...(r.cashAccountChange ? { cashAccount: MAIN_BOX } : {}),
            ...(r.internal ? { internalTransfer: true } : {}),
            boxMerged: at,
          });
        }
        await b.commit();
      }
      const adj: string[] = [];
      for (const cur of Object.keys(plan.lockedBalances)) {
        if (!plan.lockedBalances[cur]) continue;
        const id = adjustmentId(cur);
        if ((await getDoc(doc(db, 'fin_entries', id))).exists()) continue;
        const lines = adjustmentLines(entries, locked, cur);
        if (!lines.length) continue;
        await setDoc(
          doc(db, 'fin_entries', id),
          makeEntry({
            type: 'journal',
            date: today(),
            lines,
            notes: `تسوية موثقة: نقل رصيد المشقاص/العمقي في الأشهر المقفلة (${plan.lockedMonths.join('، ')}) إلى الصندوق الرئيسي دون تعديلها`,
            source: 'adjustment',
            status: 'draft',
            by: profile!.name,
          })
        );
        adj.push(id);
      }
      const fixMap = Object.fromEntries(Object.entries(settings.methodAccounts || {}).map(([k, v]) => [k, OLD_BOXES.includes(v) ? ACC.mainBox : v]));
      await saveSettings({ ...settings, methodAccounts: { ...fixMap, 'المشقاص': ACC.mainBox, 'مصرف المشقاص': ACC.mainBox, 'العمقي': ACC.mainBox, 'نقدا': ACC.pettyBox, 'نقد': ACC.pettyBox } });
      await setDoc(doc(db, 'migrations', `boxmerge_${Date.now()}`), { kind: 'boxmerge', at, by: profile!.name, rewritten: plan.rewrites.map((r) => r.id), adjustments: adj, lockedMonths: plan.lockedMonths, before: plan.before, mainBefore: plan.mainBefore, mainAfter: plan.mainAfter });
      void audit('migration', 'دمج الصناديق القديمة في الصندوق الرئيسي', { rewritten: plan.rewrites.length, adjustments: adj.length });
      setDone(`أُعيد توجيه ${plan.rewrites.length} قيد، وأُنشئ ${adj.length} قيد تسوية معلق (ثبّته من «بانتظار التثبيت»). أوقف الحسابين بعد تثبيت التسوية.`);
      await preview();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  const deactivate = async () => {
    setBusy('off');
    try {
      const es = await loadEntries();
      const c = oldBoxesCleared(es);
      if (!c.cleared) throw new Error(c.pending ? `توجد ${c.pending} مسودة على الحسابين القديمين؛ ثبّتها أو ارفضها أولا` : `الرصيد لم يصفُر بعد: ${c.left.map(([k, v]) => `${k} = ${num(v)}`).join('، ')}`);
      for (const id of OLD_BOXES) {
        if ((await getDoc(doc(db, 'fin_accounts', id))).exists()) await updateDoc(doc(db, 'fin_accounts', id), { active: false, cash: null, note: 'أُوقف بعد دمجه في الصندوق الرئيسي ومطابقة رصيده' });
      }
      void audit('migration', 'إيقاف حسابي المشقاص والعمقي');
      toast('أُوقف الحسابان');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={preview} busy={busy === 'preview'} disabled={!!busy}>معاينة الدمج</Button>
        {plan && <Button onClick={apply} busy={busy === 'apply'} disabled={!!busy || (!plan.rewrites.length && !Object.values(plan.lockedBalances).some(Boolean)) || plan.alreadyMerged > 0 && !plan.rewrites.length}>تنفيذ الدمج</Button>}
        <Button variant="ghost" onClick={deactivate} busy={busy === 'off'} disabled={!!busy}>إيقاف الحسابين بعد المطابقة</Button>
      </div>
      {plan && (
        <>
          <div className="grid gap-1 rounded-lg border border-line p-3">
            <div>رصيد المشقاص والعمقي (المثبت): <b>{bal(plan.before)}</b></div>
            <div>الصندوق الرئيسي قبل: <b>{bal(plan.mainBefore)}</b> ← بعد: <b>{bal(plan.mainAfter)}</b></div>
            <div>قيود في أشهر مفتوحة يُعاد توجيهها: <b>{plan.rewrites.length}</b> (منها تحويلات داخلية: {plan.rewrites.filter((r) => r.internal).length})</div>
            <div>قيود في أشهر مقفلة لا تُلمس: <b>{plan.lockedEntries}</b> {plan.lockedMonths.length > 0 && `(${plan.lockedMonths.join('، ')})`} — تُنقل أرصدتها بقيد تسوية: <b>{bal(plan.lockedBalances)}</b></div>
            {plan.alreadyMerged > 0 && <div className="text-emerald-700">قيد التسوية موجود مسبقا: التنفيذ المتكرر لا يكرره.</div>}
            {curMonthLocked && <div className="text-red-700">الشهر الحالي مقفل؛ افتحه أو انتظر الشهر التالي.</div>}
          </div>
          {plan.rewrites.length > 0 && (
            <Table head={['القيد', 'التاريخ', 'الحالة', 'قبل', 'بعد', '']}>
              {plan.rewrites.slice(0, 200).map((r) => (
                <tr key={r.id}>
                  <Td className="text-xs">{r.id}</Td>
                  <Td>{fmtDate(r.date)}</Td>
                  <Td>{r.status === 'posted' ? 'مثبت' : 'معلق'}</Td>
                  <Td className="text-xs">{r.before.map((l) => `${l.account} ${num(l.debit || l.credit)}${l.debit ? 'م' : 'د'}`).join(' / ')}</Td>
                  <Td className="text-xs">{r.after.map((l) => `${l.account} ${num(l.debit || l.credit)}${l.debit ? 'م' : 'د'}`).join(' / ')}</Td>
                  <Td>{r.internal && <Badge tone="amber">تحويل داخلي</Badge>}</Td>
                </tr>
              ))}
            </Table>
          )}
        </>
      )}
      {done && <p className="font-bold text-emerald-700">{done}</p>}
      <p className="text-xs text-muted">لا يُحذف أي قيد ولا يُعدل أي شهر مقفل. كل سطر يُعاد توجيهه يحفظ حسابه الأصلي. نوع قيد التسوية: {SOURCE_LABEL.adjustment}.</p>
    </div>
  );
}
