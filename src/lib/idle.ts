/**
 * الخروج الآلي بعد خمول الموظف: 300 ثانية من آخر نشاط بشري، وتنبيه عند 270.
 * - النشاط: النقر واللمس والكتابة والتمرير والحركة الفعلية للمؤشر (أحداث موثوقة isTrusted فقط).
 *   مزامنة Firebase والمؤقتات والإشعارات لا تمر من هنا فلا تُعد نشاطا.
 * - آخر نشاط مشترك بين تبويبات الجهاز نفسه عبر localStorage (+ BroadcastChannel للسرعة).
 * - عند فتح التطبيق أو استئناف الجهاز يُفحص الطابع المحفوظ قبل عرض أي بيانات.
 */

export const IDLE_LIMIT = 300_000;
export const IDLE_WARN = 270_000;
const KEY = 'intai:lastActivity';
const OUT = 'intai:loggedOutAt';

let mem = 0;

function read(): number {
  try {
    return Number(localStorage.getItem(KEY)) || mem;
  } catch {
    return mem;
  }
}

/** آخر نشاط معروف (الأحدث بين هذا التبويب والمشترك) */
export const lastActivity = () => Math.max(mem, read());

export function touch(now = Date.now()) {
  mem = now;
  try {
    localStorage.setItem(KEY, String(now));
  } catch {
    /* وضع خاص أو تخزين ممنوع: يبقى الطابع في الذاكرة */
  }
  channel()?.postMessage({ t: 'act', at: now });
}

/** هل انتهت الجلسة؟ (لا يوجد طابع = جلسة قديمة قبل هذه الميزة: تُعتبر منتهية للأمان) */
export function expired(now = Date.now(), last = lastActivity()) {
  return !last || now - last >= IDLE_LIMIT;
}

export const idleMs = (now = Date.now()) => now - lastActivity();

let bc: BroadcastChannel | null | undefined;
function channel() {
  if (bc === undefined) {
    try {
      bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('intai-session') : null;
    } catch {
      bc = null;
    }
  }
  return bc;
}

/** إبلاغ بقية التبويبات بالخروج */
export function broadcastLogout() {
  try {
    localStorage.setItem(OUT, String(Date.now()));
    localStorage.removeItem(KEY);
  } catch {
    /* تجاهل */
  }
  mem = 0;
  channel()?.postMessage({ t: 'out' });
}

/** مسح المسودات المحلية الخاصة بالموظف حتى لا تظهر للحساب التالي */
export function clearLocalDrafts() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('intai:draft:'))
      .forEach((k) => localStorage.removeItem(k));
    sessionStorage.clear();
  } catch {
    /* تجاهل */
  }
}

/**
 * ربط مستمعي النشاط. onOut يُستدعى عند خروج تبويب آخر.
 * يعيد دالة الإلغاء.
 */
export function bindActivity(onOut: () => void) {
  let lastWrite = 0;
  let lastX = -1;
  let lastY = -1;
  const act = (e: Event) => {
    if (!e.isTrusted) return;
    if (e.type === 'mousemove' || e.type === 'pointermove') {
      const m = e as MouseEvent;
      // الحركة الفعلية فقط (بعض المتصفحات ترسل حركة وهمية عند تغيّر الصفحة)
      if (m.clientX === lastX && m.clientY === lastY) return;
      if (lastX >= 0 && Math.abs(m.clientX - lastX) + Math.abs(m.clientY - lastY) < 3) return;
      lastX = m.clientX;
      lastY = m.clientY;
    }
    const now = Date.now();
    mem = now;
    // كتابة المشترك كل ثانيتين على الأكثر
    if (now - lastWrite > 2000) {
      lastWrite = now;
      touch(now);
    }
  };
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'touchmove', 'scroll', 'mousemove', 'input'];
  events.forEach((t) => window.addEventListener(t, act, { capture: true, passive: true }));
  const onStorage = (e: StorageEvent) => {
    if (e.key === OUT && e.newValue) onOut();
  };
  window.addEventListener('storage', onStorage);
  const ch = channel();
  const onMsg = (e: MessageEvent) => {
    if (e.data?.t === 'act') mem = Math.max(mem, Number(e.data.at) || 0);
    if (e.data?.t === 'out') onOut();
  };
  ch?.addEventListener('message', onMsg);
  return () => {
    events.forEach((t) => window.removeEventListener(t, act, { capture: true }));
    window.removeEventListener('storage', onStorage);
    ch?.removeEventListener('message', onMsg);
  };
}
