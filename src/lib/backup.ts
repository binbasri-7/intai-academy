import { collection, getDocs } from 'firebase/firestore';
import { db } from './firebase';
import { clearDirty } from './session';
import { today } from './format';
import { logged } from './audit';

/** كل مجموعات قاعدة البيانات */
export const COLLECTIONS: { name: string; label: string }[] = [
  { name: 'students', label: 'الطلاب' },
  { name: 'courses', label: 'الدورات' },
  { name: 'enrollments', label: 'التسجيلات' },
  { name: 'accounts', label: 'رسوم الطلاب' },
  { name: 'attendance', label: 'الحضور' },
  { name: 'products', label: 'المنتجات' },
  { name: 'sales', label: 'المبيعات' },
  { name: 'fin_accounts', label: 'دليل الحسابات' },
  { name: 'fin_entries', label: 'القيود' },
  { name: 'fin_months', label: 'الأشهر' },
  { name: 'counters', label: 'العدادات' },
  { name: 'settings', label: 'الإعدادات' },
  { name: 'users', label: 'المستخدمون' },
  { name: 'customers', label: 'العملاء' },
  { name: 'orders', label: 'طلبات الخدمات' },
  { name: 'debts', label: 'الديون' },
  { name: 'tasks', label: 'المهام' },
  { name: 'currencies', label: 'العملات' },
  { name: 'migrations', label: 'سجلات الترحيل' },
  { name: 'imports', label: 'دفعات الاستيراد' },
  { name: 'import_keys', label: 'مفاتيح الاستيراد' },
  { name: 'inc_tariffs', label: 'تعرفات الحاضنة' },
  { name: 'inc_plans', label: 'خطط الحاضنة' },
  { name: 'inc_days', label: 'أيام الحاضنة' },
  { name: 'inc_members', label: 'أعضاء الحاضنة' },
  { name: 'inc_qr', label: 'رموز الأعضاء' },
  { name: 'inc_wallets', label: 'محافظ الحاضنة' },
  { name: 'inc_moves', label: 'حركات الحاضنة' },
  { name: 'inc_subs', label: 'اشتراكات الحاضنة' },
  { name: 'inc_sessions', label: 'جلسات الحاضنة' },
  { name: 'inc_locks', label: 'أقفال الحاضنة' },
  { name: 'inc_bookings', label: 'حجوزات القاعة' },
  { name: 'buf_items', label: 'أصناف البوفيه' },
  { name: 'buf_purchases', label: 'مشتريات البوفيه' },
  { name: 'buf_attachments', label: 'مرفقات البوفيه' },
  { name: 'buf_counts', label: 'جرد البوفيه' },
  { name: 'buf_moves', label: 'صندوق البوفيه' },
  { name: 'buf_state', label: 'حالة البوفيه' },
  { name: 'audit_log', label: 'سجل العمليات' },
  { name: 'att_punches', label: 'البصمات' },
  { name: 'att_requests', label: 'طلبات تصحيح البصمة' },
  { name: 'att_days', label: 'العطل والإجازات' },
  { name: 'att_devices', label: 'أجهزة البصمة' },
];

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

/**
 * تنزيل نسخة احتياطية كاملة لكل ما يملك المستخدم صلاحية قراءته:
 * ملف JSON (للاستعادة البرمجية) وملف Excel (للقراءة).
 */
async function downloadBackup_(by: string, onProgress?: (t: string) => void) {
  const data: Record<string, any[]> = {};
  const skipped: string[] = [];
  for (const c of COLLECTIONS) {
    onProgress?.(c.label);
    try {
      const s = await getDocs(collection(db, c.name));
      data[c.name] = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch {
      skipped.push(c.label);
    }
  }
  const stamp = `${today()}_${new Date().toTimeString().slice(0, 5).replace(':', '-')}`;
  const json = { app: 'intai-academy', exportedAt: new Date().toISOString(), by, collections: data };
  download(new Blob([JSON.stringify(json, null, 1)], { type: 'application/json' }), `intai-backup_${stamp}.json`);

  onProgress?.('Excel');
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] } as any;
  const flat = (o: any) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : v]));
  for (const c of COLLECTIONS) {
    if (!data[c.name]?.length) continue;
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data[c.name].map(flat)), c.label.slice(0, 31));
  }
  // أسطر القيود بشكل جدولي (سطر لكل حركة)
  if (data.fin_entries?.length) {
    const rows = data.fin_entries.flatMap((e: any) =>
      (e.lines || []).map((l: any) => ({
        القيد: e.id,
        الرقم: e.number ?? '',
        التاريخ: e.date,
        النوع: e.type,
        الحساب: l.account,
        اسم_الحساب: l.accountName,
        العملة: l.currency,
        مدين: l.debit,
        دائن: l.credit,
        الشخص: e.person || '',
        البيان: e.notes || '',
        الحالة: e.status,
        المصدر: e.source,
      }))
    );
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'أسطر القيود');
  }
  XLSX.writeFile(wb, `intai-backup_${stamp}.xlsx`);
  clearDirty();
  return { skipped, counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])) };
}

/* ---------- تسجيل العمليات في سجل العمليات ---------- */
export const downloadBackup = logged('settings', 'تنزيل نسخة احتياطية', downloadBackup_);
