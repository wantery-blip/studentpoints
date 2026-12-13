# 合作型積分平台（studentpoints）：網站架構與風格抽換完整規格

> 前五節記錄生命成長主題的素材與既有樣式，供查閱尺寸與位置。新增主題或更換學生卡插畫時，依第六節的流程與驗收規格辦理。

---

## 一、網站整體架構

```mermaid
flowchart TD
  Entry["index.html → src/main.tsx → src/App.tsx"] --> AuthCheck{"身分與網址模式"}
  AuthCheck -->|"教師未登入"| Login["LoginPage（教師登入 / 申請帳號）"]
  AuthCheck -->|"教師待審核"| Pending["PendingTeacherApproval"]
  AuthCheck -->|"教師已登入"| Dash["Dashboard（教師主控台）"]
  AuthCheck -->|"學生模式 ?mode=student"| StuLogin["StudentLogin（輸入班級代碼）"]

  Dash --> Topbar["頂部功能導覽列（.forest-topbar）"]
  Dash --> Honor["左側 Top 9 榮譽榜（.forest-honor-sidebar）"]
  Dash --> MainView{"主作業區視圖"}
  MainView -->|"單人"| StudentGrid["全班學生卡網格（CompactStudentCard）"]
  MainView -->|"小組"| GroupGrid["小組卡片網格（GroupView）"]

  Dash --> Modals["浮動視窗群（.forest-modal / .forest-settings-modal）"]
  Modals --> M1["SharedScoreModal（單人加扣分 / 兌獎）"]
  Modals --> M2["GroupScoreModal / GroupActionModal（小組加扣分 / 分組）"]
  Modals --> M3["BatchActionModal（多人批次加分）"]
  Modals --> M4["StatsModal（統計與報表）"]
  Modals --> M5["SettingsModal（系統設定 6 分頁・含四大區段每階分數設定）"]
  Modals --> M6["StudentHistoryModal / GroupHistoryModal（歷程紀錄）"]
  Modals --> M7["CreateClassModal / StudentQueryModal / 新增與編輯名單"]

  M5 -.->|"寫入 classes/{classId}.growthThresholds"| Firestore[("Firestore classes/{classId}")]
  Firestore -.->|"onSnapshot 即時同步"| StuDash

  Topbar -->|"另開新分頁"| DrawCard["public/draw-card.html（獨立抽獎卡頁面）"]

  StuLogin --> StuDash["StudentDashboard（學生唯讀查分頁）"]
  StuDash --> StuHonor["累積表現排名 Top 9（.forest-student-honor）"]
  StuDash --> StuCards["全班唯讀成長卡（StudentReadOnlyCard）"]
  StuDash --> Codex["StudentGrowthCodex（18 階奇幻森林成長圖鑑）"]
  StuDash --> RewardGuide["StudentRewardGuide（獎勵卡說明頁）"]
```

### 成長分數區間設定與即時同步機制
- **四大區段每階倍數輸入**（`SettingsModal` →「獎勵設定」，`src/App.tsx`）：
  - 第 1 區段（1–4 階，共 4 階）：預設每階 **`30`** 分（`0、30、60、90`）
  - 第 2 區段（5–8 階，共 4 階）：預設每階 **`40`** 分（`120、160、200、240`）
  - 第 3 區段（9–12 階，共 4 階）：預設每階 **`50`** 分（`280、330、380、430`）
  - 第 4 區段（13–17 階，共 5 階）：預設每階 **`60`** 分（`480、540、600、660、720`；第 18 階滿級 `780` 分以上）
- **即時預覽與雙向換算**：
  - 輸入任一區段每階正整數（1–5000）時，下方「**18 階門檻預覽**」即時顯示全部 18 階分數；儲存時由 `growthThresholdsFromSteps()` 自動換算成 4 個累積里程碑（預設 `[120, 280, 480, 780]`）存入既有欄位 `classes/{classId}.growthThresholds`（無須修改 Firestore Rules）。
