import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * 統一錯誤回應格式：
 * { "code": "HOLIDAY_DATA_INCOMPLETE", "message": "...", "details": { ... } }
 * code 供前端判斷，message 供顯示，details 放可識別資訊（例如缺少的年份）。
 */
export class AppError extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus,
    public readonly details?: Record<string, unknown>,
  ) {
    super({ code, message, details }, status);
  }
}

export class HolidayDataIncompleteError extends AppError {
  constructor(public readonly missingYears: number[]) {
    super(
      'HOLIDAY_DATA_INCOMPLETE',
      `缺少 ${missingYears.join('、')} 年完整官方假日資料，無法自動排程。可改為手動指定日期（需確認未經官方假日資料驗證）。`,
      HttpStatus.UNPROCESSABLE_ENTITY,
      { missingYears },
    );
  }
}
