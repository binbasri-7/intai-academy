import { useState } from 'react';
import { useMemo } from 'react';
import { ensureStudentFor, saveStudentPerson } from '../lib/peopleApi';
import { useCollection } from '../lib/store';
import { findCandidates } from '../lib/people';
import { useAuth } from '../lib/auth';
import type { Customer, Student } from '../lib/types';
import { Badge, Button, Field, Input, Modal, Select, Textarea, errorText, toast } from '../ui';

export default function StudentForm({
  student,
  onClose,
  onSaved,
}: {
  student?: Student | null;
  onClose: () => void;
  onSaved?: (s: Student) => void;
}) {
  const { profile } = useAuth();
  const [f, setF] = useState<Partial<Student>>(
    student || { name: '', phone: '', whatsapp: '', gender: '', city: '', idNumber: '', qualification: '', notes: '' }
  );
  const [busy, setBusy] = useState(false);
  const all = useCollection<Student>('students');
  const customers = useCollection<Customer>('customers');
  // البحث أولا: عملاء (وطلاب قدامى لم يُربطوا بعد) بنفس الاسم/الجوال/الهوية مع أسباب التطابق والتعارض.
  // لا يُدمج شيء آليا: يختار الموظف "استخدام هذا السجل" أو يتابع بإنشاء جديد.
  const candidates = useMemo(() => {
    if (!f.name || f.name.trim().length < 3) return [];
    const pool = [
      ...customers.data.map((c) => ({ ...c, kind: 'customer' as const })),
      ...all.data.filter((x) => !x.customerId).map((x) => ({ ...x, kind: 'student' as const })),
    ].filter((x) => x.id !== student?.id && x.id !== student?.customerId);
    return findCandidates({ name: f.name, phone: f.phone, whatsapp: f.whatsapp, idNumber: f.idNumber }, pool).slice(0, 5);
  }, [f.name, f.phone, f.whatsapp, f.idNumber, customers.data, all.data, student]);

  const pickExisting = async (p: (typeof candidates)[number]['person']) => {
    setBusy(true);
    try {
      const st = p.kind === 'customer' ? await ensureStudentFor(p as Customer, profile?.name || '') : (p as Student);
      toast('تم اختيار السجل الموجود دون إنشاء مكرر');
      onSaved?.(st);
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof Student) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async () => {
    if (!f.name?.trim()) return toast('اكتب اسم الطالب', true);
    setBusy(true);
    try {
      const data = { ...f, name: f.name.trim(), phone: (f.phone || '').trim() };
      if (!student && candidates.some((c) => c.level === 'exact') && !window.confirm('يوجد سجل مطابق تماما. إنشاء سجل جديد رغم ذلك؟')) return;
      const saved = await saveStudentPerson(data as Student, profile?.name || '');
      toast(student ? 'تم حفظ التعديلات (في سجل العميل الموحد)' : 'تمت إضافة الطالب');
      onSaved?.({ ...(data as Student), ...saved, createdAt: saved.createdAt || student?.createdAt || new Date().toISOString() });
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={student ? 'تعديل بيانات الطالب' : 'إضافة طالب'}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="الاسم الكامل" className="sm:col-span-2">
          <Input value={f.name || ''} onChange={set('name')} autoFocus />
          {candidates.length > 0 && (
            <div className="mt-2 space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2">
              <div className="text-xs font-bold text-amber-800">سجلات محتملة لنفس الشخص (لا دمج آلي):</div>
              {candidates.map((c) => (
                <div key={c.person.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-white p-2 text-xs">
                  <div>
                    <b>{c.person.name}</b> <span className="ltr">{c.person.phone}</span>{' '}
                    {(c.person as Customer).customerNo ? <span className="text-muted">· عميل رقم {(c.person as Customer).customerNo}</span> : <span className="text-muted">· طالب غير مربوط</span>}
                    <div className="text-emerald-700">{c.reasons.join(' · ')}</div>
                    {c.conflicts.length > 0 && <div className="text-red-700">{c.conflicts.join(' · ')}</div>}
                  </div>
                  <div className="flex items-center gap-1">
                    <Badge tone={c.level === 'exact' ? 'green' : c.level === 'strong' ? 'amber' : 'gray'}>{c.level === 'exact' ? 'مطابق' : c.level === 'strong' ? 'قوي' : 'محتمل'}</Badge>
                    {!student && <Button size="sm" variant="outline" onClick={() => pickExisting(c.person)} busy={busy}>استخدام هذا السجل</Button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Field>
        <Field label="رقم الجوال">
          <Input className="ltr" inputMode="tel" value={f.phone || ''} onChange={set('phone')} />
        </Field>
        <Field label="رقم الواتساب">
          <Input className="ltr" inputMode="tel" value={f.whatsapp || ''} onChange={set('whatsapp')} />
        </Field>
        <Field label="الجنس">
          <Select value={f.gender || ''} onChange={set('gender')}>
            <option value="">—</option>
            <option>ذكر</option>
            <option>أنثى</option>
          </Select>
        </Field>
        <Field label="المدينة">
          <Input value={f.city || ''} onChange={set('city')} />
        </Field>
        <Field label="رقم الهوية">
          <Input className="ltr" value={f.idNumber || ''} onChange={set('idNumber')} />
        </Field>
        <Field label="المؤهل / الوظيفة">
          <Input value={f.qualification || ''} onChange={set('qualification')} />
        </Field>
        <Field label="ملاحظات" className="sm:col-span-2">
          <Textarea value={f.notes || ''} onChange={set('notes')} />
        </Field>
      </div>
    </Modal>
  );
}