- **學生端即時同步**：`StudentDashboard` 以 `onSnapshot` 即時監聽 `classes/{classId}`，教師儲存後，學生端的**全班唯讀成長卡**與**奇幻森林成長圖鑑**（各階門檻、探索進度、距下一階差幾分與解鎖狀態）立即同步更新。

### 專案目錄職責
| 檔案／資料夾 | 角色 | 抽換風格時是否需動 |
|---|---|---|
| `src/index.css` | 整個 React 網站的**風格核心**（色票變數、背景、卡片、按鈕、圖鑑、響應式） | **必改** |
| `src/App.tsx` | 所有 React 頁面、元件、圖片路徑常數與字級設定 | 僅換圖檔時**免改**；若改圖檔名、成長階數或文案才需改 |
| `public/forest-assets/` | 教師主控台背景、頂欄枝葉、榮譽榜木牌與金銀銅獎牌、學生卡角落枝葉 | **必換** |
| `public/forest-assets/growth-stages-18/` | **現行正式使用的 18 階段成長樹圖檔**（`01`～`18`） | **必換** |
| `public/ocean-emoji/`、`src/ocean-theme.css` | 「海洋復育」主題全套素材與樣式 | 獨立主題（免動） |
| `public/space-theme/`、`src/space-theme.css` | 「星際探索」主題全套素材與樣式 | 獨立主題（免動） |
| `public/magic-theme/`、`src/magic-theme.css` | 「魔法學院」Q 版手遊圖鑑風主題全套 25 張素材與樣式 | 獨立主題（免動） |
| `public/reward-cards/` | 抽獎卡與學生獎勵說明頁的 17 張獎卡圖 | 選換（若連獎卡一起換主題） |
| `public/draw-card.html` | 獨立靜態抽獎頁（自帶獨立 CSS 與備用 SVG，不吃 `src/index.css`） | 選換（若連抽獎頁一起換風格） |
| `firestore.rules`、`apps-script/Code.gs` | 資料庫權限與 Google 試算表備份 | **不可動** |

---

## 二、抽換風格必換圖片總表（含實測格式與規格）

### 1. 必換核心圖片（現行程式實際使用：**共 25 張**）

| 分類 | 檔名與路徑 | 現行格式／色彩 | 現行實測尺寸與比例 | 套用位置與 CSS / 程式規則 | 抽換構圖注意事項 |
|---|---|---|---|---|---|
| **教師首頁全頁背景** | `public/forest-assets/teacher-dashboard-paper-forest.png` | PNG（RGB，不透明） | `1672×941`（**16:9**） | `.forest-dashboard`（`background-size: cover, 100vw 100vh; background-attachment: fixed`） | 中央約 60% 維持低對比淺色留白給卡片與文字，主要風景放四周與底部；建議 < 1.5 MB。 |
| **頂端導覽列背景** | `public/forest-assets/teacher-topbar-forest-overlay.png` | PNG（**RGBA 透明**） | `2172×724`（**3:1**） | `.forest-topbar::before`（`background-size: 100% 100%; opacity: 0.86`） | 裝飾集中在左右兩側，中央 50% 保持透明不遮擋班級選單與功能按鈕。 |
| **左側榮譽榜框架** | `public/forest-assets/honor-board-frame.png` | PNG（**RGBA 透明**） | `793×1983`（**0.4:1 直式**） | `.forest-honor-sidebar`（`background: center / 100% 100% no-repeat`） | 上方約 `top: 7%` 留出標題區（**圖內不可畫文字**）；中段留白給 9 張排名卡（padding 上 `8.8rem`、下 `5.8rem`）。 |
| **前三名獎牌（3 張）** | `honor-medal-gold.png`<br>`honor-medal-silver.png`<br>`honor-medal-bronze.png` | PNG（**RGBA 透明**） | `1254×1254`（**1:1**） | `.forest-honor-list .forest-honor-card:nth-child(1..3) > div:nth-child(1)`（顯示大小 `2.55rem×2.55rem`） | **圖內不可畫數字**；中央內圓留白由程式疊字。第 1 名因上方有皇冠，數字圓心固定在 `top: 60%`；第 2、3 名置中 `50%`。 |
| **學生卡右上角裝飾** | `public/forest-assets/student-card-leaves-top-right.png` | PNG（**RGBA 透明**） | `1254×1254`（**1:1**） | `.forest-student-card::before`（`width/height: 3.65rem; opacity: 0.42; top/right: -0.25rem`） | 圖案貼齊右上角，避免干擾姓名；淡雅點綴即可。 |
| **18 階段成長樹（18 張）** | `public/forest-assets/growth-stages-18/student-growth-stage-01.png` ～ `18.png` | PNG（**RGBA 透明**） | `1280×1600`（**4:5 直式**） | `.forest-growth-stage-0`～`17` 與 `growthStageImageUrl()`（同時用於學生卡與成長圖鑑） | **重要構圖規格**：畫布為 **4:5**，**上方保留約 37% 透明留白、下方約 7% 透明留白**，讓程式統一用 `width: 106%; height: min(166%, 132.5cqi); transform: translateY(7.2%)` 貼底顯示而不蓋到分數；**圖鑑 1–12 階未解鎖會直接將本圖套用 CSS 剪影濾鏡**，所以輪廓需辨識度高。 |

