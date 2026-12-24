# 釣港 iOS 測試版（GitHub Actions → TestFlight）設定說明

呢個 workflow 取代 Codemagic 嘅 `ios-testflight-test`：喺 GitHub 嘅 macOS 機器 build iOS **測試環境版**（`APP_ENV=test`，連測試資料庫），然後自動上載去 TestFlight。

- Workflow 檔：`.github/workflows/ios-testflight-test.yml`
- **只可以手動開始**（`workflow_dispatch`），push／PR 都唔會觸發。
- 用標準 `macos-15` runner；公開 repo 嘅標準 macOS runner 免費。
- **唔使 Mac**：證書同 provisioning profile 由 App Store Connect API 自動攞／整（同 Codemagic 用同一套開源工具 `codemagic-cli-tools`）。
- 為咗安全，workflow **唔會 upload 任何 artifact**（ipa、log 都唔會留喺 GitHub），而且簽名證書只會放喺臨時 keychain，完咗會刪除。


> **啟用方法：** 呢個 PR 將 workflow 放喺 `docs/ios-github-actions/ios-testflight-test.yml`，因為而家用嘅 GitHub token 冇權限寫入 `.github/workflows/`。要啟用，請喺 GitHub 網頁將呢個檔案嘅內容原封不動複製去 `.github/workflows/ios-testflight-test.yml`（喺 `main` 分支：Add file → Create new file，檔名填 `.github/workflows/ios-testflight-test.yml`，貼上內容，Commit）。放喺 docs 入面嘅時候，GitHub 唔會執行佢。

---

## 一、要加嘅 GitHub Secrets

去 GitHub repo → **Settings → Secrets and variables → Actions → Secrets → New repository secret**，逐個加：

| Secret 名稱 | 係乜 | 喺邊度攞 |
|---|---|---|
| `HKF_TEST_SUPABASE_ANON_KEY` | **測試資料庫**（project ref `qyijyrcbzalvqiautvjf`）嘅公開 anon key（或 `sb_publishable_…` key）。 | Supabase Dashboard → 測試 project → Project Settings → API → `anon` `public`。**絕對唔好貼 `service_role` 或 secret key**（build script 見到都會拒絕）。同 Codemagic `hkf_test_environment` group 入面嗰個值一樣。 |
| `ASC_KEY_ID` | App Store Connect API 金鑰嘅 Key ID（10 個字母／數字）。 | App Store Connect → 用戶與存取 → 整合 → App Store Connect API → 金鑰清單入面嗰欄「金鑰 ID」。 |
| `ASC_ISSUER_ID` | Issuer ID（UUID 格式）。 | 同一頁面最頂「Issuer ID」。 |
| `ASC_PRIVATE_KEY` | 嗰條 API 金鑰嘅 `.p8` 檔**全部內容**（由 `-----BEGIN PRIVATE KEY-----` 到 `-----END PRIVATE KEY-----`，包括頭尾兩行）。 | 建立金鑰時下載嘅 `AuthKey_XXXXXXXXXX.p8`（Apple 只俾下載一次）。用記事本打開，全選複製，貼入 Secret。如果當初冇保留，就要喺 App Store Connect 重新建立一條新金鑰。 |
| `APPLE_DISTRIBUTION_CERT_PRIVATE_KEY` | 用嚟生成 **Apple Distribution 證書**嘅 RSA 私鑰（PEM 格式，2048 bit）。**呢條係你自己生成嘅，同 Apple 無關**，只係俾 workflow 識得認返同一張證書。 | 見下面「二、生成證書私鑰」。 |

> `APP_STORE_APPLE_ID`（`6829719028`）同 Bundle ID（`app.hkfishing.ios`）唔係秘密，已經寫咗喺 workflow 入面。如果 App 嘅 Apple ID 改咗，要改 `.github/workflows/ios-testflight-test.yml` 頂部 `env`。

### API 金鑰權限
建議揀 **App Manager** 或 **Admin**。workflow 要用呢條 key：(1) 查 TestFlight 最新 build 號、(2) 上載 build、(3) 建立／讀取證書同 provisioning profile。如果日誌見到 `403` / `FORBIDDEN` 同證書有關，就改用 **Admin** 權限嘅金鑰。

---

## 二、生成證書私鑰（只需做一次，Windows 都得）

用 **Git Bash**（裝 Git for Windows 就有）或者 WSL：

```bash
openssl genrsa -out hkf_dist_cert_key.pem 2048
```

1. 用記事本打開 `hkf_dist_cert_key.pem`，全部內容（包括 `-----BEGIN … PRIVATE KEY-----` 同 `-----END … PRIVATE KEY-----`）複製，貼入 Secret `APPLE_DISTRIBUTION_CERT_PRIVATE_KEY`。
2. 另外**備份**呢個 `.pem` 檔（例如放入密碼管理器）。**唔好放入 repo、唔好貼俾任何人。** 唔見咗嘅話，要再生成一條新嘅，Apple 就會多一張證書。
3. 之後 workflow 每次都用呢條私鑰：第一次行會用 App Store Connect API 幫你建立 Apple Distribution 證書；之後會認返同一張，唔會重複整。

