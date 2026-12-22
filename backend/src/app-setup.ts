import type { NestExpressApplication } from '@nestjs/platform-express';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { createValidationPipe } from './common/validation';

export const API_PREFIX = 'api/v1.1';

/** 框架預設 100 KB，放不下排程契約允許的 65535 筆日期 */
export const JSON_BODY_LIMIT = '8mb';

/** 正式啟動與 HTTP 測試共用同一份設定，避免測到的行為和實際不同 */
export function configureApp(app: NestExpressApplication): void {
  app.setGlobalPrefix(API_PREFIX);
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ApiExceptionFilter());
}
