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
