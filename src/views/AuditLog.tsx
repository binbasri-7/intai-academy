import { useMemo, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { useCollection } from '../lib/store';
import { useSettings } from '../lib/hooks';
import { AREA_LABEL, type AuditArea } from '../lib/audit';
import { ROLE_LABELS } from '../lib/roles';
import { localDay, localTime, localToMs } from '../lib/attendance';
import { exportExcel, exportPdf, type Report } from '../lib/exporter';
import type { Role } from '../lib/types';
import { Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Table, Td } from '../ui';

export interface AuditRow {
  id: string;
  at?: { toMillis: () => number } | null;
  uid: string;
  name: string;
  role: string;
  area: AuditArea;
  action: string;
  target?: string | null;
  details?: Record<string, unknown>;
  device?: string;
}

const ms = (r: AuditRow) => (r.at && typeof r.at.toMillis === 'function' ? r.at.toMillis() : Date.now());
const detailText = (d?: Record<string, unknown>) =>
  d
    ? Object.entries(d)
        .filter(([, v]) => v !== '' && v !== null && v !== undefined)
        .map(([k, v]) => (/^a\d+$/.test(k) ? String(v) : `${k}: ${v}`))
        .join(' · ')
    : '';

/** آخر العمليات (للوحة الرئيسية) */
export function useAuditRange(from: string, to: string, enabled = true) {
  const start = useMemo(() => Timestamp.fromMillis(localToMs(from, '00:00')), [from]);
  const end = useMemo(() => Timestamp.fromMillis(localToMs(to, '00:00') + 86400000), [to]);
  const q = useCollection<AuditRow>('audit_log', [['at', '>=', start], ['at', '<', end]], enabled);
  return { ...q, data: [...q.data].sort((a, b) => ms(b) - ms(a)) };
}

export function AuditTable({ rows }: { rows: AuditRow[] }) {
  return (
    <Table head={['الوقت', 'المستخدم', 'القسم', 'العملية', 'التفاصيل', 'الجهاز']}>
      {rows.map((r) => (
        <tr key={r.id}>
          <Td className="whitespace-nowrap text-sm">
            {localDay(ms(r))} <span className="ltr inline-block">{localTime(ms(r))}</span>
          </Td>
          <Td className="whitespace-nowrap">
            <div className="font-bold">{r.name || '—'}</div>
            <div className="text-xs text-muted">{ROLE_LABELS[r.role as Role] || r.role}</div>
          </Td>
          <Td><Badge tone={r.area === 'auth' ? 'gray' : r.area === 'finance' ? 'blue' : r.area === 'attendance' ? 'green' : 'amber'}>{AREA_LABEL[r.area] || r.area}</Badge></Td>
          <Td className="font-bold">{r.action}</Td>
          <Td className="max-w-md text-xs text-ink-2">{detailText(r.details)}</Td>
          <Td className="whitespace-nowrap text-xs text-muted">{r.device}</Td>
        </tr>
      ))}
    </Table>
  );
}

export default function AuditLog() {
  const settings = useSettings();
  const t = localDay(Date.now());
  const [from, setFrom] = useState(t);
  const [to, setTo] = useState(t);
  const [user, setUser] = useState('');
  const [area, setArea] = useState('');
  const [text, setText] = useState('');
  const q = useAuditRange(from, to < from ? from : to);
  const users = useMemo(() => [...new Map(q.data.map((r) => [r.uid, r.name])).entries()], [q.data]);
  const rows = q.data.filter(
    (r) => (!user || r.uid === user) && (!area || r.area === area) && (!text || `${r.action} ${detailText(r.details)} ${r.target || ''}`.includes(text))
  );
  const report = (): Report => ({
    title: 'سجل العمليات',
    info: [['الفترة', `${from} — ${to}`], ['عدد العمليات', String(rows.length)]],
    headers: ['التاريخ', 'الوقت', 'المستخدم', 'الصلاحية', 'القسم', 'العملية', 'التفاصيل', 'الجهاز'],
    rows: rows.map((r) => [localDay(ms(r)), localTime(ms(r)), r.name, ROLE_LABELS[r.role as Role] || r.role, AREA_LABEL[r.area] || r.area, r.action, detailText(r.details), r.device || '']),
    orientation: 'landscape',
    filename: `سجل_العمليات_${from}_${to}`,
  });
  return (
    <>
      <PageHeader title="سجل العمليات" subtitle="كل دخول وخروج وبصمة وعملية في النظام بوقت الخادم. لا يمكن تعديله أو حذفه." />
      <Card className="mb-4 p-4">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="من"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="إلى"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="المستخدم">
            <Select value={user} onChange={(e) => setUser(e.target.value)}>
              <option value="">الكل</option>
              {users.map(([id, n]) => <option key={id} value={id}>{n || id}</option>)}
            </Select>
          </Field>
          <Field label="القسم">
            <Select value={area} onChange={(e) => setArea(e.target.value)}>
              <option value="">الكل</option>
              {Object.entries(AREA_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="بحث"><Input value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <div className="flex items-end gap-2">
            <Button size="sm" variant="outline" onClick={() => exportPdf(report(), settings)}>PDF</Button>
            <Button size="sm" variant="outline" onClick={() => exportExcel(report(), settings)}>Excel</Button>
          </div>
        </div>
      </Card>
      <Card>{q.loading ? <Empty>جار التحميل…</Empty> : rows.length ? <AuditTable rows={rows} /> : <Empty>لا توجد عمليات في هذه الفترة</Empty>}</Card>
    </>
  );
}
