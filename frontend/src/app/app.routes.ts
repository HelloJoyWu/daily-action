import { Routes } from '@angular/router';
import { CalendarPage } from './pages/calendar/calendar-page';
import { DailyPage } from './pages/daily/daily-page';
import { AutoSchedulePage } from './pages/schedule/auto-schedule-page';
import { ManualSchedulePage } from './pages/schedule/manual-schedule-page';
import { SettingsPage } from './pages/settings/settings-page';
import { StatusPage } from './pages/status/status-page';
import { WorkDetailPage } from './pages/work-detail/work-detail-page';
import { WorkFormPage } from './pages/work-form/work-form-page';
import { WorkTypesPage } from './pages/work-types/work-types-page';
import { WorksPage } from './pages/works/works-page';

export const routes: Routes = [
  { path: 'calendar', component: CalendarPage, title: '月曆｜日有作為' },
  { path: 'works', component: WorksPage, title: '工作｜日有作為' },
  { path: 'works/new', component: WorkFormPage, title: '新增工作｜日有作為' },
  { path: 'works/:id', component: WorkDetailPage, title: '工作內容｜日有作為' },
  { path: 'works/:id/auto', component: AutoSchedulePage, title: '自動排程｜日有作為' },
  { path: 'works/:id/manual', component: ManualSchedulePage, title: '手動調整｜日有作為' },
  { path: 'works/:id/edit', component: WorkFormPage, title: '修改工作｜日有作為' },
  { path: 'daily', component: DailyPage, title: '每日紀錄｜日有作為' },
  { path: 'work-types', component: WorkTypesPage, title: '工作類型｜日有作為' },
  { path: 'status', component: StatusPage, title: '系統狀態｜日有作為' },
  { path: 'settings', component: SettingsPage, title: '設定｜日有作為' },
  { path: '**', redirectTo: 'calendar' },
];
