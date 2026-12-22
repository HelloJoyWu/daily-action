/**
 * 業務日期工具。
 *
 * 規格（DEC-02）以 Asia/Taipei 的「今天」作為判斷基準，與伺服器所在時區無關。
 * 業務日期一律以 'YYYY-MM-DD' 字串表示，比較時可直接用字串大小比較。
 */

export const BUSINESS_TIME_ZONE = 'Asia/Taipei';

/** 契約接受的日期範圍（資料庫 DATE 的有效範圍） */
export const MIN_DATE = '1000-01-01';
export const MAX_DATE = '9999-12-31';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 取得 Asia/Taipei 當地日期（YYYY-MM-DD）。 */
export function taiwanToday(now: Date = new Date()): string {
  // en-CA 的日期格式即為 YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** 檢查是否為真實存在且在接受範圍內的 YYYY-MM-DD 日期（拒絕 2026-02-30 這類日期）。 */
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

function toUtcDate(value: string): Date {
  if (!isValidIsoDate(value)) {
    throw new Error(`Invalid date: ${value}`);
  }
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtcDate(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

/** 結果超出 MIN_DATE～MAX_DATE 時拋出 RangeError，不回傳無法比較的日期字串 */
export function addDays(value: string, days: number): string {
  const dt = toUtcDate(value);
  dt.setUTCDate(dt.getUTCDate() + days);
  if (
    Number.isNaN(dt.getTime()) ||
    dt < toUtcDate(MIN_DATE) ||
    dt > toUtcDate(MAX_DATE)
  ) {
    throw new RangeError(`Date out of range: ${value} + ${days} days`);
  }
  return fromUtcDate(dt);
}

/** 0 = 週日、6 = 週六 */
export function dayOfWeek(value: string): number {
  return toUtcDate(value).getUTCDay();
}

export function isWeekend(value: string): boolean {
  const dow = dayOfWeek(value);
  return dow === 0 || dow === 6;
}

export function yearOf(value: string): number {
  return Number(value.slice(0, 4));
}

export function daysInYear(year: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return leap ? 366 : 365;
}

/** 包含頭尾的日期序列 */
export function eachDate(start: string, end: string): string[] {
  const result: string[] = [];
  if (start > end) return result;
  // 先比對再前進，end 為 MAX_DATE 時不會跨出範圍
  for (let d = start; ; d = addDays(d, 1)) {
    result.push(d);
    if (d >= end) return result;
  }
}

/** 日期區間涵蓋的所有年份（遞增） */
export function yearsBetween(start: string, end: string): number[] {
  const years: number[] = [];
  for (let y = yearOf(start); y <= yearOf(end); y++) years.push(y);
  return years;
}
