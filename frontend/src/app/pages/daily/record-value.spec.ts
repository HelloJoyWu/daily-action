import { RecordValue, toRecordInput, validateRecord } from './record-value';

const TODAY = '2026-12-23';
const valid: RecordValue = { workId: 'w1', date: TODAY, hours: '1.5', content: ' 內容\n第二行 ' };

describe('record-value', () => {
  it.each(['0.1', '.5', '8', '24', '24.0', ' 1.5 ', '１．５', '1。5'])(
    '時數 "%s" 可以',
    (hours) => {
      expect(validateRecord({ ...valid, hours }, TODAY)).toEqual({});
    },
  );

  it.each(['', '0', '0.0', '0.25', '24.1', '-1', '1h', '1e1', '100', '.'])(
    '時數 "%s" 不行',
    (hours) => {
      expect(validateRecord({ ...valid, hours }, TODAY).hours).toBeTruthy();
    },
  );

  it('日期不能是未來或無效', () => {
    expect(validateRecord({ ...valid, date: '2026-12-24' }, TODAY).date).toContain('未來');
    expect(validateRecord({ ...valid, date: '2026-02-30' }, TODAY).date).toBeTruthy();
    expect(validateRecord({ ...valid, date: '2020-01-01' }, TODAY)).toEqual({});
  });

  it('工作選填、內容必填；內容以字計算上限', () => {
    expect(validateRecord({ ...valid, workId: '' }, TODAY)).toEqual({});
    expect(toRecordInput({ ...valid, workId: '' }).workId).toBeNull();
    expect(Object.keys(validateRecord({ ...valid, content: ' \n' }, TODAY))).toEqual(['content']);
    expect(validateRecord({ ...valid, content: '😀'.repeat(16000) }, TODAY)).toEqual({});
    expect(validateRecord({ ...valid, content: '😀'.repeat(16001) }, TODAY).content).toBeTruthy();
  });

  it('轉成 API 格式：全形轉半形、去前後空白、保留換行', () => {
    expect(toRecordInput({ ...valid, hours: '１．５' })).toEqual({
      workId: 'w1',
      date: TODAY,
      durationHours: 1.5,
      content: '內容\n第二行',
    });
  });
});
