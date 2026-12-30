/**
 * 還原備份與搬移舊資料用的 SQL。每份都必須由 wrangler 以一個檔案執行：全部成功或全部退回。
 */

export type Row = Record<string, string | number | null>;

/** 個人資料，依刪除時的順序：先刪引用別人的。登入資料不在其中，還原不影響密碼 */
export const TABLES = [
  'daily_record',
  'planned_date',
  'work_output_mode',
  'work',
  'work_type',
  'holiday_calendar_day',
  'holiday_calendar_version',
  'profile',
] as const;
export type Table = (typeof TABLES)[number];
export type Counts = Record<Table, number>;

export const COUNTS_SQL = `SELECT ${TABLES.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`;
export const TRIGGERS_SQL =
  "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name";

/** D1 單一敘述的上限是 100,000 位元組 */
const MAX_STATEMENT = 100_000;

export function literal(value: string | number | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (value.includes('\0')) throw new Error('資料含有無法搬移的空字元');
  return `'${value.replaceAll("'", "''")}'`;
}

function insert(table: Table, row: Row): string {
  const sql = `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(literal).join(', ')});`;
  if (new TextEncoder().encode(sql).length > MAX_STATEMENT) {
    throw new Error(`${table} 有一筆資料太長，無法搬移：${row.id ?? ''}`);
  }
  return sql;
}

/** 條件不成立就違反約束，整份退回 */
const must = (condition: string) =>
  `INSERT INTO batch_guard SELECT ${condition};`;

const countsAre = (counts: Counts) =>
  // 較舊的備份沒有後來新增的資料表
  TABLES.map((t) => `(SELECT COUNT(*) FROM ${t}) = ${counts[t] ?? 0}`).join(
    ' AND ',
  );

/**
 * 觸發器會擋下「已刪除工作的紀錄」這種歷史資料，因此先移除、寫入後放回，
 * 最後自行檢查單日上限。整份一起成功或退回，不會停在沒有觸發器的狀態。
 */
function withoutTriggers(
  triggers: { name: string; sql: string }[],
  statements: string[],
): string {
  if (triggers.length < 4) throw new Error('資料庫的規則不完整，已停止');
  return [
    'PRAGMA defer_foreign_keys = true;',
    ...triggers.map((t) => `DROP TRIGGER ${t.name};`),
    ...statements,
    must(
      `NOT EXISTS (SELECT 1 FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
         WHERE w.deleted_at IS NULL GROUP BY r.date HAVING SUM(r.tenths) > 240)`,
    ),
    'DELETE FROM batch_guard;',
    ...triggers.map((t) => `${t.sql};`),
  ].join('\n');
}

export interface BackupInfo {
  code: string;
  createdAt: string;
  /** 備份時資料庫結構的版本 */
  migration: string;
  counts: Counts;
}
const TRAILER = '-- worklog-backup ';

/** 說明寫在最後一行：有這一行才代表檔案完整 */
export const backupText = (
  rows: Record<Table, Row[]>,
  info: BackupInfo,
): string =>
  [
    ...TABLES.toReversed().flatMap((t) => rows[t].map((r) => insert(t, r))),
    TRAILER + JSON.stringify(info),
    '',
  ].join('\n');

export function readTrailer(text: string): BackupInfo {
  const last = text.trimEnd().split('\n').at(-1) ?? '';
  if (!last.startsWith(TRAILER)) throw new Error('備份檔不完整或不是備份檔');
  return JSON.parse(last.slice(TRAILER.length)) as BackupInfo;
}

/** 以備份取代目前全部的個人資料 */
export const restoreSql = (
  backup: string,
  info: BackupInfo,
  triggers: { name: string; sql: string }[],
): string =>
  withoutTriggers(triggers, [
    ...TABLES.map((t) => `DELETE FROM ${t};`),
    backup,
    must(countsAre(info.counts)),
  ]);

/** 舊系統（MariaDB）的資料；日期、時間都是文字，時間為 UTC */
export interface Legacy {
  work_type: Row[];
  work: Row[];
  work_output_mode: Row[];
  holiday_calendar_version: Row[];
  holiday_calendar_day: Row[];
  planned_date: Row[];
  daily_record: Row[];
  /** 由舊資料庫自己加總，用來核對搬移結果 */
  dayTotals: { date: string; tenths: number }[];
}

