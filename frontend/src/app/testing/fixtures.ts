import type { Work, WorkType } from '../core/api.service';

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

export const page = <T>(items: T[], change: object = {}) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  ...change,
});
