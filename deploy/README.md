# 免費部署：Oracle 免費主機＋Tailscale

讓不同網路的朋友使用，自己的電腦可以關機，不需要買網域。每個人有獨立的系統與資料庫，互相看不到資料。

```text
朋友的裝置（Tailscale）→ 這個人專屬的入口 → 這個人的系統 → 這個人的資料庫
```

系統本身沒有登入功能，**能不能進來由 Tailscale 的分享決定**：在後台把 `worklog-joy` 分享給誰，誰才連得到，而且只連得到這一台。主機不對外開放任何網站連接埠。

以下以使用者 `joy` 為例。機器名稱會出現在公開的憑證紀錄裡，不要用真實全名。

## 1. 開 Oracle 免費主機

1. 註冊 Oracle Cloud。主要地區（Home Region）選定後，免費主機只能開在那裡，請選離你近的。
2. 建立主機（Compute instance），只選標示 **Always Free** 的項目：
   - Image：Ubuntu 24.04
   - Shape：VM.Standard.A1.Flex（Arm），1 OCPU、6 GB 記憶體就夠
   - 開機磁碟用預設大小
   - 下載 SSH 金鑰並收好
3. 出現 `Out of host capacity` 代表目前沒有空位，換一個 Availability Domain 或晚點再試。
4. 不需要另外開放連接埠，只留 SSH。

## 2. 安裝

用 SSH 連進主機，依 [Docker 官方說明](https://docs.docker.com/engine/install/ubuntu/) 安裝 Docker，再把專案放上去。官方假日 CSV 不在 Git 裡，要另外複製到 `data/holidays/`。

```bash
cd daily-action/deploy
./worklog init
./worklog add joy
```

這時外面還連不進來。密碼會自動產生，存在 `deploy/.env` 與 `deploy/users/`，不進 Git。

## 3. 接上 Tailscale

1. 註冊 Tailscale，方案選免費的 Personal（限非商業用途）。
2. 後台 DNS 頁面：開啟 MagicDNS 與 HTTPS Certificates。
3. 後台 Settings → Keys：產生 auth key，勾選 **Reusable**，不要勾 Ephemeral，不要加 Tag。
4. 填進主機的 `deploy/.env` 的 `TS_AUTHKEY=`，再執行：

```bash
./worklog init
./worklog list      # 系統與連線都應為 running/healthy
```

5. 後台 Machines 會出現 `worklog-joy`。在它的選單選 **Disable key expiry**，否則一段時間後會斷線。

金鑰會過期，但已經連上的人不受影響。之後要新增朋友時，再換一把新的填進去，不要清空這一行。

## 4. 分享給朋友

1. 在 Machines 的 `worklog-joy` 選 **Share**，產生單次使用的邀請連結傳給這個朋友。**不要用可重複使用的連結。**
2. 朋友在自己的裝置安裝 Tailscale、註冊自己的帳號、打開邀請連結接受。
3. 朋友打開 `https://worklog-joy.<你的 tailnet 名稱>.ts.net`。第一次開啟要等憑證產生，可能較慢。

你自己的裝置也裝上 Tailscale 並登入，就能用同樣的方式開自己的那一份。

## 5. 給朋友之前先檢查

- [ ] 關掉 Tailscale 後，網址打不開。
- [ ] 朋友的 Tailscale 只看得到自己那一台，看不到別人的。
- [ ] 後台沒有開啟 Funnel（那會公開到網際網路）。

不給某個人用了：在 `worklog-joy` 的 Share 設定移除他。

## 新增朋友

`./worklog add <名稱>`，再做第 3 步的 5 與第 4 步。

## 把自己電腦上的資料搬過去

在自己的電腦備份 `worklog`（指令見專案 [README](../README.md) 的「更新到新版本」），把檔案複製到主機後執行：

```bash
./worklog restore joy ~/worklog-backup.sql
```

舊版的資料會自動升級。搬完後只用其中一邊，兩邊不會同步。

## 備份：免費主機一定要做

**Oracle 會收回長期閒置的免費主機**：連續 7 天 CPU、網路、記憶體用量都低於 20% 就可能被收回。這個系統很輕，很可能符合條件，請當成主機隨時會消失。

- 主機每 24 小時自動備份，放在 `deploy/backups/`，每人保留最近 30 份。
- **至少每週在自己的電腦執行一次**，把備份抓回來：

```bash
scp -r ubuntu@主機IP:daily-action/deploy/backups ./worklog-backups
```

- `./worklog list` 會顯示最近一次備份，超過 26 小時沒有備份會提醒。

還原：`./worklog restore joy backups/worklog_joy/<檔名>`。會要求輸入名稱確認，並先備份目前的資料。

主機被收回時：開一台新的，重做第 2～4 步，再用抓回來的備份還原。朋友要重新接受一次分享。

## 更新版本

在主機更新專案檔案後執行 `./worklog update`。會先備份，任何一份備份失敗就停止，不更新。

## 你要知道的事

- 你是主機管理者，技術上看得到每個朋友的資料，請先告訴他們。
- 日期一律以台灣時間計算，朋友在其他時區時，「今天」仍是台灣的今天。
