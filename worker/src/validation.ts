import type { Context } from 'hono';
import { AppError, validationError } from './errors.ts';
import { isValidIsoDate } from './taiwan-date.ts';

/** 檢查並轉換一個欄位；不合格時拋出 Invalid */
export type Rule<T> = (value: unknown, field: string) => T;

class Invalid extends Error {
  /** 巢狀欄位的錯誤，例如 { 'dates.0.date': [...] } */
  readonly fields: Record<string, string[]> | undefined;
  constructor(message: string, fields?: Record<string, string[]>) {
    super(message);
    this.fields = fields;
  }
}

type Parsed<R extends Record<string, Rule<unknown>>> = {
  [K in keyof R]: ReturnType<R[K]>;
};

/** 拒絕未知欄位；不做隱含型別轉換。一次回報所有欄位的錯誤 */
export function parse<R extends Record<string, Rule<unknown>>>(
  input: unknown,
  rules: R,
): Parsed<R> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw validationError({ body: ['內容必須是物件'] });
  }
  const { result, fields } = check(input, rules);
  if (Object.keys(fields).length) throw validationError(fields);
  return result;
}

function check<R extends Record<string, Rule<unknown>>>(
  input: object,
  rules: R,
): { result: Parsed<R>; fields: Record<string, string[]> } {
  const source = new Map(Object.entries(input));
  const fields: Record<string, string[]> = {};
  const result: Record<string, unknown> = {};
  for (const key of source.keys()) {
    if (!Object.hasOwn(rules, key)) fields[key] = [`不支援的欄位 ${key}`];
  }
  for (const [key, rule] of Object.entries(rules)) {
    try {
      result[key] = rule(source.get(key), key);
    } catch (e) {
      if (!(e instanceof Invalid)) throw e;
      Object.assign(fields, e.fields ?? { [key]: [e.message] });
    }
  }
  return { result: result as Parsed<R>, fields };
}

/** 物件的清單，uniqueKey 的值不可重複；超過 max 筆時不逐筆檢查，直接拋出 tooMany() */
export const listOf =
  <R extends Record<string, Rule<unknown>>>(
    rules: R,
    uniqueKey: keyof R & string,
    max: number,
    tooMany?: () => Error,
  ): Rule<Parsed<R>[]> =>
  (value, field) => {
    if (!Array.isArray(value)) throw new Invalid(`${field} 必須是清單`);
    if (value.length > max) {
      throw tooMany?.() ?? new Invalid(`${field} 最多 ${max} 筆`);
    }
    const fields: Record<string, string[]> = {};
    const seen = new Set<unknown>();
    const items = value.map((item: unknown, i) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new Invalid(`${field} 的每個項目必須是物件`);
      }
      const checked = check(item, rules);
      for (const [key, messages] of Object.entries(checked.fields)) {
        fields[`${field}.${i}.${key}`] = messages;
      }
      seen.add(checked.result[uniqueKey]);
      return checked.result;
    });
    if (Object.keys(fields).length) throw new Invalid('', fields);
    if (seen.size !== items.length) {
      throw new Invalid(`${field} 的 ${uniqueKey} 不可重複`);
    }
    return items;
  };

export const oneOf =
  <T extends string>(...values: T[]): Rule<T> =>
  (value, field) => {
    if (!values.includes(value as T)) {
      throw new Invalid(`${field} 必須是 ${values.join('、')} 其中之一`);
    }
    return value as T;
  };

/** 至少選一項、不可重複 */
export const someOf =
  <T extends string>(...values: T[]): Rule<T[]> =>
  (value, field) => {
    if (
      !Array.isArray(value) ||
      !value.length ||
      new Set(value).size !== value.length ||
      !value.every((v) => values.includes(v as T))
    ) {
      throw new Invalid(
        `${field} 必須從 ${values.join('、')} 至少選一項，不可重複`,
      );
    }
    return value as T[];
  };

export const flag: Rule<boolean> = (value, field) => {
  if (typeof value !== 'boolean') throw new Invalid(`${field} 必須是布林值`);
  return value;
};

/** 可以不提供，但提供時不可為 null */
export const optional =
  <T>(rule: Rule<T>): Rule<T | undefined> =>
  (value, field) =>
    value === undefined ? undefined : rule(value, field);

export const nullable =
  <T>(rule: Rule<T>): Rule<T | null> =>
  (value, field) =>
    value === null ? null : rule(value, field);

/** 去除前後空白後 1～max 個字；長度以 Unicode 碼點計算 */
export const text =
  (max: number): Rule<string> =>
  (value, field) => {
    const s = typeof value === 'string' ? value.trim() : '';
    // 碼點數不會多於 length，也不會少於 length 的一半，多數情況不必展開
    if (!s || s.length > max * 2 || (s.length > max && [...s].length > max)) {
      throw new Invalid(`${field} 必須是 1～${max} 個字的非空白文字`);
    }
    return s;
  };

