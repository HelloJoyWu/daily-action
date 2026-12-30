-- 使用者自己設定的顯示資料。與 account 分開：換密碼與停用不影響它，備份與還原包含它。
CREATE TABLE profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- NULL 代表沒有設定，畫面顯示使用者代碼
  display_name TEXT,
  -- 內建頭像的代號；NULL 代表用名稱的第一個字
  avatar TEXT,
  updated_at TEXT NOT NULL
) STRICT;
