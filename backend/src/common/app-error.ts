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

/** 輸入格式錯誤；fields 為欄位路徑（例如 dates.0.date）對應的錯誤訊息 */
export class ValidationError extends AppError {
  constructor(fields: Record<string, string[]>) {
    super('VALIDATION_ERROR', '輸入資料格式不正確', HttpStatus.BAD_REQUEST, {
      fields,
    });
  }
}

/** 樂觀鎖衝突；subject 例如「這項工作」 */
export class VersionConflictError extends AppError {
  constructor(subject: string, currentVersion: number) {
    super(
      'VERSION_CONFLICT',
      `${subject}已被其他操作修改，請重新載入後再試`,
      HttpStatus.CONFLICT,
      { currentVersion },
    );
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