> **已停用／舊版殘留圖檔（抽換風格時不需更換）**：
> - `public/forest-assets/student-card-grass-bottom-left.png`、`student-card-grass-bottom-right.png`（已從學生卡 CSS 移除，讓成長樹當主角）。
> - `public/forest-assets/student-growth-stage-0.png` ～ `student-growth-stage-8.png`（舊版 1:1 素材，現行程式已全部改指 `growth-stages-18/student-growth-stage-01..18.png`）。

### 2. 選換圖片與內嵌裝飾（獨立模組）
| 分類 | 路徑與檔名 | 現行實測格式與尺寸 | 備註 |
|---|---|---|---|
| **抽獎卡／獎勵說明圖（17 張）** | `public/reward-cards/*.jpg`（如 `snack_1.jpg`、`super_lucky.jpg` 等 17 張） | 尺寸皆為 `1728×2432`（**約 0.71:1 直式**） | 支援 JPG／PNG／WebP（建議單張壓縮 < 2 MB）；檔名需與程式清單或「系統設定 → 抽獎卡」登錄檔名一致。 |
| **成長圖鑑 13–18 階封印圖** | 內嵌於 `src/App.tsx` 的 `<svg>`（`StudentGrowthCodex`） | 向量 SVG（`viewBox="0 0 120 120"`） | 非外部圖片檔；換非森林主題時（例如海洋、太空）可改畫對應的神秘封印圖示（如貝殼、星核）。 |
| **學生登入頁上方圖示** | `.forest-student-login-card::before`（`src/index.css`） | Emoji 字元 `🌱`（圓形底 `4rem×4rem`） | 改 CSS `content` 即可換成對應主題符號或圖示。 |

### 3. 全部圖片的共通規格
- 角落插圖、獎牌與 18 階段成長圖使用透明 PNG 或 WebP，不要有白色方形底。
- 不把姓名、分數、名次、榮譽榜標題或其他動態文字畫進圖片，全部由網頁程式疊加顯示。
- 大型背景的重要物件應放在邊緣，避免不同螢幕比例裁切到中央內容。
- 建議大型背景壓縮在約 1.5 MB 內；單張成長圖與獎牌盡量最佳化檔案大小以維持 GitHub Pages 載入速度。
- 換圖後至少測試桌機、平板與手機寬度，確認所有文字、座號、按鈕與分數均未被圖片遮住。

---

## 三、各類圖卡（Cards）結構、尺寸與樣式標註

