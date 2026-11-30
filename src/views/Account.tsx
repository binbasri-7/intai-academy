import { useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from 'firebase/auth';
import { useAuth } from '../lib/auth';
import { ROLE_LABELS, ROLE_DESCRIPTIONS } from '../lib/roles';
import { Button, Card, Field, Input, PageHeader, errorText, toast } from '../ui';
import { TOPIC_LABEL, TOPIC_ROLES, setMute } from '../lib/ops';
import type { NotifyTopic } from '../lib/types';

function NotifyPrefs() {
  const { profile } = useAuth();
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  if (!profile) return null;
  const topics = (Object.keys(TOPIC_LABEL) as NotifyTopic[]).filter((t) => t === 'tasks' || TOPIC_ROLES[t].includes(profile.role) || (t === 'enrollments' && profile.role === 'trainer'));
  const mute = profile.mute || [];
  const toggle = (t: NotifyTopic) =>
    setMute(profile.id, mute.includes(t) ? mute.filter((x) => x !== t) : [...mute, t]).then(
      () => toast('تم الحفظ'),
      (e) => toast(errorText(e), true)
    );
  const enable = async () => {
    if (typeof Notification === 'undefined') return toast('المتصفح لا يدعم الإشعارات', true);
    const r = await Notification.requestPermission();
    setPerm(r);
    toast(r === 'granted' ? 'تم تفعيل إشعارات الجهاز' : 'لم يُسمح بالإشعارات من المتصفح', r !== 'granted');
  };
  return (
    <Card className="space-y-3 p-5 md:col-span-2">
      <div className="font-extrabold">الإشعارات</div>
      <p className="text-sm text-muted">اختر ما يهمك. تصلك الإشعارات داخل النظام، وعلى الجهاز إذا فعّلتها.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {topics.map((t) => (
          <label key={t} className="flex items-center gap-3 rounded-lg border border-line p-3">
            <input type="checkbox" checked={!mute.includes(t)} onChange={() => toggle(t)} />
            <span className="text-sm font-bold">{TOPIC_LABEL[t]}</span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {perm === 'granted' ? (
          <span className="text-sm font-bold text-emerald-700">إشعارات الجهاز مفعلة</span>
        ) : (
          <Button variant="outline" onClick={enable} disabled={perm === 'unsupported'}>تفعيل إشعارات الجهاز</Button>
        )}
        <span className="text-xs text-muted">على الآيفون: ثبّت التطبيق على الشاشة الرئيسية أولا ثم فعّل الإشعارات من داخله.</span>
      </div>
    </Card>
  );
}

export default function AccountView() {
  const { user, profile } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);

  const change = async () => {
    if (next.length < 6) return toast('كلمة المرور الجديدة 6 أحرف على الأقل', true);
    if (!user?.email) return;
    setBusy(true);
    try {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
      await updatePassword(user, next);
      setCurrent('');
      setNext('');
      toast('تم تغيير كلمة المرور');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  if (!profile) return null;
  return (
    <>
      <PageHeader title="حسابي" />
      <div className="grid max-w-3xl gap-4 md:grid-cols-2">
        <Card className="p-5">
          <div className="text-lg font-extrabold">{profile.name}</div>
          <div className="ltr mt-1 text-right text-muted">{profile.username}</div>
          <div className="mt-4 text-sm font-bold">{ROLE_LABELS[profile.role]}</div>
          <div className="text-sm text-muted">{ROLE_DESCRIPTIONS[profile.role]}</div>
          <Button variant="outline" className="mt-5" onClick={() => window.dispatchEvent(new Event('intai:logout'))}>تسجيل الخروج</Button>
        </Card>
        <Card className="space-y-4 p-5">
          <div className="font-extrabold">تغيير كلمة المرور</div>
          <Field label="كلمة المرور الحالية">
            <Input type="password" className="ltr" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="كلمة المرور الجديدة">
            <Input type="password" className="ltr" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button onClick={change} busy={busy}>تغيير</Button>
        </Card>
        <NotifyPrefs />
      </div>
    </>
  );
}
