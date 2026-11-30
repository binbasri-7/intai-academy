/**
 * حالة الجلسة: هل حصلت تعديلات منذ آخر نسخة احتياطية؟
 * تُستخدم لتذكير تنزيل النسخة الاحتياطية عند الخروج أو إغلاق التبويب.
 */
let dirty = false;
const subs = new Set<() => void>();

export function markDirty() {
  if (!dirty) {
    dirty = true;
    subs.forEach((f) => f());
  }
}
export function clearDirty() {
  dirty = false;
  subs.forEach((f) => f());
}
export const isDirty = () => dirty;
export function onDirtyChange(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}
