# 日有作為（Work Log）V1.1

以月曆為核心的工作計畫與每日工作紀錄系統。

| 層級 | 技術 | 版本 |
|---|---|---|
| 前端 | Angular | 21 |
| 後端 | NestJS + TypeORM | 11 / 0.3 |
| 資料庫 | MariaDB | 10.11 LTS |
| API | REST，前綴 `/api/v1.1` | |

```
日有作為/
├─ backend/              NestJS API、資料模型、migration、假日資料匯入
├─ frontend/             Angular 前端
├─ deploy/               部署到雲端主機（多人各用各的）
├─ docker/               MariaDB 初始化腳本
├─ data/holidays/        放官方假日 CSV（不進 Git）
├─ docs/                 規格、資料模型草案、各階段交付報告
└─ docker-compose.yml    開發用 MariaDB
```

目前進度：**M3（整合月曆）已完成並通過主要功能的本機驗收**（範圍見 [docs/qa/M3-本機驗收-2026-12-23.md](docs/qa/M3-本機驗收-2026-12-23.md)），驗收狀態見 [docs/qa/M3-驗收案例.md](docs/qa/M3-驗收案例.md)，契約見 [docs/spec/M3-月曆契約草案.md](docs/spec/M3-月曆契約草案.md)。**M2（每日工作紀錄）已完成並通過本機驗收**（範圍見 [docs/qa/M2-本機驗收-2026-12-23.md](docs/qa/M2-本機驗收-2026-12-23.md)），契約見 [docs/spec/M2-API與交易契約草案.md](docs/spec/M2-API與交易契約草案.md)，驗收狀態見 [docs/qa/M2-驗收案例.md](docs/qa/M2-驗收案例.md)。**M1 已完成並通過本機驗收**（範圍見 [docs/qa/M1-本機驗收-2026-12-22.md](docs/qa/M1-本機驗收-2026-12-22.md)）。契約見 [docs/spec/M1-API與交易契約草案.md](docs/spec/M1-API與交易契約草案.md)，驗收狀態見 [docs/qa/M1-契約審查與驗收案例.md](docs/qa/M1-契約審查與驗收案例.md)。M0 詳見 [docs/M0-交付報告.md](docs/M0-交付報告.md)。

---

## 一、事前安裝（Windows / macOS 相同）

1. **Node.js 24 LTS**（最低 22.12）：<https://nodejs.org/>
2. **Git**：<https://git-scm.com/>
3. **資料庫，二選一：**
   - **建議：Docker Desktop**：<https://www.docker.com/products/docker-desktop/>
     Windows 需啟用 WSL 2，安裝程式會引導。好處是 macOS 和 Windows 的資料庫設定完全一致，用一行指令就能啟動或重建。
   - **不想裝 Docker：MariaDB 10.11 安裝檔**：<https://mariadb.org/download/>
     安裝後用 root 登入，執行下方「手動建立資料庫」的 SQL。

## 二、第一次啟動

以下指令在專案根目錄執行（Windows 可用 PowerShell）。

### 1. 啟動資料庫

```bash
docker compose up -d
docker compose ps        # STATUS 顯示 healthy 即可
```

<details>
<summary>沒有 Docker：手動建立資料庫</summary>

```sql
CREATE DATABASE worklog      CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE worklog_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'worklog'@'localhost' IDENTIFIED BY 'worklog';
GRANT ALL PRIVILEGES ON worklog.*      TO 'worklog'@'localhost';
GRANT ALL PRIVILEGES ON worklog_test.* TO 'worklog'@'localhost';
FLUSH PRIVILEGES;
```
</details>

### 2. 後端

```bash
cd backend
npm ci
cp .env.example .env        # Windows PowerShell：Copy-Item .env.example .env
npm run migration:run
npm run start:dev           # http://127.0.0.1:3000/api/v1.1/health
```

### 3. 前端（另開一個終端機）

```bash
cd frontend
npm ci
npm start                   # http://localhost:4200
```

開啟「系統狀態」頁，顯示「資料庫：已連線」「待執行 migration：無」就表示前端、後端、資料庫都接好了。

### 4. 匯入官方假日資料

沒有匯入的年度不能自動排程（DEC-04b），只能手動指定日期。步驟見 [data/holidays/README.md](data/holidays/README.md)。

### 更新到新版本

更新程式後，資料庫也要跟著升級。先停止後端，在 `backend` 執行：

```bash
npm ci
npm run migration:show      # [ ] 是還沒執行的項目
```

有待執行的項目時，先備份再升級。使用 Docker 時，在專案根目錄執行（備份檔會放在專案的上一層資料夾）：

```bash
docker compose exec -T mariadb mariadb-dump -uworklog -pworklog --single-transaction worklog > ../worklog-backup.sql
```

不使用 Docker 時：

```bash
mariadb-dump -h 127.0.0.1 -uworklog -pworklog --single-transaction worklog > ../worklog-backup.sql
```

確認備份檔不是空的，再回到 `backend` 執行 `npm run migration:run`。

### 給不同網路的朋友使用

部署到雲端主機的步驟見 [deploy/README.md](deploy/README.md)。使用免費主機與 Tailscale，每個人有獨立的資料，只有受邀的人連得到。

## 三、常用指令

| 位置 | 指令 | 用途 |
|---|---|---|
| backend | `npm run start:dev` | 開發模式啟動 API |
| backend | `npm test` | 單元測試（不需資料庫） |
| backend | `npm run test:int` | 整合測試（**會清空 `worklog_test`**） |
| backend | `npm run migration:run` / `migration:revert` / `migration:show` | 資料庫 migration |
| backend | `npm run holiday:import -- --file <csv>` | 匯入官方假日 CSV |
| frontend | `npm start` | 開發伺服器，`/api` 自動轉到後端 |
| frontend | `npm test` | 前端單元測試 |
| frontend | `npm run build` | 正式版建置 |

## 四、注意事項

- **V1.1 沒有登入機制**，後端預設只綁定 `127.0.0.1`。請勿改成 `0.0.0.0` 或直接部署到公開網路（REQ-008 多使用者尚未實作）；要給別人用請依 [deploy/README.md](deploy/README.md)，不要省略驗證身分的步驟。
- 資料庫結構只能透過 migration 變更（`synchronize` 已關閉）。
- 業務日期一律為 `YYYY-MM-DD`，「今天」以 **Asia/Taipei** 計算，與電腦所在時區無關。
- Git 一律以 LF 換行存放（見 `.gitattributes`），macOS 與 Windows 共用不會產生整份檔案的 diff。
- 專案放在 OneDrive 資料夾時，請保持同步關閉，或把 `node_modules` 排除在同步之外。
