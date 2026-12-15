import { useAuth } from '../../lib/auth';
import { go } from '../../lib/hooks';
import { can } from '../../lib/roles';
import { Card, Empty, PageHeader, Tabs } from '../../ui';
import { useTariffs } from './common';
import Board from './Board';
import Members from './Members';
import Room from './Room';
import Collect from './Collect';
import Reports from './Reports';
import IncSettings from './IncSettings';

type T = 'board' | 'members' | 'room' | 'collect' | 'reports' | 'settings';

/** حاضنة الأعمال داخل النظام (بلا تطبيق أو تسجيل دخول منفصل) */
export default function Incubator({ tab }: { tab?: string }) {
  const { profile } = useAuth();
  const role = profile?.role;
  const tariffs = useTariffs();
  const admin = can.incubatorAdmin(role);
  const items: { key: T; label: string }[] = [
    { key: 'board', label: 'اللوحة' },
    { key: 'members', label: 'الأعضاء والأرصدة' },
    { key: 'room', label: 'القاعة' },
    { key: 'collect', label: 'التحصيل' },
    { key: 'reports', label: 'التقارير' },
    ...(admin ? [{ key: 'settings' as T, label: 'الإعدادات' }] : []),
  ];
  // منع الوصول المباشر لتبويب غير مسموح
  const cur: T = items.some((i) => i.key === tab) ? (tab as T) : 'board';
  const t = tariffs.current;
  return (
    <>
      <PageHeader title="حاضنة الأعمال" subtitle="المقاعد والأجهزة والقاعة والعضويات والأرصدة" />
      <Tabs value={cur} onChange={(k) => go(`incubator/${k}`)} items={items} />
      {tariffs.loading ? (
        <Empty>جار التحميل…</Empty>
      ) : cur === 'settings' ? (
        <IncSettings tariffs={tariffs.data} current={t} />
      ) : !t ? (
        <Card><Empty>لم تُضبط تعرفة الحاضنة بعد. {admin ? 'اضبطها من «الإعدادات».' : 'تواصل مع الإدارة.'}</Empty></Card>
      ) : cur === 'members' ? (
        <Members tariff={t} />
      ) : cur === 'room' ? (
        <Room tariff={t} />
      ) : cur === 'collect' ? (
        <Collect />
      ) : cur === 'reports' ? (
        <Reports tariff={t} />
      ) : (
        <Board tariff={t} />
      )}
    </>
  );
}
