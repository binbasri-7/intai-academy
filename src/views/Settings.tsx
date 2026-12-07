import { useEffect, useState } from 'react';
import { useSettings } from '../lib/hooks';
import { saveSettings } from '../lib/api';
import type { Currency, Settings } from '../lib/types';
import { useFinAccounts } from '../lib/finHooks';
import { ACC, cashAccountFor, cutoffOf } from '../lib/finance';
import { DEFAULT_REMINDER, fmtDate } from '../lib/format';
import { servicesOf } from '../lib/ops';
import BackupPanel from './BackupPanel';
import { Button, Card, Field, Input, PageHeader, Select, Textarea, errorText, toast } from '../ui';

export default function SettingsView() {
  const current = useSettings();
  const fin = useFinAccounts();
  const [f, setF] = useState<Settings>(current);
  const [methods, setMethods] = useState(current.paymentMethods.join('\n'));
  const [services, setServices] = useState(servicesOf(current).map((x) => `${x.name} | ${x.account}`).join('\n'));
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(current);
  useEffect(() => {
    setF(current);
    setMethods(current.paymentMethods.join('\n'));
    setServices(servicesOf(current).map((x) => `${x.name} | ${x.account}`).join('\n'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const submit = async () => {
    setBusy(true);
    try {
      await saveSettings({
        ...f,
        paymentMethods: methods.split('\n').map((m) => m.trim()).filter(Boolean),
        services: services
          .split('\n')
          .map((l) => l.split('|').map((x) => x.trim()))
          .filter(([n]) => n)
          .map(([name, account]) => ({ name, account: /^\d+$/.test(account || '') ? account : '4210008' })),
      });
      toast('تم حفظ الإعدادات');
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="الإعدادات" subtitle="هذه البيانات تظهر في رأس الكشوفات المصدرة" />
      <Card className="max-w-2xl p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="اسم الأكاديمية" className="sm:col-span-2">
            <Input value={f.academyName} onChange={(e) => setF({ ...f, academyName: e.target.value })} />
          </Field>
          <Field label="الاسم بالإنجليزية" className="sm:col-span-2">
            <Input className="ltr" value={f.academyNameEn} onChange={(e) => setF({ ...f, academyNameEn: e.target.value })} />
          </Field>
          <Field label="رقم التواصل">
            <Input className="ltr" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </Field>
          <Field label="العملة الافتراضية عند التسجيل">
            <Select value={f.defaultCurrency} onChange={(e) => setF({ ...f, defaultCurrency: e.target.value as Currency })}>
              <option value="SAR">ريال سعودي</option>
              <option value="YER">ريال يمني</option>
            </Select>
          </Field>
          <Field label="العنوان" className="sm:col-span-2">
            <Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
          </Field>
          <Field label="طرق الدفع" hint="كل طريقة في سطر" className="sm:col-span-2">
            <Textarea rows={5} value={methods} onChange={(e) => setMethods(e.target.value)} />
          </Field>
        </div>
        <div className="mt-6 grid gap-4 border-t border-line pt-5">
          <Field label="خدمات العملاء" hint="كل خدمة في سطر: اسم الخدمة | رقم حساب الإيراد (مثال: استشارة | 4210007)">
            <Textarea rows={6} value={services} onChange={(e) => setServices(e.target.value)} />
          </Field>
          <Field label="رسالة تذكير السداد (واتساب)" hint="المتغيرات: {الاسم} {المبلغ} {المقابل}">
            <Textarea rows={4} value={f.reminderText || DEFAULT_REMINDER} onChange={(e) => setF({ ...f, reminderText: e.target.value })} />
          </Field>
        </div>
        {fin.cash.length > 0 && (
          <div className="mt-6 border-t border-line pt-5">
            <div className="font-extrabold">أين يسقط كل مبلغ حسب طريقة الدفع</div>
            <p className="mb-3 mt-1 text-sm text-muted">
              النقد يسقط في صندوق النثريات، والمشقاص في الصندوق الرئيسي، وأي طريقة أخرى تبقى معلقة حتى يثبتها المحاسب أو الإدارة ويحدد صندوقها. وكل ما يسجله مسؤول التسجيل أو السكرتير يبقى معلقا حتى التثبيت. تاريخ فاصل الأرشيف: {fmtDate(cutoffOf(f))}.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {methods
                .split('\n')
                .map((m) => m.trim())
                .filter(Boolean)
                .map((m) => (
                  <Field key={m} label={m}>
                    <Select
                      value={cashAccountFor(m, f)}
                      onChange={(e) => setF({ ...f, methodAccounts: { ...(f.methodAccounts || {}), [m]: e.target.value } })}
                    >
                      {fin.cash.filter((a) => a.active).map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                      <option value={ACC.suspense}>معلق حتى يثبته المحاسب أو الإدارة</option>
                    </Select>
                  </Field>
                ))}
            </div>
          </div>
        )}
        <div className="mt-5">
          <Button onClick={submit} busy={busy}>حفظ الإعدادات</Button>
        </div>
      </Card>
      <BackupPanel className="mt-6 max-w-2xl" />
    </>
  );
}
