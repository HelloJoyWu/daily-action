import type { DailyRecord, DailyRecordInput } from '../../core/api.service';
import { isValidDate } from '../../core/taiwan-date';

const MAX_CONTENT_LENGTH = 16000;

/** 表單上的原始輸入；時數保留文字，才能分辨「沒填」和「填錯」 */
export interface RecordValue {
  /** 空字串代表不關聯工作 */
  workId: string;
  date: string;
  hours: string;
  content: string;
}

export type RecordErrors = Partial<Record<keyof RecordValue, string>>;

export function fromRecord(r: DailyRecord): RecordValue {
  return {
    workId: r.workId ?? '',
    date: r.date,
    hours: String(r.durationHours),
    content: r.content,
  };
}

/** 中文輸入法常打出全形數字與句點 */
const normalizeHours = (hours: string) => hours.normalize('NFKC').replace('。', '.').trim();

export function validateRecord(value: RecordValue, today: string): RecordErrors {
  const errors: RecordErrors = {};
  if (!isValidDate(value.date)) errors.date = '請填日期。';
  else if (value.date > today) errors.date = '不能填未來的日期。';
  const hours = normalizeHours(value.hours);
  if (!/^(\d{1,2}(\.\d)?|\.\d)$/.test(hours) || Number(hours) < 0.1 || Number(hours) > 24) {
    errors.hours = '請輸入 0.1～24 的數字，最多小數 1 位（0.1 小時是 6 分鐘）。';
  }
  const length = [...value.content.trim()].length;
  if (!length) errors.content = '請寫下做了什麼。';
  else if (length > MAX_CONTENT_LENGTH) {
    errors.content = `內容最多 ${MAX_CONTENT_LENGTH} 個字，目前 ${length} 個字。`;
  }
  return errors;
}

export function toRecordInput(value: RecordValue): DailyRecordInput {
  return {
    workId: value.workId || null,
    date: value.date,
    durationHours: Number(normalizeHours(value.hours)),
    content: value.content.trim(),
  };
}
