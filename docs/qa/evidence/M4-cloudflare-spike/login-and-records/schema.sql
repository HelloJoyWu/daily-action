CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, verifier TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE work (id TEXT PRIMARY KEY, title TEXT NOT NULL, deleted_at TEXT);
-- 時數用 0.1 小時的整數存，避免浮點誤差
CREATE TABLE daily_record (
  id TEXT PRIMARY KEY, work_id TEXT REFERENCES work(id), date TEXT NOT NULL,
  tenths INTEGER NOT NULL CHECK (tenths BETWEEN 1 AND 240), content TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX ix_record_date ON daily_record(date);
-- 上限寫在資料庫裡：不論哪支程式寫入都會檢查，超過就整批退回
CREATE TRIGGER record_insert_limit AFTER INSERT ON daily_record
WHEN (SELECT SUM(r.tenths) FROM daily_record r LEFT JOIN work w ON w.id = r.work_id WHERE r.date = NEW.date AND w.deleted_at IS NULL) > 240
BEGIN SELECT RAISE(ABORT, 'DAILY_HOURS_EXCEEDED'); END;
CREATE TRIGGER record_update_limit AFTER UPDATE OF date, tenths, work_id ON daily_record
WHEN (SELECT SUM(r.tenths) FROM daily_record r LEFT JOIN work w ON w.id = r.work_id WHERE r.date = NEW.date AND w.deleted_at IS NULL) > 240
BEGIN SELECT RAISE(ABORT, 'DAILY_HOURS_EXCEEDED'); END;
CREATE TRIGGER record_work_insert BEFORE INSERT ON daily_record
WHEN NEW.work_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work WHERE id = NEW.work_id AND deleted_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'WORK_NOT_FOUND'); END;
CREATE TRIGGER record_work_update BEFORE UPDATE OF work_id ON daily_record
WHEN NEW.work_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work WHERE id = NEW.work_id AND deleted_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'WORK_NOT_FOUND'); END;