/** 頭像代號；圖檔與清單由畫面提供 */
export const avatarId: Rule<string> = (value, field) => {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,30}$/.test(value)) {
    throw new Invalid(`${field} 不是有效的頭像代號`);
  }
  return value;
};

export const color: Rule<string> = (value, field) => {
  const s = typeof value === 'string' ? value.toUpperCase() : '';
  if (!/^#[0-9A-F]{6}$/.test(s)) throw new Invalid(`${field} 必須是 #RRGGBB`);
  return s;
};

export const date: Rule<string> = (value, field) => {
  if (typeof value !== 'string' || !isValidIsoDate(value)) {
    throw new Invalid(`${field} 必須是有效的 YYYY-MM-DD 日期`);
  }
  return value;
};

/** YYYY-MM */
export const month: Rule<string> = (value, field) => {
  if (typeof value !== 'string' || !isValidIsoDate(`${value}-01`)) {
    throw new Invalid(`${field} 必須是有效的 YYYY-MM 月份`);
  }
  return value;
};

/** 編號一律以小寫保存與比對 */
export const uuid: Rule<string> = (value, field) => {
  const s = typeof value === 'string' ? value.toLowerCase() : '';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s)) {
    throw new Invalid(`${field} 必須是 UUID`);
  }
  return s;
};

export const int =
  (min: number, max: number): Rule<number> =>
  (value, field) => {
    if (
      !Number.isInteger(value) ||
      Number(value) < min ||
      Number(value) > max
    ) {
      throw new Invalid(`${field} 必須是 ${min}～${max} 的整數`);
    }
    return Number(value);
  };

export const version = int(1, 4_294_967_295);

export const MAX_DAY_HOURS = 24;

/** 0.1～24、最多小數 1 位；不自行四捨五入。回傳以 0.1 小時為單位的整數 */
export const hours: Rule<number> = (value, field) => {
  if (
    typeof value !== 'number' ||
    !(value >= 0.1 && value <= MAX_DAY_HOURS) ||
    Math.round(value * 10) / 10 !== value
  ) {
    throw new Invalid(
      `${field} 必須是 0.1～${MAX_DAY_HOURS} 的數字，最多小數 1 位`,
    );
  }
  return Math.round(value * 10);
};

/** query string 只接受純數字，拒絕 "5abc"、"1e3"、空字串 */
export const queryInt =
  (min: number, max: number): Rule<number> =>
  (value, field) =>
    int(min, max)(
      typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN,
      field,
    );

/** 沒有提供時使用預設值 */
export const withDefault =
  <T>(rule: Rule<T>, fallback: T): Rule<T> =>
  (value, field) =>
    value === undefined ? fallback : rule(value, field);

export const pageRules = {
  page: withDefault(queryInt(1, Number.MAX_SAFE_INTEGER), 1),
  pageSize: withDefault(queryInt(1, 100), 20),
};

/** 超出 SQLite 整數範圍的頁數一定沒有資料，限制在安全範圍即可 */
export const offsetOf = ({
  page,
  pageSize,
}: {
  page: number;
  pageSize: number;
}) => Math.min((page - 1) * pageSize, Number.MAX_SAFE_INTEGER);

/** 下載連結用來說明替誰下載，已在登入檢查時核對；各 API 不需要處理 */
export const USER_PARAM = 'worklogUser';

export function queryOf<R extends Record<string, Rule<unknown>>>(
  c: Context,
  rules: R,
): Parsed<R> {
  const input: Record<string, unknown> = {};
  // 同一參數重複出現時不猜測要用哪一個
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (key !== USER_PARAM)
      input[key] = values?.length === 1 ? values[0] : values;
  }
  return parse(input, rules);
}

export const idOf = (c: Context): string =>
  parse({ id: c.req.param('id') }, { id: uuid }).id;

const BODY_LIMIT = 1024 * 1024;

const badBody = () => new AppError(400, 'VALIDATION_ERROR', '請求格式不正確');
const tooLarge = () =>
  new AppError(413, 'PAYLOAD_TOO_LARGE', '請求內容超過大小上限');

export async function bodyOf<R extends Record<string, Rule<unknown>>>(
  c: Context,
  rules: R,
  limit = BODY_LIMIT,
): Promise<Parsed<R>> {
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
    throw badBody();
  }
  if (Number(c.req.header('content-length') ?? 0) > limit) throw tooLarge();
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > limit) throw tooLarge();
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw badBody();
  }
  return parse(input, rules);
}
