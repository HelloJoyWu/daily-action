import { EMPTY_FORM, WorkFormValue, toWorkInput, validateWorkForm } from './work-form';

const valid: WorkFormValue = {
  title: ' 修改 BOM ',
  workTypeId: 't1',
  outputModes: ['ADD'],
  days: '5',
  startDate: '',
};

describe('validateWorkForm', () => {
  it('空白表單逐欄說明；開始日可以不填', () => {
    expect(Object.keys(validateWorkForm(EMPTY_FORM)).sort()).toEqual([
      'days',
      'outputModes',
      'title',
      'workTypeId',
    ]);
    expect(validateWorkForm(valid)).toEqual({});
  });

  it.each(['1', '65535', ' 5 '])('天數 "%s" 可以', (days) => {
    expect(validateWorkForm({ ...valid, days })).toEqual({});
  });

  it.each(['0', '65536', '-1', '1.5', '1e3', '五'])('天數 "%s" 不行', (days) => {
    expect(validateWorkForm({ ...valid, days }).days).toBeTruthy();
  });

  it('名稱以字計算，200 個 emoji 可以、201 個不行', () => {
    expect(validateWorkForm({ ...valid, title: '😀'.repeat(200) })).toEqual({});
    expect(validateWorkForm({ ...valid, title: '😀'.repeat(201) }).title).toContain('201');
  });

  it.each(['12026-01-01', '0999-01-01'])('開始日 %s 不行', (startDate) => {
    expect(validateWorkForm({ ...valid, startDate }).startDate).toBeTruthy();
  });

  it('轉成 API 格式：去空白、天數轉數字、未填日期為 null', () => {
    expect(toWorkInput(valid)).toEqual({
      title: '修改 BOM',
      workTypeId: 't1',
      outputModes: ['ADD'],
      estimatedDurationDays: 5,
      startDate: null,
    });
  });
});
