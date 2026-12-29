-- M4 初始結構。內容等同 MariaDB 版四個 migration 的最後結果，差異見 docs/spec/M4-Cloudflare版契約草案.md。
-- 每個人一個資料庫。日期為 YYYY-MM-DD；時間為 UTC、毫秒的 ISO 文字，由程式寫入。

-- 這個資料庫的主人，最多一列；沒有這一列就不能登入
CREATE TABLE account (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  salt            TEXT    NOT NULL CHECK (length(salt) = 32),
  iterations      INTEGER NOT NULL CHECK (iterations > 0),
  verifier        TEXT    NOT NULL CHECK (length(verifier) = 64),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE work_type (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  -- 只供判斷重複與排序。由程式計算小寫，SQLite 的 lower() 只處理英文字母
  name_key   TEXT NOT NULL UNIQUE,
  color      TEXT NOT NULL CHECK (color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE work (
  id                      TEXT PRIMARY KEY,
  work_type_id            TEXT NOT NULL REFERENCES work_type (id) ON DELETE RESTRICT,
  title                   TEXT NOT NULL CHECK (length(trim(title)) > 0),
  start_date              TEXT,
  estimated_duration_days INTEGER NOT NULL CHECK (estimated_duration_days >= 1),
  status                  TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  completed_at            TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  deleted_at              TEXT,
  version                 INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX ix_work_type ON work (work_type_id);
CREATE INDEX ix_work_list ON work (created_at DESC, id) WHERE deleted_at IS NULL;

CREATE TABLE work_output_mode (
  work_id TEXT NOT NULL REFERENCES work (id) ON DELETE CASCADE,
  mode    TEXT NOT NULL CHECK (mode IN ('ADD', 'UPDATE')),
  PRIMARY KEY (work_id, mode)
) STRICT, WITHOUT ROWID;

CREATE TABLE holiday_calendar_version (
  id               TEXT PRIMARY KEY,
  year             INTEGER NOT NULL,
  source_name      TEXT    NOT NULL,
  source_url       TEXT,
  source_file_name TEXT    NOT NULL,
  fetched_at       TEXT    NOT NULL,
  checksum_sha256  TEXT    NOT NULL,
  day_count        INTEGER NOT NULL,
  coverage_start   TEXT    NOT NULL,
  coverage_end     TEXT    NOT NULL,
  is_complete      INTEGER NOT NULL CHECK (is_complete IN (0, 1)),
  is_active        INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  imported_at      TEXT    NOT NULL,
  UNIQUE (year, checksum_sha256),
  CHECK (is_active = 0 OR is_complete = 1),
  CHECK (coverage_start <= coverage_end)
) STRICT;
-- 每年只有一份啟用
CREATE UNIQUE INDEX uq_holiday_version_active_year ON holiday_calendar_version (year) WHERE is_active = 1;

CREATE TABLE holiday_calendar_day (
  version_id TEXT    NOT NULL REFERENCES holiday_calendar_version (id) ON DELETE CASCADE,
  date       TEXT    NOT NULL,
  is_holiday INTEGER NOT NULL CHECK (is_holiday IN (0, 1)),
  note       TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (version_id, date)
) STRICT, WITHOUT ROWID;

CREATE TABLE planned_date (
  id                   TEXT PRIMARY KEY,
  work_id              TEXT    NOT NULL REFERENCES work (id) ON DELETE RESTRICT,
  date                 TEXT    NOT NULL,
  state                TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'CANCELLED')),
  source               TEXT    NOT NULL CHECK (source IN ('AUTO', 'MANUAL')),
  holiday_override     INTEGER NOT NULL DEFAULT 0 CHECK (holiday_override IN (0, 1)),
  unverified_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (unverified_confirmed IN (0, 1)),
  calendar_version_id  TEXT REFERENCES holiday_calendar_version (id) ON DELETE RESTRICT,
  cancel_reason        TEXT CHECK (cancel_reason IN ('WORK_COMPLETED', 'USER_REMOVED')),
  cancelled_at         TEXT,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  CHECK ((state = 'ACTIVE') = (cancel_reason IS NULL) AND (state = 'ACTIVE') = (cancelled_at IS NULL)),
  CHECK (source = 'MANUAL' OR (calendar_version_id IS NOT NULL AND holiday_override = 0 AND unverified_confirmed = 0))
) STRICT;
-- 同一工作同一天只有一筆有效排程；已取消的可以重複
CREATE UNIQUE INDEX uq_planned_date_active ON planned_date (work_id, date) WHERE state = 'ACTIVE';
CREATE INDEX ix_planned_date_date ON planned_date (date) WHERE state = 'ACTIVE';
CREATE INDEX ix_planned_date_work ON planned_date (work_id, date);

CREATE TABLE daily_record (
  id         TEXT PRIMARY KEY,
  -- NULL 代表未關聯工作；與「所屬工作已刪除」不同，後者仍保留 id
  work_id    TEXT REFERENCES work (id) ON DELETE RESTRICT,
  date       TEXT    NOT NULL,
  -- 以 0.1 小時為單位的整數，避免浮點誤差
  tenths     INTEGER NOT NULL CHECK (tenths BETWEEN 1 AND 240),
  content    TEXT    NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
) STRICT;
CREATE INDEX ix_daily_record_date ON daily_record (date);
CREATE INDEX ix_daily_record_work ON daily_record (work_id, date);

-- D1 不能先鎖定再檢查，因此規則寫在資料庫：不論從哪裡寫入，違反就整批退回。
-- 已刪除工作的紀錄不計入單日 24 小時。
CREATE TRIGGER daily_record_insert_work BEFORE INSERT ON daily_record
WHEN NEW.work_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work WHERE id = NEW.work_id AND deleted_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'WORK_NOT_FOUND');
END;

CREATE TRIGGER daily_record_update_work BEFORE UPDATE OF work_id ON daily_record
WHEN NEW.work_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work WHERE id = NEW.work_id AND deleted_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'WORK_NOT_FOUND');
END;

CREATE TRIGGER daily_record_insert_limit AFTER INSERT ON daily_record
WHEN (SELECT SUM(r.tenths) FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
      WHERE r.date = NEW.date AND w.deleted_at IS NULL) > 240
BEGIN
  SELECT RAISE(ABORT, 'DAILY_HOURS_EXCEEDED');
END;

CREATE TRIGGER daily_record_update_limit AFTER UPDATE OF work_id, date, tenths ON daily_record
WHEN (SELECT SUM(r.tenths) FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
      WHERE r.date = NEW.date AND w.deleted_at IS NULL) > 240
BEGIN
  SELECT RAISE(ABORT, 'DAILY_HOURS_EXCEEDED');
END;

-- 批次寫入中途的檢查：條件不成立（0）就違反約束，整批退回。每批結束前清空。
CREATE TABLE batch_guard (
  ok INTEGER NOT NULL,
  CONSTRAINT batch_guard_failed CHECK (ok = 1)
) STRICT;
