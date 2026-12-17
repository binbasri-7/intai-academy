import { describe, expect, it } from 'vitest';
import { dayReport, localDay, localToMs, localTime, monthReport, nextPunchType, distanceM, type Punch, type DayMark } from '../../src/lib/attendance';
import type { WorkSchedule } from '../../src/lib/types';

const S: WorkSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', end: '14:00', graceMin: 10, earlyGraceMin: 0 };
let n = 0;
const P = (day: string, time: string, type: 'in' | 'out', extra: Partial<Punch> = {}): Punch => {
  const ms = localToMs(day, time);
  return { id: `p${n++}`, uid: 'u', type, day, method: 'device', at: { toMillis: () => ms }, ...extra };
};
// 2026-12-13 الأحد
const SUN = '2026-12-13';
const LATER = localToMs('2027-01-05', '10:00');

describe('التوقيت المحلي', () => {
  it('اليمن UTC+3', () => {
    const ms = Date.UTC(2026, 11, 13, 21, 30); // 00:30 من 14 محليًا
    expect(localDay(ms)).toBe('2026-12-14');
    expect(localTime(ms)).toBe('00:30');
    expect(localToMs('2026-12-14', '00:30')).toBe(ms);
  });
});

describe('تقرير اليوم', () => {
  it('حضور في الموعد بلا تأخير داخل السماح', () => {
    const r = dayReport(S, SUN, [P(SUN, '08:09', 'in'), P(SUN, '14:00', 'out')], [], LATER);
    expect(r.status).toBe('present');
    expect(r.lateMin).toBe(0);
    expect(r.workedMin).toBe(351);
    expect(r.earlyMin).toBe(0);
  });
  it('التأخير بعد السماح يُحسب من بداية الدوام، والخروج المبكر', () => {
    const r = dayReport(S, SUN, [P(SUN, '08:25', 'in'), P(SUN, '13:30', 'out')], [], LATER);
    expect(r.lateMin).toBe(25);
    expect(r.earlyMin).toBe(30);
    expect(r.workedMin).toBe(305);
  });
  it('فترتان مع استراحة والإضافي', () => {
    const r = dayReport(S, SUN, [P(SUN, '07:50', 'in'), P(SUN, '11:00', 'out'), P(SUN, '11:30', 'in'), P(SUN, '15:00', 'out')], [], LATER);
    expect(r.workedMin).toBe(190 + 210);
    expect(r.overtimeMin).toBe(400 - 360);
    expect(r.lateMin).toBe(0);
  });
  it('دخول مكرر يُهمل، وخروج بلا دخول بصمة ناقصة', () => {
    const r = dayReport(S, SUN, [P(SUN, '08:00', 'in'), P(SUN, '08:01', 'in'), P(SUN, '14:00', 'out'), P(SUN, '14:05', 'out')], [], LATER);
    expect(r.workedMin).toBe(360);
    expect(r.missing).toBe(1);
    expect(r.status).toBe('incomplete');
  });
  it('دخول بلا خروج في يوم مضى: ناقصة ولا تُحسب ساعاته', () => {
    const r = dayReport(S, SUN, [P(SUN, '08:00', 'in')], [], LATER);
    expect(r.status).toBe('incomplete');
    expect(r.workedMin).toBe(0);
    expect(r.missing).toBe(1);
  });
  it('اليوم الجاري: في الدوام وتُحسب الدقائق حتى الآن', () => {
    const r = dayReport(S, SUN, [P(SUN, '08:00', 'in')], [], localToMs(SUN, '10:00'));
    expect(r.status).toBe('ongoing');
    expect(r.workedMin).toBe(120);
  });
  it('الغياب والعطلة والإجازة والملغاة', () => {
    expect(dayReport(S, SUN, [], [], LATER).status).toBe('absent');
    const marks: DayMark[] = [{ id: 'h', day: SUN, kind: 'holiday' }];
    expect(dayReport(S, SUN, [], marks, LATER).status).toBe('holiday');
    expect(dayReport(S, SUN, [], [{ id: 'l', day: SUN, uid: 'u', kind: 'leave' }], LATER).status).toBe('leave');
    expect(dayReport(S, SUN, [P(SUN, '08:00', 'in', { voided: true })], [], LATER).status).toBe('absent');
    expect(dayReport(S, '2026-12-18', [], [], LATER).status).toBe('off'); // الجمعة
  });
  it('قبل بداية المتابعة لا غياب', () => {
    expect(dayReport({ ...S, since: '2026-12-15' }, SUN, [], [], LATER).status).toBe('off');
  });
  it('وقت مختلف ليوم بعينه', () => {
    const r = dayReport({ ...S, perDay: { '0': { start: '09:00', end: '13:00' } } }, SUN, [P(SUN, '09:05', 'in'), P(SUN, '13:00', 'out')], [], LATER);
    expect(r.lateMin).toBe(0);
    expect(r.scheduledMin).toBe(240);
  });
});

