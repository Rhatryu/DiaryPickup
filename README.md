# 拾訊 Pickup

拾訊是多人待辦網站。每個帳號都有自己的草稿、清單、排程、異動紀錄和行事曆。第一次使用只需設定帳號和密碼，Telegram 和個人 API Key 都可以跳過。

## 第一次使用

1. 開啟網站，輸入帳號和密碼，按「註冊並開始使用」。帳號接受 3–24 個中英文字、數字或底線，英文字母不分大小寫。密碼需 10–128 個字元，目前沒有信箱重設功能，請妥善保存。
2. 輸入「明天 18:00 交報告」，核對草稿後按「確認新增」。在「我的空間」查看提醒，完成時打勾。點選任務可改期。
3. 右上角「帳號設定」可登出或調整通知與金鑰。登入最長一天，服務重啟後需重新登入。前景網頁約每 15 秒更新，關閉分頁後請使用 Telegram 接收推播。

### 選用 Telegram

在「帳號設定」選擇「綁定私訊」，到 Telegram 按「開始」。要通知群組，改選「邀請到群組」，由管理員以個人身分開啟連結並選擇群組。若你不是管理員，可複製連結交給管理員。請先取得群組成員同意。

回到網頁核對聊天名稱和 ID，確認綁定。連結限用一次，10 分鐘內有效，重新產生或重啟服務會失效。每個帳號同時支援一個目的地，重新綁定會替換舊目的地。所有到期任務的標題與期限都會送到該處，群組內所有人都能看到。群組成員無法藉此操作你的清單。

網頁可解除自己的綁定。群組管理員可傳送 `/pickupoff@機器人帳號` 停止該群組所有網頁推播，私訊也可傳 `/pickupoff`。綁定私訊後，/list、/today、/tomorrow、/week 查詢該私訊綁定的網頁待辦，/web 開啟網站並使用網頁帳號登入。其他 Bot 操作仍使用原有獨立清單。

### 選用個人 OpenAI 金鑰

預設使用站方 .env 的 OPENAI_API_KEY 和模型，未設定時使用本機日期解析。本機模式一次傳一件，支援今天、明天、後天、下週五、2027/03/01 和 24 小時制 HH:mm。也能只輸入標題，在草稿補上期限。

「帳號設定 → 使用自己的 API Key」可新增或更換金鑰。個人金鑰固定使用 OpenAI 官方端點，文字模型為 gpt-4o-mini，不會傳到站方自訂的 OPENAI_BASE_URL。儲存時檢查格式，實際呼叫才驗證有效性。任務分析、AI 摘要和啟用的語音轉錄將由個人帳戶付費，失敗不自動改扣站方額度。按「移除金鑰並恢復預設」可切回站方設定。

## 啟動服務

