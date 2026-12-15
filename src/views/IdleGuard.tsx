import { useEffect, useRef, useState } from 'react';
import { IDLE_LIMIT, IDLE_WARN, bindActivity, idleMs, touch } from '../lib/idle';
import { Button } from '../ui';

/**
 * مراقبة الخمول لكل الأدوار: تنبيه عند 270 ثانية بعدّاد تنازلي، وخروج عند 300 ثانية.
 * يُفحص فورا عند عودة التبويب أو استئناف الجهاز، ولا تمنعه نافذة النسخة الاحتياطية.
 */
export default function IdleGuard({ onExpire, onRemoteLogout }: { onExpire: () => void; onRemoteLogout: () => void }) {
  const [left, setLeft] = useState<number | null>(null);
  const fired = useRef(false);
  const cb = useRef({ onExpire, onRemoteLogout });
  cb.current = { onExpire, onRemoteLogout };

  useEffect(() => {
    // لا نعتبر فتح الصفحة نشاطا: الطابع يُكتب عند تسجيل الدخول أو بأول نشاط فعلي
    const check = () => {
      if (fired.current) return;
      const idle = idleMs();
      if (idle >= IDLE_LIMIT) {
        fired.current = true;
        setLeft(null);
        cb.current.onExpire();
      } else if (idle >= IDLE_WARN) setLeft(Math.ceil((IDLE_LIMIT - idle) / 1000));
      else setLeft(null);
    };
    const unbind = bindActivity(() => {
      if (fired.current) return;
      fired.current = true;
      cb.current.onRemoteLogout();
    });
    const t = window.setInterval(check, 1000);
    const vis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    check();
    return () => {
      unbind();
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);

  if (left === null) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink/60 p-4" role="alertdialog" aria-label="تنبيه الخمول">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-xl">
        <img src="/logo.png" alt="" className="mx-auto mb-3 h-12 w-12" />
        <div className="text-lg font-extrabold">ستُغلق الجلسة لعدم النشاط</div>
        <div className="my-4 text-4xl font-extrabold text-brand" data-testid="idle-countdown">{left}</div>
        <p className="mb-4 text-sm text-muted">ثانية متبقية. أي نشاط يمدد الجلسة.</p>
        <Button className="w-full" onClick={() => { touch(); setLeft(null); }}>متابعة العمل</Button>
      </div>
    </div>
  );
}
