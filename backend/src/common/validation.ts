import { ValidationError as FieldError, ValidationPipe } from '@nestjs/common';
import { ValidationError } from './app-error';

/** 將 class-validator 的巢狀錯誤攤平成「欄位路徑 -> 訊息」 */
export function flattenFieldErrors(
  errors: FieldError[],
  parent = '',
): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const e of errors) {
    const path = parent ? `${parent}.${e.property}` : e.property;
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
    transform: true,
    exceptionFactory: (errors) =>
      new ValidationError(flattenFieldErrors(errors)),
  });
}
