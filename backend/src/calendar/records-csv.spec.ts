import { toCsv } from './records-csv';

describe('toCsv', () => {
  it('以 BOM 開頭、CRLF 換行，數字不加引號', () => {
    expect(
      toCsv([
        ['日期', '時數'],
        ['2026-12-23', 1.5],
      ]),
    ).toBe('\uFEFF日期,時數\r\n2026-12-23,1.5\r\n');
  });

  it('逗號、引號、換行都保留在同一格', () => {
    expect(toCsv([['a,b', '他說"好"', '一\n二']])).toBe(
      '\uFEFF"a,b","他說""好""","一\n二"\r\n',
    );
  });

  it.each(['=1+1', '+1', '- 改料號', '@SUM(A1)', '\t=1'])(
    '%j 不會被當成公式',
    (text) => {
      expect(toCsv([[text]])).toBe(`\uFEFF'${text}\r\n`);
    },
  );

  it('公式開頭又有逗號時，兩種處理都套用', () => {
    expect(toCsv([['=A1,"x"']])).toBe('\uFEFF"\'=A1,""x"""\r\n');
  });
});
