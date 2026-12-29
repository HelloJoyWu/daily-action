CREATE TABLE work (id TEXT PRIMARY KEY, title TEXT NOT NULL, type_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'IN_PROGRESS', created_at TEXT NOT NULL, deleted_at TEXT, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE cal (id TEXT PRIMARY KEY, year INTEGER NOT NULL, is_active INTEGER NOT NULL);
CREATE UNIQUE INDEX uq_cal ON cal(year) WHERE is_active = 1;
CREATE TABLE cal_day (cal_id TEXT NOT NULL REFERENCES cal(id), date TEXT NOT NULL, is_holiday INTEGER NOT NULL, PRIMARY KEY (cal_id, date)) WITHOUT ROWID;
CREATE TABLE planned (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES work(id), date TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ACTIVE', cal_id TEXT);
CREATE UNIQUE INDEX uq_planned ON planned(work_id, date) WHERE state = 'ACTIVE';
CREATE INDEX ix_planned ON planned(date, state);
CREATE TABLE daily_record (id TEXT PRIMARY KEY, work_id TEXT REFERENCES work(id), date TEXT NOT NULL, tenths INTEGER NOT NULL, content TEXT NOT NULL);
CREATE INDEX ix_r ON daily_record(date);
-- 交易中途的檢查：條件不成立就整批退回
CREATE TABLE guard (code TEXT NOT NULL, ok INTEGER NOT NULL, CONSTRAINT guard_failed CHECK (ok = 1));
