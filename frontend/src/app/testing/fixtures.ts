import type {
  CalendarDay,
  CalendarMonth,
  DayView,
  PlannedDate,
  Work,
  WorkSummary,
  WorkType,
  YearHolidays,
} from '../core/api.service';

export const workType = (id: string, name: string): WorkType => ({
  id,
  name,
  color: '#1E88E5',
  createdAt: '',
  updatedAt: '',
});

export const work = (id: string, change: Partial<Work> = {}): Work => ({
  id,
  workTypeId: 't1',
  title: `工作 ${id}`,
  estimatedDurationDays: 5,
  outputModes: ['ADD'],
  startDate: null,
  status: 'IN_PROGRESS',
  completedAt: null,
  version: 1,
  plannedDateCount: 0,
  hasSchedule: false,
  firstPlannedDate: null,
  createdAt: '',
  updatedAt: '',
  ...change,
});

export const planned = (date: string, change: Partial<PlannedDate> = {}): PlannedDate => ({
  id: `p-${date}`,
  date,
  state: 'ACTIVE',
  source: 'AUTO',
  cancelReason: null,
  ...change,
});

/** 只放測試需要的假日；週末由前端自行判斷 */
export const holidays = (
  year: number,
  notes: Record<string, string> = {},
  versionId: string | null = `v${year}`,
): YearHolidays => ({
  year,
  versionId,
  holidays: Object.entries(notes).map(([date, note]) => ({ date, note })),
});

export const page = <T>(items: T[], change: object = {}) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  ...change,
});

export const summary = (id: string, title = `工作 ${id}`): WorkSummary => ({
  id,
  title,
  status: 'IN_PROGRESS',
  workTypeId: 't1',
});

export const record = (id: string, change: Partial<DayView['items'][number]> = {}) => ({
  id,
  workId: 'w1',
  date: '2026-12-23',
  durationHours: 1.5,
  content: `內容 ${id}`,
  version: 1,
  createdAt: '',
  updatedAt: '',
  work: summary('w1'),
  ...change,
});

export const dayView = (
  date: string,
  items: DayView['items'] = [],
  plannedWorks: WorkSummary[] = [],
): DayView => {
  const total = items.reduce((n, r) => n + Math.round(r.durationHours * 10), 0);
  return {
    date,
    totalHours: total / 10,
    remainingHours: (240 - total) / 10,
    items,
    plannedWorks,
  };
};

export const calendarDay = (
  date: string,
  plannedWorkIds: string[],
  recorded: Record<string, number> = {},
  unlinked: number[] = [],
): CalendarDay => {
  const recordedWorks = Object.entries(recorded).map(([workId, hours]) => ({ workId, hours }));
  const unlinkedHours = unlinked.reduce((n, h) => n + h, 0);
  return {
    date,
    plannedWorkIds,
    totalHours: recordedWorks.reduce((n, r) => n + r.hours, unlinkedHours),
    recordCount: recordedWorks.length + unlinked.length,
    unlinkedHours,
    recordedWorks,
  };
};

export const calendarMonth = (
  month: string,
  works: WorkSummary[] = [],
  days: CalendarDay[] = [],
): CalendarMonth => {
  const totalHours = days.reduce((n, d) => n + d.totalHours, 0);
  const unlinkedHours = days.reduce((n, d) => n + d.unlinkedHours, 0);
  const linkedHours = totalHours - unlinkedHours;
  return {
    month,
    totalHours,
    unlinkedHours,
    works: works.map((w) => ({ ...w, version: 7 })),
    days,
    typeHours: linkedHours ? [{ workTypeId: 't1', hours: linkedHours }] : [],
  };
};
