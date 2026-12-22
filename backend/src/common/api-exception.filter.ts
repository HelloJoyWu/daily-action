import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

interface MappedError {
  status: number;
  body: ApiErrorBody;
}

/** 1205 = 鎖等待逾時、1213 = 死鎖；交易由 TypeORM rollback 後可安全重試 */
const RETRYABLE_DB_ERRNO = new Set([1205, 1213]);

const MESSAGE_BY_STATUS: Record<number, [code: string, message: string]> = {
  400: ['VALIDATION_ERROR', '請求格式不正確'],
  404: ['NOT_FOUND', '找不到請求的資源'],
  413: ['PAYLOAD_TOO_LARGE', '請求內容超過大小上限'],
  415: ['UNSUPPORTED_MEDIA_TYPE', '不支援的內容格式'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function fromStatus(status: number): MappedError {
  const [code, message] = MESSAGE_BY_STATUS[status] ?? [
    HttpStatus[status] ?? 'REQUEST_FAILED',
    '無法處理此請求',
  ];
  return { status, body: { code, message } };
}

export function mapException(exception: unknown): MappedError {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();
    // 程式主動拋出、已帶有 code 的錯誤（AppError 等）原樣回傳
    if (
      isRecord(res) &&
      typeof res.code === 'string' &&
      typeof res.message === 'string'
    ) {
      const body: ApiErrorBody = { code: res.code, message: res.message };
      if (isRecord(res.details)) body.details = res.details;
      return { status, body };
    }
    if (status < 500) return fromStatus(status);
  } else if (exception instanceof QueryFailedError) {
    const driverError: unknown = exception.driverError;
    if (
      isRecord(driverError) &&
      RETRYABLE_DB_ERRNO.has(Number(driverError.errno))
    ) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        body: {
          code: 'TRANSACTION_RETRY_REQUIRED',
          message: '資料正被其他操作使用，本次變更未儲存，請重試',
        },
      };
    }
  } else if (isRecord(exception)) {
    // body-parser 等 middleware 拋出的 http-errors，例如 413
    const status = Number(exception.statusCode);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      return fromStatus(status);
    }
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { code: 'INTERNAL_ERROR', message: '系統發生未預期的錯誤' },
  };
}

/** 所有錯誤統一為 { code, message, details? }；未知錯誤只寫入日誌，不回傳內部細節 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const { status, body } = mapException(exception);
    if (status >= 500) {
      this.logger.error(
        body.code,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(status).json(body);
  }
}
