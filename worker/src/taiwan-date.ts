/**
 * 業務日期工具，規則同 backend/src/common/taiwan-date.ts。
 * 業務日期一律為 'YYYY-MM-DD' 字串，可直接比較大小。
 */

/** 契約接受的日期範圍 */
export const MIN_DATE = '1000-01-01';
export const MAX_DATE = '9999-12-31';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 台灣目前固定為 UTC+8、沒有日光節約時間；直接換算比 Intl 省運算時間 */
export function taiwanToday(now: Date): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** 真實存在且在接受範圍內的日期（拒絕 2026-02-30） */
export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m || value < MIN_DATE) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

export const yearOf = (value: string): number => Number(value.slice(0, 4));
