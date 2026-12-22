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