describe('تقرير الشهر', () => {
  it('يجمع الحضور والتأخير والغياب', () => {
    const ps = [P('2026-12-13', '08:20', 'in'), P('2026-12-13', '14:00', 'out'), P('2026-12-14', '08:00', 'in'), P('2026-12-14', '14:00', 'out')];
    const marks: DayMark[] = [{ id: 'h', day: '2026-12-15', kind: 'holiday' }];
    const { summary } = monthReport({ ...S, since: '2026-12-13' }, '2026-12', ps, marks, localToMs('2026-12-17', '20:00'));
    // أيام الدوام من 13 إلى 17: 13،14،15(عطلة)،16،17 → المستحقة 4
    expect(summary.workdays).toBe(4);
    expect(summary.holidays).toBe(1);
    expect(summary.presentDays).toBe(2);
    expect(summary.absentDays).toBe(2);
    expect(summary.lateDays).toBe(1);
    expect(summary.lateMin).toBe(20);
    expect(summary.workedMin).toBe(340 + 360);
    expect(summary.rate).toBe(50);
  });
});

describe('مساعدات', () => {
  it('نوع البصمة التالية والمسافة', () => {
    expect(nextPunchType([])).toBe('in');
    expect(nextPunchType([P(SUN, '08:00', 'in')])).toBe('out');
    expect(nextPunchType([P(SUN, '08:00', 'in'), P(SUN, '12:00', 'out')])).toBe('in');
    expect(Math.round(distanceM({ lat: 14.5, lng: 49.1 }, { lat: 14.501, lng: 49.1 }))).toBe(111);
  });
});

import { spacesOf, spaceSeatIds, seatSpace, hallLockKey, DEFAULT_TARIFF } from '../../src/lib/incubator';
describe('قاعات الحاضنة', () => {
  it('الافتراضي: قاعتان بأسعارهما، والتعرفة القديمة تُشتق', () => {
    const d = spacesOf(DEFAULT_TARIFF);
    expect(d.map((x) => [x.name, x.hallPrice, x.capacity])).toEqual([['قاعة الأكاديمية', 9000, 16], ['قاعة المؤسسة الثانية', 4000, 8]]);
    const legacy = spacesOf({ tables: 4, seatsPerTable: 4, room: 4000, roomCapacity: 8 });
    expect(spaceSeatIds(legacy[0])[0]).toBe('T1-S1');
    expect(legacy[1].hallPrice).toBe(4000);
    expect(spaceSeatIds(d[1])[0]).toBe('B:T1-S1');
    expect(seatSpace('B:T1-S1')).toBe('B');
    expect(seatSpace('T1-S1')).toBe('A');
    expect(hallLockKey('B', '9')).toBe('room_9');
    expect(hallLockKey('A', '9')).toBe('room_A_9');
  });
});

describe('دوام بفترتين (8:30–1:00 و4:30–8:00)', () => {
  const T: WorkSchedule = { ...S, start: '08:30', end: '13:00', start2: '16:30', end2: '20:00' };
  it('الحضور الكامل: الاستراحة لا تُحسب والمقرر 8 ساعات', () => {
    const r = dayReport(T, SUN, [P(SUN, '08:30', 'in'), P(SUN, '13:00', 'out'), P(SUN, '16:30', 'in'), P(SUN, '20:00', 'out')], [], LATER);
    expect(r.status).toBe('present');
    expect(r.scheduledMin).toBe(270 + 210);
    expect(r.workedMin).toBe(480);
    expect(r.lateMin + r.earlyMin + r.overtimeMin).toBe(0);
    expect(r.shift!.periods.length).toBe(2);
  });
  it('التأخير والخروج المبكر لكل فترة على حدة', () => {
    const r = dayReport(T, SUN, [P(SUN, '08:50', 'in'), P(SUN, '13:00', 'out'), P(SUN, '16:45', 'in'), P(SUN, '19:30', 'out')], [], LATER);
    expect(r.lateMin).toBe(20 + 15);
    expect(r.earlyMin).toBe(30);
  });
  it('غياب الفترة المسائية = غياب فترة (نصف يوم)', () => {
    const r = dayReport(T, SUN, [P(SUN, '08:30', 'in'), P(SUN, '13:00', 'out')], [], LATER);
    expect(r.status).toBe('partial');
    expect(r.absentPeriods).toBe(1);
    expect(r.earlyMin).toBe(0);
  });
  it('اليوم الجاري وقت الاستراحة ليس غياب فترة', () => {
    const now = localToMs(SUN, '14:00');
    const r = dayReport(T, SUN, [P(SUN, '08:30', 'in'), P(SUN, '13:00', 'out')], [], now);
    expect(r.status).toBe('present');
    expect(r.absentPeriods).toBe(0);
  });
  it('غياب اليوم كله والملخص يحسب نصف اليوم', () => {
    const m = monthReport({ ...T, since: '2026-12-13' }, '2026-12', [P(SUN, '16:30', 'in'), P(SUN, '20:00', 'out')], [], localToMs('2026-12-14', '23:00'));
    expect(m.summary.partialDays).toBe(1);
    expect(m.summary.absentDays).toBe(1); // الاثنين 14
    expect(m.summary.rate).toBe(25); // (1 - 0.5) / 2
  });
  it('يوم مخصص بلا مسائية', () => {
    const r = dayReport({ ...T, perDay: { '0': { start: '08:30', end: '13:00', start2: '', end2: '' } } }, SUN, [P(SUN, '08:30', 'in'), P(SUN, '13:00', 'out')], [], LATER);
    expect(r.status).toBe('present');
    expect(r.scheduledMin).toBe(270);
  });
});
