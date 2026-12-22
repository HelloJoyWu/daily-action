import {
  ValidationError as FieldError,
  ParseUUIDPipe,
  ValidationPipe,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ValidateBy, ValidateIf } from 'class-validator';
import { ValidationError } from './app-error';
import { isValidIsoDate } from './taiwan-date';

/** 將 class-validator 的巢狀錯誤攤平成「欄位路徑 -> 訊息」 */
export function flattenFieldErrors(
  errors: FieldError[],
  parent = '',
): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const e of errors) {
    // 整個 body 不是物件（例如陣列）時沒有 property
    const name = e.property ?? 'body';
    const path = parent ? `${parent}.${name}` : name;
    if (e.constraints) fields[path] = Object.values(e.constraints);
    if (e.children?.length) {
      Object.assign(fields, flattenFieldErrors(e.children, path));
    }
  }
  return fields;
}

/** 拒絕未知欄位；不做隱含型別轉換，字串數字不會被當成數值接受 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    exceptionFactory: (errors) =>
      new ValidationError(flattenFieldErrors(errors)),
  });
}

/** 路徑參數 :id */
export const UuidParam = new ParseUUIDPipe({
  exceptionFactory: () => new ValidationError({ id: ['id 必須是 UUID'] }),
});

/** 欄位可以不提供，但提供時不可為 null（與 IsOptional 不同） */
export const IfProvided = () =>
  ValidateIf((_, value: unknown) => value !== undefined);

/** 去除字串前後空白；非字串原樣交給後續驗證 */
export const Trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** 非空字串，長度以 Unicode 碼點計算，與資料庫 VARCHAR(n) 一致 */
export const IsText = (max: number) =>
  ValidateBy({
    name: 'isText',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        value.length > 0 &&
        [...value].length <= max,
      defaultMessage: (args) =>
        `${args?.property} 必須是 1～${max} 個字的非空白文字`,
    },
  });

/** 真實存在且在接受範圍內的 YYYY-MM-DD */
export const IsBusinessDate = () =>
  ValidateBy({
    name: 'isBusinessDate',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && isValidIsoDate(value),
      defaultMessage: (args) =>
        `${args?.property} 必須是有效的 YYYY-MM-DD 日期`,
    },
  });
