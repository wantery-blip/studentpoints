# 學生個人查詢與教室排行榜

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

從 `student-personal-lookup` 分支部署。專案內的 Dockerfile 只安裝正式依賴、複製查詢服務程式，並綁定 Cloud Run 指定的連接埠。原始碼上傳清單排除了本機設定檔和憑證。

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

## 教室電腦

設定 `GOOGLE_CLOUD_PROJECT`、`STUDENT_DATA_NAMESPACE` 和 `CLASSROOM_CLASS_ID`（Firestore 班級文件 ID），再執行 `node server/start-classroom.mjs`。預設開啟 [本機排行榜](http://127.0.0.1:8790/)，頁面每 30 秒重新讀取分數。

本機服務固定監聽 `127.0.0.1`，只回傳名次和分數。將資料來源的身分設定在執行服務的作業系統帳號，並限制學生無法讀取該帳號的憑證。若學生可操作同一台電腦，使用標準帳號或展示模式開啟排行榜。請先使用測試班級驗證。

## 正式切換與驗收

1. 先確認正式的 HTTPS 個人查詢服務能連線，測試教師發碼與學生換碼。
2. 在測試專案執行 `npm run test:rules`，確認已有舊授權的匿名學生仍會被拒絕。
3. 用指定教室電腦確認排行榜更新。以手機熱點在兩台學生裝置驗證個人登入與紀錄，並以先前已登入舊班級頁的瀏覽器重新整理，確認舊網址與班級代碼無法讀取全班。
4. 確認測試通過後協調部署網站和 Firestore 規則。先前已顯示、截圖或另存的資料無法靠規則收回。

本機驗證可執行 `node --test tests/student-access.test.mjs tests/student-http.test.mjs tests/classroom.test.mjs`。HTTP 測試使用隔離的測試資料，Firestore 模擬器進一步驗證存取規則。
