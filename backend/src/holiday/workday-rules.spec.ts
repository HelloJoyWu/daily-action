import {
  isAutoScheduleCandidate,
  listAutoScheduleCandidates,
  nonWorkdayReason,
} from './workday-rules';

/**
 * 以下日期只是用來測試規則的「假設情境」，不代表真實官方假日。
 * 2026-10-24 是週六、2026-10-25 是週日、2026-10-26 是週一。
 */
describe('自動排程候選日規則（DEC-04a）', () => {
  it('一般平日為候選日', () => {
    expect(isAutoScheduleCandidate('2026-10-26', false)).toBe(true);
  });

  it('週日一律排除', () => {
    expect(isAutoScheduleCandidate('2026-10-25', true)).toBe(false);
  });

  it('PO-10 官方補班週六（官方標示上班）仍排除', () => {
    expect(isAutoScheduleCandidate('2026-10-24', false)).toBe(false);
    expect(nonWorkdayReason('2026-10-24', false)).toBe('WEEKEND');
  });

  it('PO-11 平日官方國定假日／補假排除', () => {
    expect(isAutoScheduleCandidate('2026-10-26', true)).toBe(false);
    expect(nonWorkdayReason('2026-10-26', true)).toBe('OFFICIAL_HOLIDAY');
  });

  it('一般平日沒有非工作日原因', () => {
    expect(nonWorkdayReason('2026-10-26', false)).toBeNull();
  });

  it('列出區間候選日，跳過週末與平日假日', () => {
    const calendar = new Map<string, boolean>([
      ['2026-10-22', false], // 四
      ['2026-10-23', true], // 五（假設為假日）
      ['2026-10-24', false], // 六（假設為補班）
      ['2026-10-25', true], // 日
      ['2026-10-26', false], // 一
    ]);
    expect(
      listAutoScheduleCandidates('2026-10-22', '2026-10-26', calendar),
    ).toEqual(['2026-10-22', '2026-10-26']);
  });

  it('日曆沒有涵蓋區間時直接失敗，不回傳部分結果', () => {
    const calendar = new Map<string, boolean>([['2026-12-31', false]]);
    expect(() =>
      listAutoScheduleCandidates('2026-12-31', '2027-01-01', calendar),
    ).toThrow(/does not cover 2027-01-01/);
  });
});
