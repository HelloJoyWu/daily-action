import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** 所有錯誤統一為 { code, message, details? }，與 Docker 版相同 */
export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    status: ContentfulStatusCode,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  body() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

/** 輸入格式錯誤；fields 為欄位路徑對應的錯誤訊息 */
export const validationError = (fields: Record<string, string[]>) =>
  new AppError(400, 'VALIDATION_ERROR', '輸入資料格式不正確', { fields });

/** 樂觀鎖衝突；subject 例如「這項工作」 */
export const versionConflict = (subject: string, currentVersion: number) =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    `${subject}已被其他操作修改，請重新載入後再試`,
    { currentVersion },
  );

export const workNotFound = () =>
  new AppError(404, 'WORK_NOT_FOUND', '找不到這項工作');

export const workTypeNotFound = () =>
  new AppError(404, 'WORK_TYPE_NOT_FOUND', '找不到這個工作類型');

export const messageOf = (e: unknown): string =>
  e instanceof Error ? `${e.message} ${messageOf(e.cause ?? '')}` : String(e);

/** 未知錯誤只寫入日誌，不回傳內部細節 */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  // 訊息出自 https://developers.cloudflare.com/d1/observability/debug-d1/
  if (/free tier/i.test(messageOf(e))) {
    return new AppError(
      503,
      'DAILY_LIMIT_REACHED',
      '今天的免費用量已經用完，這次操作沒有完成。請在台灣時間早上 8 點之後再試。',
    );
  }
  if (/Exceeded maximum DB size/i.test(messageOf(e))) {
    return new AppError(
      507,
      'STORAGE_FULL',
      '儲存空間已滿，這次操作沒有完成。請通知管理者。',
    );
  }
  // 只有排隊階段就被拒絕、確定沒有執行的情況，才能告訴使用者「未儲存」
  if (/D1 DB is overloaded/i.test(messageOf(e))) {
    return new AppError(
      503,
      'TRANSACTION_RETRY_REQUIRED',
      '資料正被其他操作使用，本次變更未儲存，請重試',
    );
  }
  return new AppError(500, 'INTERNAL_ERROR', '系統發生未預期的錯誤');
}
