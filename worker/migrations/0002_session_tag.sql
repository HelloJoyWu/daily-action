-- 登入檢查併入每次讀寫，減少與資料庫來回的次數。
-- 每次設定密碼都換一個新的隨機值；登入憑證帶著它，不符就代表已換密碼。空字串代表沒有有效的登入。
ALTER TABLE account ADD COLUMN session_tag TEXT NOT NULL DEFAULT '';

-- 寫入前確認登入仍有效：不成立（0）就違反約束，整批退回。每批結束前清空。
CREATE TABLE session_guard (
  ok INTEGER NOT NULL,
  CONSTRAINT session_guard_failed CHECK (ok = 1)
) STRICT;
