import { useMemo, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { useUsers } from '../lib/hooks';
import { can, ROLE_LABELS } from '../lib/roles';
import { createTask, deleteTask, reviewTask, submitTask } from '../lib/ops';
import { fmtDate, today } from '../lib/format';
import type { Task } from '../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Textarea, cx, errorText, toast } from '../ui';

const STATUS: Record<Task['status'], { label: string; tone: 'gray' | 'blue' | 'green' | 'amber' | 'red' }> = {
  open: { label: 'قيد التنفيذ', tone: 'blue' },
  returned: { label: 'أُعيدت للتعديل', tone: 'red' },
  submitted: { label: 'بانتظار المراجعة', tone: 'amber' },
  done: { label: 'مكتملة', tone: 'green' },
};

export default function TasksPanel() {
  const { profile } = useAuth();
  const manager = can.manageTasks(profile?.role);
  const all = useCollection<Task>('tasks', [], manager);
  const mine = useCollection<Task>('tasks', profile ? [['assignee', profile.id]] : [], !manager && !!profile);
  const tasks = manager ? all.data : mine.data;
  const [form, setForm] = useState(false);
  const [act, setAct] = useState<{ task: Task; kind: 'submit' | 'accept' | 'return' } | null>(null);
  const [showDone, setShowDone] = useState(false);

  const sorted = useMemo(() => {
    const order = { submitted: 0, returned: 1, open: 2, done: 3 } as const;
    return [...tasks].sort((a, b) => order[a.status] - order[b.status] || (a.dueDate || '9').localeCompare(b.dueDate || '9'));
  }, [tasks]);
  const active = sorted.filter((t) => t.status !== 'done');
  const done = sorted.filter((t) => t.status === 'done').slice(0, 15);
  const myActive = active.filter((t) => t.assignee === profile?.id);
  const toReview = manager ? active.filter((t) => t.status === 'submitted') : [];

  if (!manager && tasks.length === 0) return null;

  const row = (t: Task) => {
    const late = t.dueDate && t.dueDate < today() && t.status !== 'done';
    return (
      <div key={t.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold">{t.title}</span>
            <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
            {late && <Badge tone="red">متأخرة</Badge>}
          </div>
          {t.details && <div className="mt-1 whitespace-pre-line text-sm text-ink-2">{t.details}</div>}
          <div className="mt-1 text-xs text-muted">
            {manager ? `المكلف: ${t.assigneeName}` : `من: ${t.createdByName}`}
            {t.dueDate && ` · الموعد ${fmtDate(t.dueDate)}`}
          </div>
          {t.doneNote && <div className="mt-1 text-sm text-emerald-800">ملاحظة الإنجاز: {t.doneNote}</div>}
          {t.reviewNote && t.status === 'returned' && <div className="mt-1 text-sm text-red-700">المطلوب: {t.reviewNote}</div>}
        </div>
        <div className="flex shrink-0 gap-2">
          {t.assignee === profile?.id && (t.status === 'open' || t.status === 'returned') && (
            <Button size="sm" onClick={() => setAct({ task: t, kind: 'submit' })}>تم الإنجاز</Button>
          )}
          {manager && t.status === 'submitted' && (
            <>
              <Button size="sm" onClick={() => setAct({ task: t, kind: 'accept' })}>قبول</Button>
              <Button size="sm" variant="outline" onClick={() => setAct({ task: t, kind: 'return' })}>طلب تعديل</Button>
            </>
          )}
          {manager && t.status !== 'submitted' && (
            <Button
              size="sm"
              variant="ghost"
              className="!text-red-600"
              onClick={() => window.confirm('حذف المهمة؟') && deleteTask(t.id).catch((e) => toast(errorText(e), true))}
            >
              حذف
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
        <div className="font-extrabold">
          {manager ? 'المهام' : 'مهامي'}
          {toReview.length > 0 && <span className="mr-2 text-sm font-bold text-amber-700">{toReview.length} بانتظار مراجعتك</span>}
          {myActive.length > 0 && manager && <span className="mr-2 text-sm font-bold text-brand">{myActive.length} مكلف بها</span>}
        </div>
        {manager && <Button size="sm" onClick={() => setForm(true)}>إضافة مهمة</Button>}
      </div>
      {active.length === 0 ? (
        <Empty>لا توجد مهام قائمة.</Empty>
      ) : (
        <div className="divide-y divide-line">{active.map(row)}</div>
      )}
      {done.length > 0 && (
        <div className="border-t border-line">
          <button className="w-full px-4 py-2 text-right text-sm font-bold text-muted" onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'إخفاء' : 'عرض'} المكتملة ({done.length})
          </button>
          {showDone && <div className={cx('divide-y divide-line opacity-70')}>{done.map(row)}</div>}
        </div>
      )}
      {form && <TaskForm onClose={() => setForm(false)} />}
      {act && <TaskAction {...act} onClose={() => setAct(null)} />}
    </Card>
  );
}

function TaskForm({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth();
  const users = useUsers();
  const list = users.data.filter((u) => u.active && u.role !== 'ai_agent');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const u = list.find((x) => x.id === assignee);
    if (!title.trim() || !u) return toast('اكتب المهمة واختر الشخص', true);
    setBusy(true);
    try {
      await createTask({ id: profile!.id, name: profile!.name }, { title: title.trim(), details, assignee: u, dueDate: due });
      toast(`أُرسلت المهمة إلى ${u.name}`);
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="مهمة جديدة"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>إرسال المهمة</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="المهمة">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="التفاصيل">
          <Textarea value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="الشخص المطلوب منه">
            <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">اختر</option>
              {list.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({ROLE_LABELS[u.role]})</option>
              ))}
            </Select>
          </Field>
          <Field label="الموعد (اختياري)">
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function TaskAction({ task, kind, onClose }: { task: Task; kind: 'submit' | 'accept' | 'return'; onClose: () => void }) {
  const { profile } = useAuth();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const me = { id: profile!.id, name: profile!.name };
  const title = kind === 'submit' ? 'إنهاء المهمة' : kind === 'accept' ? 'قبول المهمة' : 'طلب تعديل إضافي';
  const submit = async () => {
    if (kind === 'return' && !note.trim()) return toast('اكتب المطلوب تعديله', true);
    setBusy(true);
    try {
      if (kind === 'submit') await submitTask(me, task, note);
      else await reviewTask(me, task, kind === 'accept', note);
      toast(kind === 'submit' ? 'أُرسل الإنجاز للمراجعة' : kind === 'accept' ? 'تم قبول المهمة' : 'أُعيدت المهمة');
      onClose();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button onClick={submit} busy={busy}>تأكيد</Button>
        </>
      }
    >
      <p className="mb-3 font-bold">{task.title}</p>
      <Field label={kind === 'submit' ? 'ملاحظة الإنجاز (اختياري)' : kind === 'accept' ? 'ملاحظة (اختياري)' : 'المطلوب تعديله'}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}
