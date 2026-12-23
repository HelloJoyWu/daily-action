const TAIWAN = 'Asia/Taipei';

/** 台灣今天的日期（YYYY-MM-DD），與電腦所在時區無關 */
export function taiwanToday(now: Date = new Date()): string {
  // en-CA 的日期格式即為 YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TAIWAN,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** 週一～週日 */
export function weekdayLabel(date: string): string {
  return '週' + '日一二三四五六'[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function isWeekend(date: string): boolean {
  return [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

export function addDays(date: string, count: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

/** 真實存在且在後端接受範圍內的 YYYY-MM-DD */
export function isValidDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function yearOf(date: string): number {
  return Number(date.slice(0, 4));
}

/** 後端接受的日期範圍為 1000-01-01～9999-12-31 */
export const MIN_DATE = '1000-01-01';
export const MIN_MONTH = '1000-01';
export const MAX_MONTH = '9999-12';

/** 月份以 YYYY-MM 表示；超出支援範圍時停在邊界 */
export function addMonths(month: string, count: number): string {
  // 直接用月數計算：五位數年份的 ISO 字串格式不同，不能截取
  const index = monthIndex(month) + count;
  if (index < monthIndex(MIN_MONTH)) return MIN_MONTH;
  if (index > monthIndex(MAX_MONTH)) return MAX_MONTH;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

function monthIndex(month: string): number {
  const [year, m] = month.split('-').map(Number);
  return year * 12 + (m - 1);
}

export function daysOfMonth(month: string): string[] {
  const [year, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** 月曆先顯示哪個月：今天起最近的日期；都過去了就看最後一個；沒有日期就看今天 */
export function initialMonth(dates: string[], today: string): string {
  const sorted = [...dates].sort();
  return (sorted.find((d) => d >= today) ?? sorted.at(-1) ?? today).slice(0, 7);
}

/** 12/23、12/24；不是今年的日期加上年份，太多時只列前幾個 */
export function listDates(dates: string[], today: string, max = 12): string {
  const shown = dates.slice(0, max).map((d) => {
    const short = `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    return yearOf(d) === yearOf(today) ? short : `${yearOf(d)}/${short}`;
  });
  return shown.join('、') + (dates.length > max ? ` 等 ${dates.length} 天` : '');
}