### 1. 學生卡（教師端 `CompactStudentCard` & 學生端 `StudentReadOnlyCard`）
- **CSS 類別**：`.forest-student-card`（容器外框 `.forest-student-grid`）
- **網格排列**：`grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-9 gap-2`
- **卡片比例與外觀**：
  - 比例：`aspect-ratio: 4 / 5`（固定直式 4:5，由外層欄寬決定尺寸）
  - 圓角：`15px`、邊框 `1px solid #7f9d62`、半透明底 `rgba(255,252,240,.72)`、輕陰影
  - 選取狀態（`ring-2`）：邊框轉主色 `var(--forest-moss)`、底色轉 `var(--forest-sage-pale)`
- **內部三列 × 四欄結構**：
  1. **第 1 列（橫向 4 等分 `repeat(4, minmax(0, 1fr))`）**：
     - **座號圓章**（`.forest-student-seat`，第 1 格靠左）：圓形 `clamp(1.3rem, 20cqi, 1.65rem)`、字級 `0.72rem` 粗體、底色 `var(--forest-sage-pale)`、邊框 `#c9dbc2`。
     - **學生姓名**（`.forest-student-name`，第 2–4 格靠左）：字級 `clamp(1.12rem, 16.8cqi, 1.44rem)`（教師端會乘上 `studentFontScale` 80%–160%）、粗體 `800`、`#35483b`，超長自動 `truncate`。
  2. **第 2 列（跨滿 4 格，雙色純數字分數）**：
     - `.forest-student-score`：字級 `clamp(0.92rem, 13.2cqi, 1.12rem)`、等寬數字 `tabular-nums`、`flex-wrap: wrap`（寬度足夠單行，窄卡自動兩行不溢位）。
     - **可用分數**（`.forest-score-available`）：琥珀色 `#a16207`（負分自動轉紅 `var(--forest-danger)`），預留 `min-width: 3ch`。
     - **分隔符**（`.forest-score-divider`）：`/`，淡灰綠 `#9cb096`。
     - **累積分數**（`.forest-score-performance`）：森林綠 `#397144`，預留 `min-width: 3ch`。
  3. **第 3 列（跨滿 4 格，剩餘高度 `minmax(0, 1fr)`）**：
     - `.forest-growth-plant`：`width: 106%; height: min(166%, 132.5cqi); transform: translateY(7.2%)`，貼底等比顯示 `01`～`18` 階成長圖。

### 2. 榮譽榜卡片（Top 9）
- **教師端側邊欄（`.forest-honor-sidebar` → `.forest-honor-list .forest-honor-card`）**：
  - 寬度：`minmax(180px, 208px)`（`< 1024px` 移至上方改 2 欄，`< 640px` 改 1 欄）。
  - 單張結構：3 欄橫列（`2.35rem minmax(0, 1fr) auto`），最小高 `3.7rem`，圓角 `13px`，底色 `rgba(255,253,244,.93)`、邊框 `#eadcc0`。
  - 左側名次：第 1–3 名套用金／銀／銅獎牌 PNG（`2.55rem`）；第 4–9 名為漸層圓章（`2.1rem`）。
- **學生端榮譽榜（`.forest-student-honor`）**：
  - 橫向卡片網格：`grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2`，高度 `h-32 sm:h-36`，左上角圓形名次徽章（`h-7 w-7`），中央放大姓名與累積分數。

### 3. 奇幻森林成長圖鑑卡（`StudentGrowthCodex`，`.forest-codex-card`）
- **網格排列**：`grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4`，圓角 `1rem`（`rounded-2xl`），圖框比例 `aspect-ratio: 4 / 3.3`。
- **動態門檻同步**：每張圖鑑卡的解鎖分數與頂部進度條均由 `growthStageMilestonesFor(growthThresholds)` 即時推算，與教師端四大區段每階設定即時聯動。
- **四種視覺狀態**（定義於 `src/index.css`）：
  1. **已解鎖一般卡**（`.forest-codex-unlocked`）：奶油紙漸層底、淺綠邊框 `#b7cea9`，顯示彩圖、階段名稱、前五位解鎖座號徽章與解鎖人數。
  2. **已解鎖最終滿級卡**（`.forest-codex-final`）：暖金漸層底、金邊 `#d6b15c` 與金色微光陰影。
  3. **1–12 階未解鎖剪影卡**（`.forest-codex-silhouette`）：虛線邊框 `#c2d1ba`、淡霧綠底，圖片套用 CSS 剪影濾鏡（`.forest-codex-tree-silhouette`）＋中央圓形 `?` 徽章（`.forest-codex-question-badge`）。
  4. **13–18 階神秘種子封印卡**（`.forest-codex-sealed` / `.forest-codex-sealed-final`）：深森夜空漸層底（`#1b3629`～`#242642`）、金邊、發光光暈＋SVG 神秘種子＋`?`。

