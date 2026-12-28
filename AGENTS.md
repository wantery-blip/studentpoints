# AGENTS.md — 合作型積分平台（studentpoints）

## 1. 專案流程與主要資料夾
- 流程：教師透過 Firebase Auth 登入管理積分、抽獎、閱讀活動與每週零扣分獎勵；學生透過 `server/` 個人查詢服務查分，資料存於 Firestore `artifacts/<namespace>/public/data`；推送 `main` 後由 `.github/workflows/deploy.yml` 依序執行 `check` → `build` → `check:pages` 部署 GitHub Pages。
- `src/`：React 18 + Vite 前端（`App.tsx`）、純邏輯（`domain.mjs`＋`domain.d.mts`）、功能模組（`ClassScore*`、`Reading*`、`WeeklyReward*`、`StudentLookup.tsx`）與 5 套主題樣式（`index.css`、`illustrated-card.css`、`ocean`/`space`/`bakery`/`magic-theme.css`）。
- `server/`：個人查詢 API、教室看板與成長階數共用邏輯（`growth-stages.mjs`）。
- `public/`：5 套主題圖檔（`forest-assets/`、`ocean-emoji/`、`space-theme/`、`bakery-theme/`、`magic-theme/`）、`reward-cards/` 與獨立抽獎頁 `draw-card.html`。
- `scripts/`、`tests/`：`check-tsx.cjs`、`check-security.mjs`、`check-pages-build.mjs` 與 12 支 `node:test` 測試（含 `firestore.rules.test.mjs`、`pure-logic.test.mjs` 等）。
- 規則與文件：`firestore.rules`、`apps-script/`；詳細規格見 `README.md`、`STYLE_ASSETS.md`、`STUDENT-LOOKUP.md`、`READING-ACTIVITY.md`。

## 2. 常用執行／測試指令與命名慣例
- 開發／啟動：`npm run dev`（前端）、`npm start`（`node server/start.mjs` 個人查詢服務）。
- 檢查與建置：`npm run check`（`tsc --noEmit` + `check-tsx.cjs` + `check-security.mjs` + `test:unit`）、`npm run build`、`npm run check:pages`。
- 測試：`npm run test:unit`（`tests/pure-logic.test.mjs`）；其他純邏輯測試用 `node --test tests/<檔名>.test.mjs`；`npm run test:rules` 需本機安裝 Java 才能啟動 Firestore Emulator。
- 命名慣例：純共用邏輯採 `.mjs`（搭 `.d.mts`），測試置於 `tests/*.test.mjs`；主題素材放 `public/<theme>/` 配 `src/<theme>-theme.css`，18 階成長圖統一 `<主題>-growth-01.png`～`18.png`；commit 採簡潔英文（如 `feat:`/`fix:`/`ui:`）。

## 3. 重要輸出格式與保護重點
- GitHub Pages 輸出：`vite.config.ts` 依 `VITE_BASE_PATH` 或 `GITHUB_REPOSITORY` 設定 base（本專案為 `/studentpoints/`）；`check:pages` 會驗證 `dist/index.html`、`dist/draw-card.html`、CSS `url(...)` 與 114 個必要圖檔。
- 學生卡與榮譽榜：分數採 `formatStudentCardPoints()`（小數 1 位、整數省略 `.0`），格式 `可用 / 累積` 單行置中；榮譽榜 1–3 名整列（名次左／姓名中／分數右）、4–9 名桌機雙欄／窄螢幕單欄（名次左／姓名與分數置中），細節見 `STYLE_ASSETS.md` 與 `.agents/skills/studentpoints-honor-plaque/SKILL.md`。
- 獎卡圖檔：`resolveCardImageFile` 與 `draw-card.html` 優先讀 `imageFile`（限 jpg/jpeg/png/webp，阻擋 `custom_*` 與路徑字元），無有效圖則退回 `class_applause.jpg`。
- 不要亂改：
  - `firestore.rules`（禁止 `teacher_auth`／`class_access` 讀寫；`PRIMARY_ADMIN_EMAIL` 須與 `src/App.tsx` 一致）與 `apps-script/`。
  - 勿在前端加回 `'class_access'`、`'teacher_auth'`、`data.password` 或 `readLocal('teacher_id')`（會使 `check-security.mjs` 失敗）。
  - 勿在 `draw-card.html` 使用未跳脫的 `innerHTML` 插入卡片文字，也勿破壞 `studentDrawMode`。
  - 勿覆蓋其他既有主題的素材與樣式；未經確認預覽與檢查結果前勿直接 `commit`/`push`。
  - 勿將 Service Account JSON、`.env` 或任何金鑰提交至 GitHub。
- 決策紀錄：僅在改架構、換套件、變更判定邏輯或放棄某做法時，在 `docs/decisions.md` 補一行 `日期 | 決策 | 原因`（一般修 bug 不寫）。
