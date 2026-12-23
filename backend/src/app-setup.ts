import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { join } from 'node:path';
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

/** 正式版由後端直接提供前端畫面；開發時由 ng serve 提供，不使用這段 */
export function serveFrontend(app: NestExpressApplication, dir: string): void {
  const index = join(dir, 'index.html');
  // 檔名含雜湊的檔案內容不會變；index.html 每次都要確認，更新後才不會看到舊畫面
  app.useStaticAssets(dir, {
    index: false,
    setHeaders: (res: Response, path: string) => {
      const hashed = /-[A-Z0-9]{8}\.(js|css)$/.test(path);
      res.setHeader(
        'Cache-Control',
        hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
    },
  });
  // 前端路由（例如 /daily）沒有對應的檔案，一律回傳 index.html
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isPage =
      (req.method === 'GET' || req.method === 'HEAD') &&
      !/^\/api(\/|$)/.test(req.path) &&
      !/\.[^/]+$/.test(req.path);
    if (!isPage) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(index);
  });
}