### 4. 小組卡（`GroupView`，`.forest-group-card`）
- **容器**：`.forest-group-grid`（圓角 `18px`，暖米半透明底 `rgba(245,237,211,.34)`）。
- **卡片外觀**：半透明紙底 `rgba(255,252,240,.64)`、圓角 `rounded-xl`、頂部標題列與底部操作列（`.forest-group-card-footer`）採淡綠底 `rgba(237,245,229,.58)`；hover 時微浮起 `translateY(-1px)`。

### 5. 浮動視窗與設定面板（`.forest-modal`、`.forest-settings-modal`、`.forest-score-modal`）
- **遮罩**：`.forest-modal-overlay`（半透明深森綠 `rgba(29, 51, 35, .48)` + `backdrop-blur-sm`）。
- **視窗本體**：暖白紙底 `#fffef9`、圓角 `18px`、邊框 `var(--forest-line)`、最大高度 `calc(100dvh - 2rem)`。
- **標題列**：`.forest-modal-titlebar` / `.forest-settings-titlebar` / `.forest-score-modal-titlebar` 皆採主色漸層 `linear-gradient(105deg, var(--forest-moss-deep), var(--forest-moss))`。
- **設定分頁列**：`.forest-settings-tabs`（底色 `#f5f7f1`，選中頁籤白底＋綠框 `#cadbc2`＋主色文字）。
- **獎勵設定 → 成長分數區間面板**：淡草綠區塊（`border-lime-200 bg-lime-50/60 rounded-lg p-3`），內含 4 格每階分數輸入欄（`grid-cols-2 sm:grid-cols-4`，預設 `30 / 40 / 50 / 60`）、即時 18 階門檻預覽列（白底半透明 `bg-white/65`），以及「套用預設（30/40/50/60）」與「儲存成長分數區間」操作列。

### 6. 學生獎勵卡說明頁（`StudentRewardGuide`）與抽獎頁（`public/draw-card.html`）
- **獎勵卡說明卡**（`.forest-student-guide article`）：暖羊皮紙漸層底（`rgba(241,232,204,.98)` → `rgba(228,215,176,.96)`），搭配 `public/reward-cards/*.jpg`（`1728×2432`）。
- **抽獎卡獨立頁**（`public/draw-card.html`）：獨立色票（`--bg-sky: #FFF9E6`、`--primary-red: #FF5964`、`--primary-yellow: #FFCA3A` 等），圓體字型 `Zen Maru Gothic`，粗黑框膠囊按鈕與扭蛋動畫；內嵌 SVG 僅作為缺圖時的備用插圖。

---

## 四、按鈕樣式與圖示清單（完全無圖片檔，純 CSS + Lucide 圖示）

本網站**沒有任何點陣圖片按鈕**，所有按鈕皆由 **Lucide SVG 圖示** + **Tailwind 類別** + **`src/index.css`** 統一換色：

