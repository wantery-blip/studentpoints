# 學生個人查詢與教室全班查分

| 使用情境 | 入口 | 可查看的資料 |
| --- | --- | --- |
| 校外或學生自己的裝置 | 正式網站的學生個人查詢。輸入班級代碼、座號和專屬查詢碼 | 自己的可用點數、累積表現、名次、成長樹和個人紀錄。累積表現前五名只列名次與分數 |
| 校內共用教室電腦 | Windows 的「TB301 查分（正式連線版）.exe」。由老師首次輸入教室專用授權碼 | TB301 全班的座號、遮罩姓名、可用分數、累積分數、成長樹與累積表現榜 |

個人查詢可在校內外使用。「校內 EXE」是使用情境。要限制 EXE 的雲端查分只能從校園網路連線，須另外設定後端的來源限制。

## 學生個人查詢

正式網站提供教師登入及學生個人查詢。班級代碼是班級識別，學生還要輸入座號與老師私下發給他的專屬查詢碼。老師可從學生姓名開啟紀錄並發放或重設查詢碼。學生換碼後須重新登入。

查詢碼允許 5–64 位英文字母、數字、連字號及底線。自動發碼使用 6 位英數字，略過容易混淆的字元。既有長查詢碼仍有效。

「學生管理 → 查詢碼」可選取全班或貼上座號、姓名及選填的自訂查詢碼。批次產生只處理尚未發碼的學生，批次重設會更新選取學生的查詢碼並讓舊登入失效。每次最多 100 人。名單比對失敗時整批取消，資料須全部核對通過才會寫入。

發碼後可列印座號、姓名、班級代碼及新查詢碼。明碼只在當次頁面顯示，請先列印再關閉。伺服器保存雜湊，日後忘記須重新發碼。

## 個人查詢服務

使用 Node.js 22 或以上版本，在專案根目錄執行 `npm ci`，再使用 `node server/start.mjs`。正式服務放在可從校外連線的 HTTPS 主機，由主機提供 TLS，並以主機的 Firebase/Google Cloud 工作身分取得 Application Default Credentials。

| 環境變數 | 用途 |
| --- | --- |
| `GOOGLE_CLOUD_PROJECT` | Firebase 專案 ID |
| `STUDENT_DATA_NAMESPACE` | 與網頁的 `VITE_DATA_NAMESPACE` 相同，預設 `default-app-id` |
| `STUDENT_SESSION_SECRET` | 主機祕密管理功能保存的隨機值，至少 32 bytes |
| `STUDENT_WEB_ORIGINS` | 允許的網站 origin，逗號分隔，例如 `https://wantery-blip.github.io` |
| `STUDENT_API_HOST`、`PORT` | 預設 `127.0.0.1:8787`。依主機反向代理需求設定 |
| `VITE_STUDENT_API_URL` | GitHub Actions 變數，填正式服務的 HTTPS 網址 |

### Cloud Run

專案內的 Dockerfile 只安裝正式依賴、複製查詢服務程式，並綁定 Cloud Run 指定的連接埠。原始碼上傳清單排除了本機設定檔和憑證。更新既有服務時，先核對要部署的原始碼包含正式服務正在使用的教室查分功能。下列初始部署指令適用於新服務，更新正式服務時應保留既有環境變數、Secret Manager 綁定和服務帳戶。

在同一個 Firebase 專案建立專用服務帳戶，授予 **Cloud Datastore User** 和 **Firebase Authentication Viewer**。另外在 Secret Manager 建立 `studentpoints-session-secret`，輸入至少 32 bytes 的隨機值，只對該祕密授予服務帳戶 **Secret Manager Secret Accessor**。設定執行個體時將祕密版本綁定到 `STUDENT_SESSION_SECRET`。

可從 Google Cloud Shell 在專案根目錄執行下列指令。先填入實際的專案 ID、資料命名空間、服務帳戶信箱及祕密版本。地區可使用 Cloud Run 支援且靠近 Firestore 的地區。

```bash
gcloud run deploy studentpoints-lookup \
  --source . --project PROJECT_ID --region REGION \
  --service-account SERVICE_ACCOUNT_EMAIL --allow-unauthenticated --max-instances 2 \
  --set-env-vars GOOGLE_CLOUD_PROJECT=PROJECT_ID,STUDENT_DATA_NAMESPACE=NAMESPACE,STUDENT_WEB_ORIGINS=https://wantery-blip.github.io \
  --set-secrets STUDENT_SESSION_SECRET=studentpoints-session-secret:VERSION
```

Cloud Run 需接受學生裝置送出的 HTTPS 請求。查詢服務本身會驗證學生查詢碼、教師登入憑證與班級權限。先測試教師發碼和學生查詢，再安排正式網站及規則切換。

查詢碼雜湊與登入限流資料只由後端讀寫。服務會依簽名登入憑證內的學生 ID 查詢，請求中的額外座號或 ID 不影響結果。

## 教室電腦使用正式版 EXE

