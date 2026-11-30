import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../lib/auth';
import { useCollection } from '../lib/store';
import { go } from '../lib/hooks';
import { markAllRead, markRead } from '../lib/ops';
import { today, fmtDate } from '../lib/format';
import type { AppNotification } from '../lib/types';
import { cx } from '../ui';

const since = () => {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  return d.toISOString().slice(0, 10);
};

export function useNotifications() {
  const { profile } = useAuth();
  const [from] = useState(since);
  const q = useCollection<AppNotification>('notifications', profile ? [['to', profile.id], ['createdAt', '>=', from]] : [], !!profile);
  const list = useMemo(() => [...q.data].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [q.data]);
  return { list, unread: list.filter((n) => !n.read), loading: q.loading };
}

/** إظهار إشعار على الجهاز (يعمل والتطبيق مفتوح أو في الخلفية) */
async function showDeviceNotification(n: AppNotification) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body: n.body, icon: '/icons/icon-192.png', badge: '/favicon.png', tag: n.id, data: { link: n.link || '' }, dir: 'rtl' as const, lang: 'ar' };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(n.title, opts);
    else new Notification(n.title, opts);
  } catch {
    /* تجاهل */
  }
}

/** يراقب الإشعارات الجديدة ويعرضها على الجهاز */
export function NotificationWatcher() {
  const { list } = useNotifications();
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(list.map((n) => n.id));
      return;
    }
    list.forEach((n) => {
      if (!seen.current!.has(n.id)) {
        seen.current!.add(n.id);
        if (!n.read) showDeviceNotification(n);
      }
    });
  }, [list]);
  return null;
}

export function Bell({ compact }: { compact?: boolean }) {
  const { list, unread } = useNotifications();
  const [open, setOpen] = useState(false);
  const open1 = (n: AppNotification) => {
    if (!n.read) markRead(n.id).catch(() => {});
    setOpen(false);
    if (n.link !== undefined) go(n.link);
  };
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={cx(
          'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm font-bold',
          unread.length ? 'border-brand bg-brand-soft text-brand-dark' : 'border-line text-ink-2 hover:border-ink',
          compact && 'h-8 py-0'
        )}
      >
        <span>الإشعارات</span>
        {unread.length > 0 && <span className="rounded-full bg-brand px-2 text-xs text-white">{unread.length}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="fixed inset-x-3 top-16 z-50 max-h-[70dvh] overflow-y-auto rounded-xl border border-line bg-white shadow-xl lg:absolute lg:inset-x-auto lg:right-0 lg:top-auto lg:mt-2 lg:w-80">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <b>الإشعارات</b>
              {unread.length > 0 && (
                <button className="text-xs font-bold text-brand" onClick={() => markAllRead(unread.map((n) => n.id))}>
                  تحديد الكل كمقروء
                </button>
              )}
            </div>
            {list.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted">لا توجد إشعارات</div>
            ) : (
              list.slice(0, 40).map((n) => (
                <button key={n.id} onClick={() => open1(n)} className={cx('block w-full border-b border-line px-4 py-3 text-right hover:bg-paper', !n.read && 'bg-brand-soft/50')}>
                  <div className="text-sm font-bold">{n.title}</div>
                  <div className="mt-0.5 text-xs text-ink-2">{n.body}</div>
                  <div className="mt-1 text-[11px] text-muted">
                    {n.fromName} · {n.createdAt.slice(0, 10) === today() ? n.createdAt.slice(11, 16) : fmtDate(n.createdAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
