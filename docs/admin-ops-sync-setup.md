# 釣港後台：備份狀態回報與 Gmail 未讀同步設定指南

本文件提供在套用 `migration-admin-redesign.sql` 後，設定 **Google Drive 備份狀態回報（GitHub Actions）** 及 **釣港 Gmail 新郵件提醒（Google Apps Script）** 嘅一次性步驟。

> 安全設計：沿用現有 App Store 下載同步模式，使用獨立 64 字元專用 Token（資料庫只存 SHA-256 雜湊值），**毋須**將 Supabase `service_role` key 放入外部腳本。

---

## 第一步：在 Supabase 產生並註冊兩個專用 Token

在終端機（或任何密碼產生器）分別產生兩條 **剛好 64 個十六進位字元** 嘅隨機字串（例如用 `openssl rand -hex 32` 執行兩次）：
- `BACKUP_SYNC_TOKEN`（給 `limaking1028/fishport-backup` 用）
- `GMAIL_SYNC_TOKEN`（給 Google Apps Script 用）

然後在 Supabase SQL Editor 執行（將 `<64位隨機字串>` 換成你剛產生嘅字串）：

```sql
insert into ops_sync_private.sync_tokens (source, token_hash)
values
  ('backup', sha256(convert_to('<你的64位BACKUP_SYNC_TOKEN>', 'UTF8'))),
  ('gmail',  sha256(convert_to('<你的64位GMAIL_SYNC_TOKEN>',  'UTF8')))
on conflict (source) do update
  set token_hash = excluded.token_hash,
      updated_at = now();
```

---

## 第二步：設定 `limaking1028/fishport-backup` GitHub Actions 自動回報

### 1. 新增 Repository Secrets
前往 `limaking1028/fishport-backup` → **Settings** → **Secrets and variables** → **Actions**，新增 3 個 Secrets：
- `FISHPORT_SUPABASE_URL`：你的正式 Supabase Project URL（`https://<project-ref>.supabase.co`）
- `FISHPORT_SUPABASE_ANON_KEY`：你的 Supabase Publishable / Anon Key
- `FISHPORT_BACKUP_SYNC_TOKEN`：第一步產生嘅 64 字元 `BACKUP_SYNC_TOKEN`

### 2. 在 3 個 Workflow 最後加上回報步驟
在 `db-daily`、`photos-weekly`、`restore-test-monthly` 各自嘅 job 最尾加入以下 step（留意改返對應嘅 `JOB_NAME`：`db-daily`、`photos-weekly` 或 `restore-test-monthly`）：

```yaml
      - name: 回報執行結果至釣港後台
        if: always()
        env:
          SUPABASE_URL: ${{ secrets.FISHPORT_SUPABASE_URL }}
          SUPABASE_ANON_KEY: ${{ secrets.FISHPORT_SUPABASE_ANON_KEY }}
          BACKUP_SYNC_TOKEN: ${{ secrets.FISHPORT_BACKUP_SYNC_TOKEN }}
          JOB_NAME: db-daily # 請按 workflow 改為 db-daily / photos-weekly / restore-test-monthly
          JOB_STATUS: ${{ job.status }}
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          STATUS="failure"
          if [ "$JOB_STATUS" = "success" ]; then STATUS="success"; fi
          PAYLOAD=$(jq -n \
            --arg token "$BACKUP_SYNC_TOKEN" \
            --arg job "$JOB_NAME" \
            --arg status "$STATUS" \
            --arg summary "GitHub Actions workflow ($JOB_STATUS)" \
            --arg run_url "$RUN_URL" \
            '{p_token:$token, p_job_name:$job, p_status:$status, p_summary:$summary, p_run_url:$run_url}')
          curl -fsS -X POST "${SUPABASE_URL}/rest/v1/rpc/report_backup_status" \
            -H "apikey: ${SUPABASE_ANON_KEY}" \
            -H "Authorization: Bearer ${SUPABASE_ANON_KEY}" \
            -H "Content-Type: application/json" \
            -d "$PAYLOAD"
```

---

## 第三步：設定釣港 Gmail 未讀自動同步（Google Apps Script）

1. 用釣港官方 Gmail 帳戶登入 [https://script.google.com/](https://script.google.com/)，建立新專案（例如命名為 `FishPort Gmail Sync`）。
2. 在左側 **專案設定（齒輪）→ 指令碼屬性**，新增以下 3 個屬性（切勿寫死在程式碼內）：
   - `SUPABASE_URL`：`https://<project-ref>.supabase.co`
   - `SUPABASE_ANON_KEY`：你的 Supabase Publishable / Anon Key
   - `GMAIL_SYNC_TOKEN`：第一步產生嘅 64 字元 `GMAIL_SYNC_TOKEN`
3. 在 `Code.gs` 貼上以下程式碼並儲存：

```javascript
function syncFishPortGmailStatus() {
  const props = PropertiesService.getScriptProperties();
  const supabaseUrl = props.getProperty('SUPABASE_URL');
  const anonKey = props.getProperty('SUPABASE_ANON_KEY');
  const syncToken = props.getProperty('GMAIL_SYNC_TOKEN');
  if (!supabaseUrl || !anonKey || !syncToken) {
    throw new Error('請先於指令碼屬性設定 SUPABASE_URL、SUPABASE_ANON_KEY、GMAIL_SYNC_TOKEN');
  }

  const unreadCount = GmailApp.getInboxUnreadCount();
  const threads = GmailApp.search('in:inbox is:unread', 0, 5);
  const latestMessages = threads.map(function (thread) {
    const msgs = thread.getMessages();
    const last = msgs[msgs.length - 1];
    return {
      subject: (thread.getFirstMessageSubject() || '（無主旨）').slice(0, 140),
      from: (last.getFrom() || '').slice(0, 100),
      received_at: last.getDate().toISOString()
    };
  });

  const payload = {
    p_token: syncToken,
    p_unread_count: unreadCount,
    p_latest_messages: latestMessages,
    p_checked_at: new Date().toISOString()
  };

  const res = UrlFetchApp.fetch(supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/sync_gmail_status', {
    method: 'post',
    contentType: 'application/json',
    headers: {
      apikey: anonKey,
      Authorization: 'Bearer ' + anonKey
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    throw new Error('同步失敗 HTTP ' + res.getResponseCode() + ': ' + res.getContentText());
  }
}
```

4. 先手動執行一次 `syncFishPortGmailStatus` 並授權存取 Gmail。
5. 到左側 **觸發條件（鬧鐘圖示）→ 新增觸發條件**：
   - 選擇函式：`syncFishPortGmailStatus`
   - 活動來源：**時間驅動**
   - 時間型觸發條件類型：**分鐘計時器** → **每 10 分鐘**
   - 儲存後，釣港後台首頁即會自動更新 Gmail 未讀狀態與最新主旨。
