const BOM = '\uFEFF';

/**
 * 試算表會把這些字元開頭的內容當成公式（例如「- 改料號」會變成錯誤值），
 * 前面加單引號讓它保持為文字。
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** RFC 4180 格式；開頭的 BOM 讓 Excel 以 UTF-8 開啟中文 */
export function toCsv(rows: (string | number)[][]): string {
  return BOM + rows.map((r) => r.map(cell).join(',') + '\r\n').join('');
}
