import type { OutputMode, Work, WorkInput } from '../../core/api.service';

/** 後端與資料庫的技術上限（A4） */
export const MAX_DAYS = 65535;
const MAX_TITLE_LENGTH = 200;

/** 表單上的原始輸入；天數保留文字，才能分辨「沒填」和「填錯」 */
export interface WorkFormValue {
  title: string;
  workTypeId: string;
  outputModes: OutputMode[];
  days: string;
  startDate: string;
}

export type WorkFormErrors = Partial<Record<keyof WorkFormValue, string>>;

export const EMPTY_FORM: WorkFormValue = {
  title: '',
  workTypeId: '',
  outputModes: [],
  days: '',
  startDate: '',
};

export function fromWork(work: Work): WorkFormValue {
  return {
    title: work.title,
    workTypeId: work.workTypeId,
    outputModes: work.outputModes,
    days: String(work.estimatedDurationDays),
    startDate: work.startDate ?? '',
  };
}

export function validateWorkForm(value: WorkFormValue): WorkFormErrors {
  const errors: WorkFormErrors = {};
  const length = [...value.title.trim()].length;
  if (!length) errors.title = '請輸入工作名稱。';
  else if (length > MAX_TITLE_LENGTH) {
    errors.title = `名稱最多 ${MAX_TITLE_LENGTH} 個字，目前 ${length} 個字。`;
  }
  if (!value.workTypeId) errors.workTypeId = '請選擇工作類型。';
  if (!value.outputModes.length) errors.outputModes = '至少選一項。';
  const days = value.days.trim();
  if (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > MAX_DAYS) {
    errors.days = `請輸入 1～${MAX_DAYS} 的整數。`;
  }
  // 日期欄位可輸入五位以上的年份，後端只接受 1000～9999 年
  if (value.startDate && !/^[1-9]\d{3}-\d\d-\d\d$/.test(value.startDate)) {
    errors.startDate = '日期必須在西元 1000～9999 年之間。';
  }
  return errors;
}

export function toWorkInput(value: WorkFormValue): WorkInput {
  return {
    title: value.title.trim(),
    workTypeId: value.workTypeId,
    outputModes: value.outputModes,
    estimatedDurationDays: Number(value.days),
    startDate: value.startDate || null,
  };
}
