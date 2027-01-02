# 釣港 FishPort — 項目總覽與交接指南（HANDOFF）

> 最後更新：2027-01-01
> 溝通語言：**繁體中文（廣東話語氣）**，先講結論再講步驟。
> 注意：「今天吃啥 / Makan Apa」與「迷宮塔防」屬其他項目，切勿與釣港混淆。

---

## 1. 生態架構一覽

| 項目 | Repo / 託管 | 分支 / 環境 | 用途 |
|---|---|---|---|
| **釣港 App（Web / Android TWA / 後台）** | `limaking1028/HK-fishing-app` | `main` → GitHub Pages | 網頁版 App（`index.html`）、管理後台（`admin.html`）、共用模組與 Supabase Edge Functions / Migrations |
| **釣港 App（iOS Native）** | `limaking1028/HK-fishing-app` | `ios-capacitor` → TestFlight / App Store | Capacitor iOS 專案（`ios/App/App.xcworkspace`），手動經 GitHub Actions `iOS TestFlight prod (manual)` 打包 |
| **官方網站（`fishporthk.app`）** | `limaking1028/fishport-website` | `main` → Cloudflare Worker `fishport-v2` | 官方宣傳首頁、私隱政策、支援頁、刪除帳戶頁、使用條款 |
| **資料庫與相片備份** | `limaking1028/fishport-backup`（private） | `main` → GitHub Actions | 每日 DB 備份、每週相片備份、每月還原演練，自動回報狀態至後台 |
| **Android TWA 網域驗證** | `limaking1028/limaking1028.github.io` | `main` → `.well-known/assetlinks.json` | Google Play TWA 全螢幕驗證（**切勿刪除或覆寫**） |
| **分享連結預覽 Worker** | `HK-fishing-app/worker/` | Cloudflare Worker `fishport-share` | 魚獲／成績卡連結 OG 預覽 |

---

## 2. 核心服務與識別資訊

- **Supabase 專案**：`lucizjohiycxdynrkjus`（東京 `ap-northeast-1`）
- **聯絡電郵**：`fishport1028@gmail.com`
- **Android 套件名**：`app.hkfishing.twa`（2027-01-01：Google Play 正式版審核中）
- **網頁版網址**：https://limaking1028.github.io/HK-fishing-app/
- **官方網站**：https://fishporthk.app/
- **Edge Functions**（`supabase/functions/`）：
  - `ai-identify-fish`（Gemini Paid Tier 即時 AI 認魚，含毒魚／食安二次校驗、個人 5 次/日 +2 解鎖、全站熔斷 250 次/日）
  - `send-push`（APNs / Web Push 通知發送）
- **Migrations 目錄**：
  - `supabase/migrations/`：V1.9 起所有新 migration 及對應 rollback
  - `supabase/migrations/archive/`：歷史 V1.0–V1.8 已套用之 SQL 歸檔

---

## 3. 分支與發佈規則（必須遵守）

1. **只維持兩條長期主線**：`main`（Web／後台／共用）與 `ios-capacitor`（iOS）。
2. **功能開發**：新改動一律開獨立 feature branch；合併後**即時刪除**已合併分支，保持 GitHub 整潔。
3. **有 DB Migration 時**：先由負責人於 Supabase SQL Editor 執行並確認「完成」，再合併入 `main` 與 `ios-capacitor`。
4. **雙平台同步**：凡改動 `index.html`、`lib/`、`photos/`、`assets/`、`sw.js`，必須同步至 `ios-capacitor` 並統一更新 `APP_VERSION`、`APP_BUILD_LABEL` 與 `?v=` 靜態資源版本號。
5. **驗證截圖**：切勿 commit 大量截圖入 repo（`docs/screenshots/` 已列入 `.gitignore`）。

---

## 4. 安全紅線

- 絕不在聊天、Repo、文件或前端碼內貼出：密碼、keystore 檔案、OAuth client secret、Supabase `service_role` key、或 API 密鑰。
- Google Play／App Store 測試帳號不可為管理員。
- 公開地圖與排行榜**絕不暴露**私人秘點座標、未達門檻之單一用戶紀錄、或用戶電郵。

---

## 5. Apple V1.9（1.0.9）過審後一鍵上線清單

> 提審期間已將 `ai_identify_settings.bonus_unlock_amount` 暫設為 `0`（隱藏 WhatsApp 分享 `+2 次` 誘因字眼以穩妥符合 Apple Guideline 3.2.2），網頁版 `main` 及官網首頁／功能頁維持 V1.8，僅官網合規頁（`/privacy/`、`/account-deletion/`、`/terms/`）已提前同步至 V1.9。

過審後按順序執行：
1. **恢復 AI 分享／捐相 `+2 次` 獎勵**：於後台「魚獲與行程 › AI 認魚樣本」將「每日解鎖加碼」由 `0` 改回 `2` 並按儲存（或於正式庫 SQL Editor 執行 `update public.ai_identify_settings set bonus_unlock_amount = 2, updated_at = now() where id = 1;`）。
2. **網頁版 App＋管理後台升上 V1.9**：在 `HK-fishing-app` 將 `feat/v19-ai-map` 合併入 `main` 並推送，隨即刪除已合併的 `feat/v19-ai-map` 分支。
3. **官網宣傳頁升上 V1.9**：在 `fishport-website` 將 `feat/v19-website` 合併入 `main` 並執行 `npx wrangler deploy`（更新首頁與功能頁至 V1.9 介紹）。
4. **確認 Edge Function**：確保正式庫 `lucizjohiycxdynrkjus` 已部署最新 `supabase/functions/ai-identify-fish/index.ts`（輸出實時 `confidence_pct`）。

