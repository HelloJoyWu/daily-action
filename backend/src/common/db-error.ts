import { QueryFailedError } from 'typeorm';

export const DB_ERRNO = {
  DUPLICATE_ENTRY: 1062,
  LOCK_WAIT_TIMEOUT: 1205,
  DEADLOCK: 1213,
  ROW_IS_REFERENCED: 1451,
  REFERENCED_ROW_MISSING: 1452,
} as const;

/**
 * 更新時間須明確指定：TypeORM 預設寫入沒有毫秒的 CURRENT_TIMESTAMP，
 * 會讓 updatedAt 早於同一秒內建立的 createdAt。
 */
export const DB_NOW = () => 'CURRENT_TIMESTAMP(3)';

/** 取得 MariaDB 錯誤碼；不是資料庫錯誤時回傳 null */
export function dbErrno(error: unknown): number | null {
  if (!(error instanceof QueryFailedError)) return null;
  const driverError = error.driverError as { errno?: unknown } | undefined;
  return typeof driverError?.errno === 'number' ? driverError.errno : null;
}
