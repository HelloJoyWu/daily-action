import { QueryFailedError } from 'typeorm';

export const DB_ERRNO = {
  DUPLICATE_ENTRY: 1062,
  LOCK_WAIT_TIMEOUT: 1205,
  DEADLOCK: 1213,
  ROW_IS_REFERENCED: 1451,
} as const;

/** 取得 MariaDB 錯誤碼；不是資料庫錯誤時回傳 null */
export function dbErrno(error: unknown): number | null {
  if (!(error instanceof QueryFailedError)) return null;
  const driverError = error.driverError as { errno?: unknown } | undefined;
  return typeof driverError?.errno === 'number' ? driverError.errno : null;
}