| 按鈕類型 | 位置範例 | 程式寫法／選擇器 | 現行森林風樣式 | 抽換風格改法 |
|---|---|---|---|---|
| **主要行動按鈕（實心）** | 頂欄「多人加分」「統計」「抽獎卡」「學生管理」、建立班級、儲存表單 | `.forest-app button[class*="bg-indigo-600"]` 等 6 種 Tailwind 實心色被統一覆寫 | 底色 `var(--forest-moss)`（`#315c3b`）、hover `var(--forest-moss-deep)`（`#23472d`）、白字、圓角 `8px`（`rounded-lg`）、`px-3 py-2 text-sm` | **只需改 `:root` 的 `--forest-moss` 與 `--forest-moss-deep`**，全站主按鈕即同步換色。 |
| **次要／圖示按鈕（白底外框）** | 頂欄「備份上傳」「系統設定」「登出」、返回按鈕 | `bg-white border border-slate-200 text-slate-600 rounded-lg`（登出為 `bg-slate-100`） | 白底／淺灰底、圓角 `8px`、配 16px（`w-4 h-4`）Lucide 圖示 | 可在 `src/index.css` 新增 `.forest-topbar button` 統一樣式（邊框色、圓角、hover 底色）。 |
| **視圖切換膠囊組** | 頂欄「單人／小組」切換（`.forest-top-view-switcher`） | 外框淡綠底 `rgba(237,243,232,.82)`、圓角 `10px` | 選中項白紙底 `#fffef9`＋主色圖示＋陰影；未選中灰字 | 調整 `.forest-top-view-switcher` 與 `.forest-view-switcher`。 |
| **加分／兌獎項目大方塊按鈕** | 單人／小組加扣分彈窗（`.forest-score-grid > button`） | 依類別套用 `bg-blue`（加分）、`bg-amber`（兌獎）、`bg-pink`（扣分） | 最小高 `5.25rem`（手機 `4.75rem`）、圓角 `12px`；加分／兌獎為淺綠漸層底＋深綠字；扣分為淺粉紅漸層底＋深紅字 `#a53b32` | 調整 `src/index.css` 的 `.forest-score-grid > button` 區塊。 |
| **危險／刪除按鈕** | 刪除班級、刪除學生、重設等 | 保留原本紅色（`bg-red-*` / `text-red-*`），刻意不被 `--forest-moss` 覆寫 | 維持警示紅（`--forest-danger: #bd3d3d`） | 建議維持高辨識紅色以防誤刪。 |
| **學生端標頭入口按鈕** | 學生查分頁「成長圖鑑」「查看獎勵卡說明」 | `rounded-lg border px-3 py-2 text-sm font-bold`（`lime-50` 與 `emerald-50`） | 淺草綠／淡翠綠底配深綠字與 `BookOpen`／`Award` 圖示 | 可於 `.forest-student-dashboard` 內覆寫。 |
| **成長區間設定操作按鈕** | 設定 → 獎勵設定「套用預設（30/40/50/60）」「儲存成長分數區間」 | 預設鈕 `border-lime-300 bg-white text-lime-800`；儲存鈕 `bg-lime-700 text-white`（皆 `rounded-lg py-2`） | 白底草綠框次按鈕搭配實心草綠儲存主按鈕 | 換主題時可改以主色變數或 `.forest-settings-content` 統一樣式。 |

---

## 五、全站色彩變數速查表（換主題第一步）

只要先修改 `src/index.css` 的 `:root` 變數，再替換上述 25 張圖片，全站 80% 以上的視覺風格就會同步完成切換：

```css
:root {
  --forest-moss: #315c3b;        /* 全站主色（實心按鈕、強調文字、選取外框） */
  --forest-moss-deep: #23472d;   /* 主色深階（按鈕 hover、標題列漸層起點、品牌字） */
  --forest-sage: #9ab889;        /* 輔助柔和色（hover 邊框、focus 光暈、裝飾符號） */
  --forest-sage-pale: #edf3e8;   /* 淺底強調色（座號圓章、選取卡片底、淺色標籤） */
  --forest-paper: #f7f1e4;       /* 全頁基底紙色 */
  --forest-ink: #294032;         /* 全站主要文字深色 */
  --forest-line: #d9e1d2;        /* 卡片與面板外框線色 */
  --forest-danger: #bd3d3d;      /* 負分與危險警示色 */
  --forest-shadow: 0 8px 24px rgba(51, 76, 53, .08);
}
```

---

## 六、新增主題與替換學生卡圖片

