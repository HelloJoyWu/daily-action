# 部署到雲端主機：給朋友一個網址

朋友打開網址，輸入使用者代碼與密碼就能用，不用安裝任何東西。你的電腦可以關機，也不需要買網域。每個人有獨立的系統與資料庫，互相看不到資料。

```text
朋友的瀏覽器 → 公開網址（Tailscale Funnel）→ 登入關卡 → 這個人的系統 → 這個人的資料庫
```

主機不對外開放任何網站連接埠。公開網址只接到登入關卡（`gate/`），沒登入就碰不到系統與資料。

想先用自己的電腦當主機，或主機開不到時要怎麼辦，見 [自己的電腦與備案](自己的電腦與備案.md)。

以下以使用者代碼 `joy` 為例。代碼可以取好記的，由密碼保護。

## 1. 開主機

需要 Ubuntu 24.04、2 GB 記憶體。1 GB 主機在上面建置時記憶體會很吃緊。

- **AWS Lightsail**（付費）：地區選 Tokyo，映像選 OS Only 的 Ubuntu 24.04，方案選 2 GB。建立後到 Networking 刪掉 HTTP（80）規則，只留 SSH。
- **Oracle Always Free**（免費，常常沒有空位）：Shape 選 VM.Standard.A1.Flex，1 OCPU、6 GB。出現 `Out of host capacity` 代表目前沒有空位。

下載的 SSH 金鑰請收好，不要放進專案。

## 2. 安裝

用 SSH 連進主機，依 [Docker 官方說明](https://docs.docker.com/engine/install/ubuntu/) 安裝 Docker，再把專案放上去。官方假日 CSV 不在 Git 裡，要另外複製到 `data/holidays/`。

```bash
cd daily-action/deploy
./worklog init
```

這時外面還連不進來。系統用的密碼會自動產生，存在 `deploy/.env` 與 `deploy/users/`，不進 Git。

`./worklog` 每次都要用同一個主機使用者執行，不要有時加 `sudo`、有時不加，否則登入關卡會讀不到帳號檔。指令發現身分不同時會直接停下。

## 3. 接上公開網址

1. 註冊 Tailscale，方案選免費的 Personal（限非商業用途）。
2. 後台 DNS 頁面：開啟 MagicDNS 與 HTTPS Certificates。
3. 後台 Access controls：確認政策檔的 `nodeAttrs` 有下面這一項，沒有就加上，否則網址不會公開。

```json
"nodeAttrs": [{ "target": ["autogroup:member"], "attr": ["funnel"] }]
```

4. 後台 Settings → Keys：產生 auth key，不要勾 Ephemeral，不要加 Tag。
5. 填進主機的 `deploy/.env` 的 `TS_AUTHKEY=`，再執行：

```bash
./worklog init
./worklog list      # 顯示網址；登入關卡與公開網址都應為 running/healthy
```

6. 後台 Machines 會出現 `worklog`。在它的選單選 **Disable key expiry**，否則一段時間後會斷線。

## 4. 新增朋友

```bash
./worklog add joy
```

會顯示網址、代碼、密碼，傳給朋友就好。密碼只顯示這一次，主機只存雜湊。你自己也用同樣的方式建一個。

第一次開網址要等憑證與網址生效，官方說明最多約 10 分鐘。

## 5. 給朋友之前先檢查

用沒有安裝 Tailscale 的手機，關掉 Wi-Fi 測試：

- [ ] 打開網址，出現登入頁。
- [ ] 密碼輸入錯誤，進不去。
- [ ] 用正確的密碼可以登入、填一筆紀錄、登出。
- [ ] 用另一個人的代碼登入，看不到剛才那筆紀錄。

## 登入的規則

- 登入後 30 天沒使用才需要重新登入。
- 同一個代碼連續輸錯 5 次會暫時鎖住，從 1 分鐘開始，再錯會加長，最多 15 分鐘。已經登入的裝置不受影響。
- **忘記密碼或密碼外流**：`./worklog password joy`。舊密碼與所有裝置的登入立刻失效。
- **不給某個人用了**：`./worklog disable joy`。立刻無法使用，資料保留；要恢復時執行 `./worklog password joy`。
- 密碼 10～64 個字，中文與符號都可以。不符合時不會變更，舊密碼照常可用。
- 同一個瀏覽器換人登入後，前一個人留下的分頁不能再讀取、儲存或匯出，會提示重新載入。
- 朋友目前不能自己改密碼，要由你更換。

## 把自己電腦上的資料搬過去

在自己的電腦備份 `worklog`（指令見專案 [README](../README.md) 的「更新到新版本」），把檔案複製到主機後執行：

```bash
./worklog restore joy ~/worklog-backup.sql
```

舊版的資料會自動升級。搬完後只用其中一邊，兩邊不會同步。

## 備份

請當成主機隨時會消失。用 Oracle 免費主機時尤其重要：連續 7 天 CPU、網路、記憶體用量都低於 20% 就可能被收回，這個系統很輕，很可能符合條件。

- 主機每 24 小時自動備份，放在 `deploy/backups/`，每人保留最近 30 份。
- **至少每週在自己的電腦執行一次**，把備份抓回來：

```bash
scp -r ubuntu@主機IP:daily-action/deploy/backups ./worklog-backups
```

- `./worklog list` 會顯示最近一次備份，超過 26 小時沒有備份會提醒。

還原：`./worklog restore joy backups/worklog_joy/<檔名>`。會要求輸入代碼確認，並先備份目前的資料。

主機不見時：開一台新的，重做第 2～4 步，再用抓回來的備份還原。備份不含密碼，要把新密碼（網址可能也不同）再傳給朋友。

## 更新版本

在主機更新專案檔案後執行 `./worklog update`。會先備份，任何一份備份失敗就停止，不更新。主機本身的安全性更新要另外做：`sudo apt update && sudo apt upgrade`。

### 從沒有登入的舊版更新

舊版是每個人各有一個 Tailscale 入口，朋友要安裝 Tailscale。更新時：

1. 先做第 3 步的 2～4，在 `deploy/.env` 的 `TS_AUTHKEY=` 填一把新的金鑰。
2. 執行 `./worklog update`。缺少的設定會自動補上，資料與資料庫密碼不變，舊入口會移除。
3. 舊使用者還沒有密碼，不能登入。對每個人執行 `./worklog password <代碼>`，把顯示的三項傳給他。
4. 到 Tailscale 後台刪除舊的 `worklog-<代碼>` 機器。

中途失敗時會停下，依訊息修正後再執行一次就好，不會重設已經設定的密碼。要退回舊版時，換回舊的專案檔案，移除 `worklog-gate-1` 與 `worklog-tailscale-1` 兩個容器，再執行 `./worklog update`。

## 你要知道的事

- 你是主機管理者，技術上看得到每個朋友的資料，請先告訴他們。
- 網址是公開的，任何人都打得開登入頁，所以密碼不要和別的網站共用，也不要貼在群組裡。
- Tailscale Funnel 目前是測試版，而且有不能調整的流量上限。
- 日期一律以台灣時間計算，朋友在其他時區時，「今天」仍是台灣的今天。