/** '2026-12-23 01:02:03.456' → '2026-12-23T01:02:03.456Z' */
const utc = (value: Row[string]) =>
  value === null ? null : `${String(value).replace(' ', 'T')}Z`;

/**
 * 搬移到空的資料庫。existing 為新資料庫已有的假日版本：內容相同就沿用，
 * 只有舊系統才有的版本也一併搬移，讓已儲存的排程仍指向當時的版本。
 */
export function importLegacySql(
  old: Legacy,
  existing: { id: string; year: number; checksum: string; isActive: number }[],
  triggers: { name: string; sql: string }[],
): { sql: string; counts: Counts } {
  const same = new Map(existing.map((v) => [`${v.year}/${v.checksum}`, v.id]));
  const activeYears = new Set(
    existing.filter((v) => v.isActive).map((v) => v.year),
  );
  const versionId = new Map<unknown, string>();
  const versions: Row[] = [];
  for (const v of old.holiday_calendar_version) {
    const found = same.get(`${v.year}/${v.checksum_sha256}`);
    versionId.set(v.id, found ?? String(v.id));
    if (found) continue;
    versions.push({
      ...v,
      fetched_at: utc(v.fetched_at!),
      imported_at: utc(v.imported_at!),
      // 新系統已經有這一年的資料時，以新系統為準
      is_active: activeYears.has(Number(v.year)) ? 0 : v.is_active!,
    });
  }
  const added = new Set(versions.map((v) => v.id));
  const rows: Record<Table, Row[]> = {
    holiday_calendar_version: versions,
    holiday_calendar_day: old.holiday_calendar_day.filter((d) =>
      added.has(d.version_id!),
    ),
    // 舊系統沒有個人設定
    profile: [],
    work_type: old.work_type.map((t) => ({
      ...t,
      name_key: String(t.name).toLowerCase(),
      color: String(t.color).toUpperCase(),
      created_at: utc(t.created_at!),
      updated_at: utc(t.updated_at!),
    })),
    work: old.work.map((w) => ({
      ...w,
      completed_at: utc(w.completed_at!),
      created_at: utc(w.created_at!),
      updated_at: utc(w.updated_at!),
      deleted_at: utc(w.deleted_at!),
    })),
    work_output_mode: old.work_output_mode,
    planned_date: old.planned_date.map((p) => ({
      ...p,
      calendar_version_id: p.calendar_version_id
        ? versionId.get(p.calendar_version_id)!
        : null,
      cancelled_at: utc(p.cancelled_at!),
      created_at: utc(p.created_at!),
      updated_at: utc(p.updated_at!),
    })),
    daily_record: old.daily_record.map(({ duration_hour, ...r }) => ({
      ...r,
      tenths: Math.round(Number(duration_hour) * 10),
      created_at: utc(r.created_at!),
      updated_at: utc(r.updated_at!),
    })),
  };
  const counts = Object.fromEntries(
    TABLES.map((t) => [t, rows[t].length]),
  ) as Counts;
  const personal = [
    'daily_record',
    'planned_date',
    'work_output_mode',
    'work',
    'work_type',
  ] as const;
  const totals = literal(
    JSON.stringify(old.dayTotals.map((d) => [d.date, d.tenths])),
  );
  const sql = withoutTriggers(triggers, [
    // 目標已有資料就停止，包含確認之後才新增的
    must(personal.map((t) => `NOT EXISTS (SELECT 1 FROM ${t})`).join(' AND ')),
    ...TABLES.toReversed().flatMap((t) => rows[t].map((r) => insert(t, r))),
    must(
      personal
        .map((t) => `(SELECT COUNT(*) FROM ${t}) = ${old[t].length}`)
        .join(' AND '),
    ),
    // 每天的時數總和與舊系統完全相同
    must(`(SELECT COUNT(DISTINCT date) FROM daily_record) = ${old.dayTotals.length}
      AND NOT EXISTS (SELECT date, SUM(tenths) FROM daily_record GROUP BY date
        EXCEPT SELECT value ->> 0, value ->> 1 FROM json_each(${totals}))`),
  ]);
  return { sql, counts };
}