### 先確認範圍

- **新增主題**：填寫主題名稱、參考圖片與更新範圍。在「設定 → 一般 → 網站風格」新增選項，統一畫風與配色。參考 `src/App.tsx` 的 `WEBSITE_STYLES` 與 `src/space-theme.css`，將新樣式限定在自己的主題。
- **僅學生卡**：製作 18 張成長圖並調整卡面。**主站整套**：另外製作首頁底圖、頂欄背景、榮譽榜外框、金銀銅徽章及學生卡右上角裝飾，共 25 張。其餘素材的尺寸參考第二節。
- **替換既有主題的圖**：列明主題名稱與「全部 18 階」或指定階段。沿用既有切換選項，保留其他階段與其他主題的素材。所有更新均沿用積分規則、升階門檻、排名、操作和 Firebase 資料流程。

### 學生卡顯示規格

以「星際探索」學生卡為版型。日後新增主題、換圖或調整卡面時，教師端 `CompactStudentCard` 和學生查詢頁 `StudentReadOnlyCard` 都依下列規格製作。

| 欄位 | 位置與格式 |
| --- | --- |
| 座號 | 卡片上方第一列左側，數字置於淺底圓形徽章中央。個位數和雙位數使用相同字級。缺少座號時顯示 `#`。星際探索用淺藍底配深藍字。 |
| 姓名 | 與座號同列，在座號右側置中，使用高對比深色粗體。姓名維持單行，超出可用寬度時顯示省略號。星際探索用深藍字。 |
| 暱稱 | 有內容才顯示，置於姓名與分數之間。 |
| 可用點數 | 分數列左側，表示目前可用於兌獎的點數。星際探索用棕橘色，負值顯示紅色。 |
| 累積表現分數 | 分數列右側，表示榮譽榜排名與成長階段使用的分數。星際探索用深藍色。 |

- **分數格式為 `可用點數 / 累積表現分數`。** 兩個數字與 `/` 整組置中、同列呈現，如 `50 / 90`。窄卡、放大字體或分數位數較多時，依可用寬度縮放分數字級，完整保留兩個數字與斜線。
- 分數沿用 `formatStudentCardPoints()`，四捨五入至小數第一位，整數省略 `.0`。例如 `50.25 / 90.0` 顯示為 `50.3 / 90`。
- 主題配色可隨插畫調整，姓名與分數須有足夠對比。可用點數與累積表現分數使用可辨識的不同顏色，負的可用點數維持紅色。

### 學生卡圖片與文字區

- 每階輸出獨立的 **1280 × 1600 px（4:5）靜態 PNG**，放在該主題專用素材資料夾。新素材依 `主題-growth-01.png` 至 `主題-growth-18.png` 命名；沿用既有檔名或同步更新所有引用。圖內只放插畫，座號、姓名、暱稱、分數和階段名稱都由網頁顯示。
- 成長圖等比例鋪滿卡面，圖上方約 **40%** 留低對比背景，主角的辨識重點置於中下方。若滿版會裁掉主角，先調整主景位置，再以相近的背景色延伸。右上角裝飾避開文字與主角。
- 以**分數列下緣至主景最高點**為基準，先以約 **8–12 px** 的可見留白試排。有暱稱時，文字區隨內容增高。必要時下移主景或稍微加高卡片。
- 根據插畫上方背景搭配同色系的淺色漸層與高對比深色文字。每個主題設一組預設色，夜景等色調差異大的階段可個別指定。漸層隨實際文字高度伸縮，下緣柔和接回插畫。

### 換圖檢查與發布