1. 將正式版 EXE 複製到教室的 Windows 電腦。若舊版正在執行，先關閉以釋放連接埠。
2. 在學生平常使用的 Windows 帳戶開啟新版。老師首次輸入教室專用授權碼，程式驗證成功後用 Windows 資料保護機制加密儲存。同一部電腦、同一個 Windows 帳戶重新開機後可以直接開啟。換電腦、換帳戶或換發授權碼時要重新設定。正式 EXE 可用 `--setup` 重新輸入。
3. EXE 在 [127.0.0.1:8790](http://127.0.0.1:8790/) 顯示全班成長卡，每 30 秒透過 HTTPS 向 Cloud Run 讀取最新分數。累積表現用於排名及計算成長階段。使用期間保持程式執行。

教室電腦只保存查分授權碼。Cloud Run 使用服務帳戶讀 Firestore，EXE 不需要 `firestore-reader.json`、Google Cloud CLI 或教師登入密碼。授權碼不可寫進 GitHub、EXE 或分享給學生。同一 Windows 帳戶內能執行其他程式的人仍可能取得該授權碼。

## 開通新班或更換班級

### 個人查詢

先在教師端建立班級及查詢代碼，核對學生姓名和座號，再到「學生管理 → 查詢碼」發碼。使用該班的一個測試帳號驗證個人資料，再發給學生。沿用正式網站現有的學生查詢入口。

### 全班查分 EXE

目前正式教室端點為 `POST /student/classroom`，部署在 `studentpoints-lookup`。它會核對後端指定的班級文件 ID 和班級代碼 `TB301`，並驗證 `TB301_ACCESS_TOKEN`。EXE 也有 TB301 專用的畫面標題及本機授權儲存位置。**單換授權碼不會換班。**

- **用新班取代 TB301**。先用 `class_codes` 核對新班的代碼及 Firestore 班級文件 ID。調整後端的綁定和班級代碼檢查，更新 EXE 的班級標示及本機授權儲存位置。另發新的隨機授權碼，在 Secret Manager 保存並將版本綁到 Cloud Run。重新打包新版 EXE，於教室電腦輸入新碼。
- **同時支援多班**。先擴充後端，建立各班獨立、可換發的授權碼，由伺服器依有效授權碼決定班級。頁面可使用伺服器回傳的班級標示。不要用 EXE 或請求自行指定的班級 ID 作為讀取權限依據。這個多班功能尚未實作。
- **需要限制在校園使用**。由資訊組提供固定對外 IP 或網段，再對教室查分端點設定白名單，並測試校外連線被拒。避免限制學生個人查詢的入口。目前未設定白名單，持有有效授權碼的人可從校外使用。

上線前用測試資料驗證有效授權只能讀到指定班級的卡片，缺少或輸入錯誤的授權碼會被拒絕。再到教室電腦實測首次設定、重開機及 30 秒更新，並確認校外個人登入仍只取得該學生的個人資料。更換外流的授權碼時，要讓正式 Cloud Run 採用新版本，確認舊碼在仍可存取的入口均失效，再到教室電腦重新設定。

TB301 正式 EXE 的原始碼與建置腳本保存在專案中，執行檔需在 Windows 上另外產生。使用支援 `--build-sea` 的 Node.js 執行 `node scripts/build-tb301.mjs`，預設輸出至專案上層的 `outputs` 資料夾。重新部署正式後端前，請核對 Cloud Run 版本與現有設定。下列舊版排行榜可供開發驗證。

## 舊版開發用排行榜

設定 `GOOGLE_CLOUD_PROJECT`、`STUDENT_DATA_NAMESPACE` 和 `CLASSROOM_CLASS_ID`（Firestore 班級文件 ID），再執行 `node server/start-classroom.mjs`。預設開啟 [本機排行榜](http://127.0.0.1:8790/)，頁面每 30 秒重新讀取分數。

本機服務固定監聽 `127.0.0.1`，只回傳名次和分數。將資料來源的身分設定在執行服務的作業系統帳號，並限制學生無法讀取該帳號的憑證。若學生可操作同一台電腦，使用標準帳號或展示模式開啟排行榜。請先使用測試班級驗證。

## 正式切換與驗收

1. 先確認正式的 HTTPS 個人查詢服務能連線，測試教師發碼與學生換碼。
2. 在測試專案執行 `npm run test:rules`，確認已有舊授權的匿名學生仍會被拒絕。
3. 用指定教室電腦確認排行榜更新。以手機熱點在兩台學生裝置驗證個人登入與紀錄，並以先前已登入舊班級頁的瀏覽器重新整理，確認舊網址與班級代碼無法讀取全班。
4. 確認測試通過後協調部署網站和 Firestore 規則。先前已顯示、截圖或另存的資料無法靠規則收回。

本機驗證可執行 `node --test tests/student-access.test.mjs tests/student-http.test.mjs tests/classroom.test.mjs`。HTTP 測試使用隔離的測試資料，Firestore 模擬器進一步驗證存取規則。
