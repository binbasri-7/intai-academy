import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { downloadBackup } from '../lib/backup';
import { Button, Card, errorText, toast } from '../ui';

export default function BackupPanel({ className }: { className?: string }) {
  const { profile } = useAuth();
  const [busy, setBusy] = useState('');
  const run = async () => {
    setBusy('…');
    try {
      const r = await downloadBackup(profile?.name || '', (t) => setBusy(t));
      toast(r.skipped.length ? `تم التنزيل (بدون: ${r.skipped.join('، ')} لعدم الصلاحية)` : 'تم تنزيل النسخة الاحتياطية');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  };
  return (
    <Card className={`flex flex-wrap items-center justify-between gap-3 p-4 ${className || ''}`}>
      <div>
        <div className="font-extrabold">النسخة الاحتياطية</div>
        <div className="text-sm text-muted">تنزيل كل بيانات النظام على جهازك: ملف JSON للاستعادة وملف Excel للقراءة. احفظهما في مكان آمن.</div>
      </div>
      <Button variant="dark" onClick={run} disabled={!!busy}>{busy ? `جار التنزيل: ${busy}` : 'تنزيل نسخة احتياطية كاملة'}</Button>
    </Card>
  );
}
