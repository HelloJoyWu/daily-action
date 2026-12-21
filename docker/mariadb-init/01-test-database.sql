-- 整合測試專用資料庫（npm run test:int 會清空它）
CREATE DATABASE IF NOT EXISTS worklog_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON worklog_test.* TO 'worklog'@'%';
FLUSH PRIVILEGES;