使用 Node.js 22.13 以上的 22.x 版本，或 Node.js 24 以上版本。首次安裝在 DiaryPickup 目錄執行 `npm ci`，依 [.env.example](.env.example) 設定 .env，再執行 `npm start`，開啟 [本機首頁](http://127.0.0.1:3000)。站方只需設定一次 TELEGRAM_BOT_TOKEN 和 OPENAI_API_KEY，兩者都可留空。不必為每個人編輯 .env。Bot 需允許加入群組，同一個 Token 只能由一個程序輪詢。

`npm run web` 保留為不呼叫 Telegram 或 OpenAI 的本機模式，包括使用者個人金鑰也會停用。伺服器仍會處理到期提醒，這段時間不補發 Telegram 訊息。圖片 OCR 在主機執行，瀏覽器聽寫可能使用外部語音服務。

預設開放網頁註冊，MAX_USERS 預設限制網頁帳號 50 人，Telegram 舊帳號另計。站方金鑰每個帳號每天可用 DAILY_AI_LIMIT 次，個人金鑰不占用此額度。公開前請評估多人註冊對站方費用的影響。

密碼使用獨立鹽值與 scrypt 雜湊。個人金鑰在伺服器以 AES-256-GCM 加密，解密所需的 data/accounts.key 由主機自動產生。主機仍可解密，請只在可信任的服務輸入金鑰。備份與存取權限需保護整個 data 目錄，遺失 accounts.key 後需重新輸入個人金鑰。

### 舊版資料

如需開啟原有單人清單，請在 .env 設定 PICKUP_WEB_KEY，再從登入頁選擇「使用舊版金鑰」。舊版 PICKUP_NOTIFY_CHAT_ID 和 PICKUP_LINK_TELEGRAM 僅影響舊版清單。新帳號不會自動取得、合併或覆蓋舊資料。

## 用 noconfig 從 GitHub 部署

1. 登入 [noconfig](https://noconfig.app/)，選 **New project → Import from GitHub**，貼上 https://github.com/Rhatryu/DiaryPickup 並匯入。平台會安裝套件、執行 `npm start`。直接使用專案的 SQLite 即可。
2. 從編輯器開啟獨立的 `https://你的專案名稱.noconfig.online` 網址。本站限制嵌入，請使用新分頁。註冊後可直接用「明天 18:00 交報告」驗證本機解析。
3. 要啟用站方 AI 或 Telegram，在 **Secrets** 分別填入 `OPENAI_API_KEY`、`TELEGRAM_BOT_TOKEN`。使用相容服務時也要填入對應的 `OPENAI_BASE_URL`、`OPENAI_MODEL`。將 `PUBLIC_URL` 設為上一步的完整 HTTPS 根網址可啟用 Bot 的 /web 連結。切換到雲端 Bot 前先停止同一 Token 的本機輪詢。
4. 在 Logs & network 確認啟動。重啟後重新登入，檢查清單。免費方案閒置約五分鐘會休眠，提醒及 Telegram 綁定可能延遲。圖片辨識可能超出 256 MB 記憶體，展示時可直接貼文字。

平台在 /app 執行且提供 PORT 時，程式會監聽 0.0.0.0，自動接受專案的 noconfig.online 網址，並將 SQLite 與 accounts.key 存入 .data。若平台工作目錄不同，在首次使用前設 `PICKUP_NOCONFIG=1`。其他使用 /app 的容器可設 `PICKUP_NOCONFIG=0`。請保護 .data 及 Secrets。匯入會建立全新的資料庫。

[官方匯入說明](https://noconfig.app/support/articles/create-your-first-app) · [執行環境與資料保存](https://noconfig.app/docs)

## 免費公開架設

建議使用 [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) 的 A1 Flex 主機。建議從 1 OCPU、6 GB RAM、50 GB 開機磁碟開始，核對帳戶總量仍在免費額度內。註冊通常需要[卡片驗證](https://www.oracle.com/cloud/free/faq/)，主區域可能缺貨，閒置機器可能被回收。定期停機備份 data 目錄至其他裝置。

1. 在 Linux VM 安裝 Node.js 24、npm 和 [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy)。上傳原始碼和 lockfile，使用一般使用者執行 `npm ci`。勿上傳本機 .env、node_modules 或含私密資料的檔案到公開儲存庫。
2. 申請 [DuckDNS](https://www.duckdns.org/) 免費子網域，指向 VM 的公開 IP。雲端網路與主機防火牆允許對外 TCP 80、443，應用程式的 3000 僅供本機使用。
3. 將下方兩處網域替換成實際名稱。在專案 .env 設定 `PUBLIC_URL=https://your-pickup.duckdns.org` 和 `PORT=3000`。Caddyfile 使用以下內容，重新載入 Caddy。

```caddyfile
your-pickup.duckdns.org {
    reverse_proxy 127.0.0.1:3000
}
```

4. 以專案根目錄為工作目錄執行 `npm run web`，需要 Telegram 時改用 `npm start` 並留空 OpenAI 金鑰。使用 systemd 管理程序，設為開機啟動及失敗重啟。以 HTTPS 網址登入，新增一筆任務並確認重啟後仍可查看。

## Telegram 輔助指令

| 想做的事                       | 在私訊輸入                     |
| ------------------------------ | ------------------------------ |
| 註冊或查看使用說明             | `/start`                       |
| 開啟個人網頁                   | `/web`                         |
| 查看草稿和未完成的任務         | `/list`                        |
| 查看今天、明天或本週到期的任務 | `/today`、`/tomorrow`、`/week` |
| 把第 3 號任務改到後天          | `/move 3 後天 15:00`           |
| 幫第 4 號任務補上截止時間      | `/fill 4 18:00`                |
| 每天早上 8 點收到摘要          | `/daily 08:00`                 |
| 關閉每日摘要                   | `/daily off`                   |
| 匯出行事曆檔案                 | `/ics`                         |
| 查看排程狀態                   | `/status`                      |
| 清除未確認的草稿和待核對內容   | `/reset`                       |

任務編號可以在 `/list` 找到。`/reset` 會保留已排定的提醒。

### 什麼時候會收到提醒？

所有時間都以台北時間為準。預設提前一小時提醒。距離截止不到一小時，就在截止時提醒。公告只寫日期時，預設當天早上 9 點提醒。你也可以按「調整提醒」自行選擇時間。

### 未綁定私訊時如何開啟舊版 Bot 清單？

私訊 `/web` 取得個人連結。網頁和 Telegram 共用同一份清單，你可以在網頁上新增任務、修改期限、查看摘要。

- 看到「開啟個人空間」按鈕時，直接點開即可。
- 收到以 `http://127.0.0.1` 開頭的網址時，只能在執行拾訊的電腦上開啟。手機使用需要架設者先[設定公開網址](#免費公開架設)。

**請勿分享個人連結。** 拿到連結的人可以查看和修改你的待辦。連結有效一小時，重新傳送 `/web` 或服務重啟後，舊連結就會失效。

### 其他選填設定

完整範例請看 [.env.example](.env.example)。要啟用其中一項，移除該行開頭的 `#`，填入需要的值並重啟。

| 設定                | 預設值        | 用途                                                  |
| ------------------- | ------------- | ----------------------------------------------------- |
| `MAX_USERS`         | `50`          | 註冊人數上限，額滿後已註冊的人仍可使用                |
| `DAILY_AI_LIMIT`    | `20`          | 每人每天的 AI 使用次數，台北時間午夜重置              |
| `OPENAI_MODEL`      | `gpt-4o-mini` | 用於整理待辦的文字模型                                |
| `PICKUP_WEB`        | `1`           | 設為 `0` 關閉網頁                                     |
| `PICKUP_AI_BRIEF`   | `1`           | 設為 `0` 關閉網頁 AI 摘要                             |
| `DEMO_SECONDS`      | `0`           | 展示時可設為 `90`，讓新確認的任務預設在約 90 秒內提醒 |
| `TELEGRAM_ADMIN_ID` | 留空          | 指定管理員的 Telegram 個人數字 ID                     |

任務分析、語音轉錄和網頁 AI 摘要共用每日額度。轉錄語音後再送 AI 整理會用掉兩次，處理失敗也可能計次。

舊版升級時，拾訊會沿用原本的個人聊天 ID 或配對紀錄作為管理員。若有設定 `TELEGRAM_ADMIN_ID`，以新設定為準。

管理員可選用一個測試群組。先取得群組成員同意，將 Bot 加入群組並確認它能接收訊息、查詢成員。把群組的負數 ID 填入 `PICKUP_GROUP_ID`，重啟後私訊 `/on` 確認授權。用 `/group` 查看狀態，`/off` 停止接收。候選公告會先送到管理員私訊，按「整理公告」後才送給 AI。

## 資料保存與隱私

拾訊會將使用者、公告原文、任務、歷史紀錄和用量存在主機的 `data/pickup.sqlite`。搬家或備份時，先停止服務，再複製整個 `data` 資料夾。請勿公開 `.env`、`data` 或含有個人連結的截圖。

分析任務時，拾訊會將公告文字和相關近期任務的標題、期限等資訊送到設定的 AI 服務。Telegram 語音會送到轉錄服務。完成或移除任務後，主機仍會保留歷史紀錄。

## 開發與測試

```powershell
npm test             # 執行自動化測試
npm run typecheck    # 檢查 TypeScript 型別
npm run format:check # 檢查程式碼格式
npm run build        # 編譯到 dist 資料夾
npm run smoke        # 建置後離線驗證 Bot 和網頁儀表板
```

## 原始碼導覽

從 `src/main.ts` 看服務如何啟動，從 `src/replay.ts` 看訊息重播流程。兩者共用以下模組。

| 目錄 | 修改時從哪裡開始 |
| --- | --- |
| `src/bot/` | Telegram 指令與回呼在 `pickup.ts`，訊息接收在 `inputs.ts`，任務按鈕在 `controls.ts` |
| `src/tasks/` | 任務型別在 `model.ts`，台北時間與排程在 `time.ts`、`schedule.ts`，SQLite 讀寫在 `store.ts`，提醒發送與重試在 `delivery.ts` |
| `src/ai/` | 公告解析、摘要、OCR、OpenAI 用戶端與費用估算 |
| `src/web/` | 儀表板 HTTP 服務，任務操作由 `src/tasks/actions.ts` 處理 |
| `src/storage/` | 訊息歷史檔案讀寫 |
| `web/` | 瀏覽器載入的 HTML、CSS 和 JavaScript |
| `tests/` | 離線測試，包含 Telegram、SQLite 與儀表板整合測試 |

只看原始碼目錄可在專案根目錄執行 `tree src /F /A`（Windows）。`node_modules/` 是安裝的依賴，`dist/` 是編譯輸出，`data/` 是執行時資料。
