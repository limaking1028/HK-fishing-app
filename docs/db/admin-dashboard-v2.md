# 釣港後台 2.0 上線

先在正式 Supabase 執行 migration-admin-dashboard-v2.sql，再發布 admin.html 和 lib 下的新資源。遷移依賴既有使用統計、魚獲審核、意見箱、檢舉、釣港圈及排除帳戶設定。可重複執行。發布後用一般登入帳戶確認 admin_dashboard_v2() 拒絕存取，再用管理員核對審核件數和近期使用。舊的 admin_usage() 及原有管理 RPC 繼續使用。

「目前在線」統計近兩分鐘有使用回報的已登入帳戶。上報大約每分鐘一次，切走前景時可能補報。安裝遷移後開始收集上報時間，開頁時或按重新整理重新計算。每日統計沿用既有使用紀錄並按香港日期分組。兩者排除 founders_excluded 名單。缺少遷移時，總覽只提供舊統計已支援的數字。

## 商店下載

Apple 用 App Store Connect 的 First Time Downloads。Google 用 Play Console 的 New users，選 App 生命周期起計的累計值。核對 App、截止日及指標後，透過正式 Supabase SQL Editor 執行以下參數化範本的等價語句。每個平台可獨立更新。Dashboard 只會在兩份累計數據截止日相同時顯示合計。

```sql
insert into public.admin_store_download_totals (platform, first_time_total, through_day)
values ('apple', :verified_first_time_total, :verified_cutoff_day)
on conflict (platform) do update
set first_time_total = excluded.first_time_total,
    through_day = excluded.through_day,
    imported_at = now()
where excluded.through_day >= admin_store_download_totals.through_day;
```

Google 使用 google 作平台。現階段以正式報表匯出匯入。自動同步需要 App Store Connect Analytics Reports 和 Google Play Console 報表的專用存取權，憑證應設在伺服器端。
## Apple 每日同步

工作流程每日香港時間約 12:23 執行，也可以手動觸發。App ID 為 6829719028。Apple 報表通常有兩日延遲，首頁會顯示統計截止日。首次同步要等 Apple 產生歷史快照。

1. 由擁有管理權嘅人喺 App Store Connect 建立 ONGOING 同 ONE_TIME_SNAPSHOT 分析報表請求。用 Admin API 金鑰設定 APPLE_KEY_ID、APPLE_ISSUER_ID 同 APPLE_PRIVATE_KEY 後，喺本機執行 node scripts/sync-apple-downloads.mjs --setup。平日同步使用 Sales and Reports 權限金鑰。
2. 將每日讀取金鑰嘅 Key ID、Issuer ID、.p8 內容存入 GitHub Actions secrets，分別叫 APPLE_ANALYTICS_KEY_ID、APPLE_ANALYTICS_ISSUER_ID、APPLE_ANALYTICS_PRIVATE_KEY。兩個報表請求 ID 分別存為 APPLE_ONGOING_REQUEST_ID、APPLE_SNAPSHOT_REQUEST_ID repository variables。
3. 喺 Supabase 執行 migration-apple-download-sync.sql。生成專用 32-byte 隨機值，用 64 字元 hex 表示，存入 GitHub secret STORE_SYNC_TOKEN。將同一字串嘅 SHA-256 設入 store_sync_private.apple_sync_config.token_hash（bytea，在 SQL 用 decode(hash_hex, 'hex')）。另外將正式專案嘅公開 API key 存為 STORE_SYNC_SUPABASE_ANON_KEY。
4. 將 APPLE_DOWNLOAD_SYNC_ENABLED 設為 true，手動執行一次「Sync App Store downloads」。到後台核對 Apple 截止日及報表。初始化期間沿用任何已核實嘅手動數據。

Google Play 未上線，暫時沒有自動讀取 Google 報表。上架後先確認可取得 Play Console New users 指標、授予報表存取權，再啟用 Google 資料來源。
