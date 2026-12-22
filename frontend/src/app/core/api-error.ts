import { HttpErrorResponse } from '@angular/common/http';

/** 後端統一錯誤格式 { code, message, details? } */
export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** 沒有收到後端的標準錯誤時（後端未啟動、代理失敗），一律視為連線問題 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof HttpErrorResponse) {
    const body = error.error as Partial<ApiError> | null;
    if (typeof body?.code === 'string' && typeof body.message === 'string') {
      return { code: body.code, message: body.message, details: body.details };
    }
  }
  return {
    code: 'CONNECTION_FAILED',
    message: '無法連線到後端 API，請確認後端已啟動（npm run start:dev）。',
  };
}
