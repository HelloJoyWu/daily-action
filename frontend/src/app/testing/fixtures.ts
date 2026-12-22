import type { PlannedDate, Work, WorkType, YearHolidays } from '../core/api.service';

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
