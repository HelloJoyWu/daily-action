import { Routes } from '@angular/router';
import { StatusPage } from './pages/status/status-page';
import { WorkTypesPage } from './pages/work-types/work-types-page';

export const routes: Routes = [
  { path: 'work-types', component: WorkTypesPage, title: '工作類型｜日有作為' },
  { path: 'status', component: StatusPage, title: '系統狀態｜日有作為' },
  // 工作清單完成後，首頁改為工作清單
  { path: '**', redirectTo: 'work-types' },
];