1. 確認圖片與階段一一對應。例如原本第 6 階的學生換圖後仍顯示第 6 階。檢查教師端學生卡、學生查詢頁及成長圖鑑的圖片引用，並測試切回其他主題。確認圖鑑的既有解鎖、剪影與封印顯示正常。
2. 用實際卡片樣式提供本機預覽，至少展示第 1 階、中段及第 18 階，並包含日景、夜景配色。用**最窄卡片、160% 字體、雙位數座號、較長姓名、有暱稱、分數位數較多**的組合測試。檢查 `50 / 90`、`1325.5 / 1580.5` 均能單行完整顯示，座號和姓名也同列。確認文字易讀、分數下方有留白、主角完整可辨認。整站更新時也檢查頂欄裝飾、榜標題與徽章數字的對齊。
3. 執行 `npm run check`、`npm run build`、`npm run check:pages`，確認圖片在 GitHub Pages 的專案子路徑下可載入。提供本機預覽，**等使用者確認畫面後再推送主題變更到 GitHub**。

### 下次可直接使用的指令

> 請依 `STYLE_ASSETS.md` 第六節處理「【主題名稱】」。操作為【新增主題／替換既有圖片】，參考圖為【附件】，更新範圍為【僅學生卡／主站整套 25 張素材】。替換既有圖片時，階段為【全部 18 階／指定第＿＿階】。請提供包含日景、夜景及窄卡壓力測試的本機預覽，等我確認後再推送。

## 榮譽榜換圖與定位指令

填好下列欄位後，可將整段指令交給 Codex。整站換主題時，也請依第六節處理其他素材。

```markdown
請更新學生積分平台的榮譽榜，依下列規格製作圖片並調整網站定位。

- 主題名稱：【填入主題名稱】
- 參考圖片：【附圖，或描述畫風、配色與裝飾元素】
- 套用方式：【新增主題／更新既有主題】
- 更新範圍：【只換榮譽榜底圖／同時更換金、銀、銅徽章】

請先讀 README.md、STYLE_ASSETS.md，以及目前榮譽榜的程式與 CSS。新增主題時，在「設定 → 一般 → 網站風格」加入選項；更新既有主題時，沿用原選項。保留其他主題、排名方式、積分計算與資料流程。

### 底圖製作與定位

以 793 × 1983 px 的直式 PNG 為整體構圖母稿。座標由輸出的完整母稿左上角起算。

- 標題安全區：左右 22%～78%，上下 5%～16%。將牌面或貝殼的可用內框畫在此範圍。
- 排名安全區：左右 14%～86%，上下 21%～88%。保留乾淨背景，容納第 1～9 名的徽章、姓名與分數。
- 邊框與裝飾：主要安排在排名區外側及底部 88% 以下。第 9 名與底部裝飾之間要有可見留白。

圖片只放插畫與裝飾。標題、名次、姓名和分數都由網頁顯示。裁去大片透明邊後要重新核對安全區。若保留透明邊，將留邊計入定位座標。

將底圖拆成「上方標題牌、中段框身、下方裝飾」三段。標題牌與底部裝飾等比例顯示，中段隨名單高度延伸，三段接縫自然。將標題定位、排名內距與裝飾位置集中在該主題的設定或樣式，讓底圖與文字共用相同的定位基準。

### 標題與排名排列

- 「累積表現榜」放在牌面內框水平與垂直中央。若牌面上下不對稱，可微調到視覺中央。
- 前三名各占一整列，第 4～9 名桌面版用雙欄，窄螢幕採單欄。
- 第 1～9 名的徽章、姓名與分數整列都要落在框身內，沿用現有姓名與分數的對齊方式。字體放大或改為單欄時，讓中段框身增高。
- 若更換徽章，金、銀、銅各輸出一張 1254 × 1254 px 的透明 PNG。三枚徽章的大小、中心與留邊一致，中央留給網頁顯示名次數字。

### 本機驗收

用實際網站的榮譽榜元件放入 9 筆示範資料，包含較長的姓名與小數分數。測試桌面雙欄、窄螢幕單欄，以及窄螢幕搭配最大字體。

確認標題在牌框內、前三名數字對齊徽章中央、第 9 名完整顯示，且底部裝飾沒有蓋到排名列。另檢查切回既有主題的效果，以及圖片能在 GitHub Pages 的 /studentpoints/ 路徑載入。

完成後提供本機預覽。等我確認畫面後，再提交並推送 GitHub。
```