### ⚠️ Apple Distribution 證書數量上限
每個 Apple Developer 帳戶最多得 **3 張** Distribution 證書。Codemagic 之前自動整嗰張嘅私鑰喺 Codemagic 入面，攞唔返出嚟，所以 GitHub Actions 第一次行會**另外建立一張新證書**。如果見到「已達證書上限」之類錯誤：

1. 去 https://developer.apple.com/account/resources/certificates/list
2. 撤銷（Revoke）一張你肯定唔再用嘅舊 Distribution 證書（例如 Codemagic 嗰張——撤銷後 Codemagic 嗰邊下次會自動再整，唔影響已經上咗 TestFlight／App Store 嘅 build）。
3. 重新 run workflow。

---

## 三、其他一次性前置條件

1. **App Store Connect 已經有 App 記錄**（Bundle ID `app.hkfishing.ios`，Apple ID `6829719028`）。
2. **Apple Developer → Identifiers → `app.hkfishing.ios` 已經開咗 Push Notifications**。iOS 工程嘅 entitlements 有 `aps-environment`，冇開嘅話 profile 唔夠權限，build 會喺簽名時失敗。
3. **Workflow 檔要喺預設分支（`main`）**，GitHub Actions 頁面先會見到「Run workflow」掣。即係呢個新檔要先 merge 入 `main`（呢個由主人決定幾時做；merge 唔會令 workflow 自動行）。
4. 要 build 嘅分支（預設 `feat/boat-carpool`）必須有 `ios/` 工程同 `package-lock.json`（`main` 冇 `ios/`，揀 `main` 會即時報錯）。

---

## 四、點樣手動開始

1. GitHub repo → **Actions** → 左邊揀 **「iOS TestFlight test (manual)」**。
2. 撳 **Run workflow**：
   - **Use workflow from**：保持 `main`（呢個係 workflow 檔嘅來源，唔係 build 嘅分支）。
   - **branch**：要 build 嘅分支，預設 `feat/boat-carpool`。
   - **submit_to_testflight**：預設剔咗（同 Codemagic `submit_to_testflight: true` 一樣，上載後會順便提交 TestFlight Beta 審核）。如果只想俾內部測試員用，可以唔剔。
3. 撳綠色 **Run workflow**，等大約 15–40 分鐘。
4. 成功後去 App Store Connect → TestFlight，等 Apple 處理完 build（通常幾分鐘），之後就可以喺 iPhone 嘅 TestFlight App 更新。

用 GitHub CLI 都得：

```bash
gh workflow run ios-testflight-test.yml -f branch=feat/boat-carpool
```

- **Build 號**自動用「App Store Connect 最新 TestFlight build 號 + 1」。
- 同一時間只會行一個（`concurrency`），第二次會排隊。
- 測試版同正式版用同一個 Bundle ID，所以 TestFlight 測試版會取代手機上嘅正式版。

---

## 五、安全提示

- 只有對 repo 有 **write 權限**嘅人先可以撳 Run workflow，亦只有佢哋可以用到呢啲 Secrets。唔好隨便加 collaborator。
- Workflow 會 build 你揀嘅分支嘅程式（`npm ci`、CocoaPods、Xcode build script 都會行），所以**只可以揀自己信任嘅分支**。
- **唔好**將 `push`、`pull_request`、`pull_request_target` 觸發加入呢個 workflow。
- 公開 repo 嘅 Actions log 任何人都睇到。Secrets 會被 GitHub 自動遮蔽，而 workflow 本身唔會印出金鑰；但如果你自己改 workflow 加 `set -x`、`env`、`cat` 等指令，可能會洩漏，請避免。
- 呢個 workflow 唔會 upload artifact；請唔好加 `actions/upload-artifact`。
- 如果懷疑金鑰外洩：App Store Connect 撤銷 API 金鑰、Apple Developer 撤銷證書，再喺 GitHub 刪除／更新相關 Secrets。

---

## 六、常見問題

| 情況 | 處理 |
|---|---|
| `Missing GitHub Secret: …` | 對應 Secret 冇加或者名拼錯（大細楷要一樣）。 |
| `not a valid PEM encoded private key` | `ASC_PRIVATE_KEY` 或 `APPLE_DISTRIBUTION_CERT_PRIVATE_KEY` 貼得唔完整，要連頭尾 `-----BEGIN/END-----` 兩行一齊貼。 |
| 證書上限 | 見上面「Apple Distribution 證書數量上限」。 |
| 簽名／profile 缺 Push 權限 | 確認 Identifiers 入面 `app.hkfishing.ios` 已開 Push Notifications，再重新 run（workflow 會重新攞 profile）。 |
| `Missing anon key` / `Anon JWT role/ref mismatch` | `HKF_TEST_SUPABASE_ANON_KEY` 空白，或者唔係測試 project（`qyijyrcbzalvqiautvjf`）嘅 anon key。 |
| 找唔到 Xcode 26 | Runner 映像更新咗；workflow 會自動揀最新嘅 Xcode 26.x，如果完全冇，要改 workflow。 |
| 上載時話 build 號重複 | 同時間有人用另一個工具（例如 Codemagic）上載；重新 run 一次就會攞新號碼。 |
