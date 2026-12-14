# 拾訊 Pickup

拾訊是一個 Telegram 待辦助手。把課堂公告傳給它，AI 會整理出要做的事和截止時間。你確認後，拾訊就會在 Telegram 提醒你。多人可以共用同一個 Bot，每個人都有自己的清單和提醒。

## 第一次使用

如果已經有人架好 Bot，你只需要 Telegram。

1. 打開 Bot 的私訊，按「開始」或傳送 `/start`，系統會自動註冊。
2. 傳送一則訊息，例如「明天 18:00 前交英文報告」。
3. 核對草稿上的任務名稱、截止時間和提醒時間，按「確認」。
4. 傳送 `/list` 查看清單，完成後按「已完成」。

老師改了期限？直接傳「英文報告改到後天 15:00」。拾訊會列出新舊期限，等你確認後才更新提醒。

你也可以傳公告截圖或語音。先核對辨識出的文字，再送給 AI 整理。語音每則最長 60 秒，檔案上限 5 MiB。

## 常用指令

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

### 如何開啟網頁？

私訊 `/web` 取得個人連結。網頁和 Telegram 共用同一份清單，你可以在網頁上新增任務、修改期限、查看摘要。

- 看到「開啟個人空間」按鈕時，直接點開即可。
- 收到以 `http://127.0.0.1` 開頭的網址時，只能在執行拾訊的電腦上開啟。手機使用需要架設者先[設定公開網址](#讓手機也能開啟網頁)。

**請勿分享個人連結。** 拿到連結的人可以查看和修改你的待辦。連結有效一小時，重新傳送 `/web` 或服務重啟後，舊連結就會失效。

## 自己架設 Bot

準備 Node.js 24 以上版本、npm，以及兩把金鑰。向 Telegram 的 [BotFather](https://t.me/BotFather) 建立 Bot 取得 Token，再到 [OpenAI API 平台](https://platform.openai.com/api-keys) 建立 API Key。AI 功能會使用架設者的 API 額度。

### 1. 安裝套件

在有 `package.json` 的 `DiaryPickup` 資料夾開啟 PowerShell，執行以下指令。已有 `.env` 時會保留原檔。

```powershell
npm ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

### 2. 填入兩把金鑰

用文字編輯器開啟 `.env`，將等號右側換成自己的金鑰。

```dotenv
TELEGRAM_BOT_TOKEN=你的Telegram機器人Token
OPENAI_API_KEY=你的OpenAI金鑰
```

新安裝只需填這兩項。每個人第一次私訊 `/start` 就能取得自己的清單，免填聊天 ID 或配對碼。

### 3. 啟動服務

```powershell
npm start
```

看到「拾訊已啟動」後，打開終端機顯示的 Bot 帳號，私訊 `/start` 試用。

同一個 Bot 一次只執行一個程序。主機需要保持連網和運作才能準時發送提醒。修改 `.env` 後，按 `Ctrl+C` 停止服務，再執行 `npm start`。

### 讓手機也能開啟網頁

你需要一個可從外部連線的 HTTPS 網站。以下以 `https://pickup.example.com` 為例。

1. 在執行拾訊的主機上設定反向代理，將網站根目錄的請求轉到 `http://127.0.0.1:3000`，並保留原始的 `Host` 和 `Authorization` 標頭。
2. 在 `.env` 加入以下設定，把範例網址換成實際網站的根網址。
3. 重啟拾訊，在手機上私訊 `/web`，點「開啟個人空間」。

```dotenv
PUBLIC_URL=https://pickup.example.com
PORT=3000
```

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
