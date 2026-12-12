# iOS「釣友魚獲」隔離驗收

只供 `APP_ENV=test`／`qyijyrcbzalvqiautvjf`／原生 iOS；正常 prod iOS、Web 同 Android 唔會載入。使用「我的 → 全部記錄」同一行嘅「分享到釣港」；原來「分享」掣同程式路徑不變。登入後「我的」可開「釣友魚獲」。列表顯示魚種、已有重量及公開心得，原帖先載入相片，避免一次傳 20 張。預覽唔建立任何公開連結或伺服器草稿。

## 只供測試庫，等創辦人批准

`migration-ios-community-test-only.sql` 先查目錄中由當前資料庫擁有者控制嘅 `fishport_test_guard` schema 標記。標記係 schema 註解，包含指定專案 ref 同當前資料庫 OID；缺失、唔匹配或操作者冇資料庫擁有者權限，都會喺任何社群 schema／表／RPC／授權改動前中止。唔再依賴託管 Supabase 拒絕嘅 `ALTER DATABASE ... SET`；會話 `SET`、JWT 或 App 旗標一律唔算。

只可另行獲批後，由資料庫擁有者先喺 Dashboard 或 Management API 核實實際目標係 `qyijyrcbzalvqiautvjf`，以獨立步驟執行 `supabase/preflight/fishport-community-test-marker.sql`。呢個檔案唔係自動 migration；只建立一個無資料嘅專用 schema 同註解，撤銷一般 API 角色權限，遇上同名 schema 就停，唔覆寫。核對 schema 擁有者同註解後，確認 `catches`、`public.is_admin()` 同 `public.is_banned(uuid)` 基線，再套用主 migration。標記係防誤操作，並唔係 Supabase 專案身分證明；唔可以喺正式庫執行或將標記複製去正式庫。新方案未執行 SQL，亦未驗證實際託管庫可否建立標記。

新增 `supabase/functions/community-catch-photo`，只接受隔離專案提供嘅執行環境，並經該專案 Auth 驗證登入。由後端按擁有權揀 `catch-photos` 原相，解碼 JPEG／非交錯 PNG，再將像素重新編碼成無來源 metadata 嘅 PNG；原相讀取但唔寫入。正式 App 現有嘅魚獲上相流程本身會儲存 JPEG；其他舊格式、損壞或超限相片唔會發帖。確認時 App 不傳相片 bytes 或原相 URL，只傳魚獲 ID、預覽指紋同心得；後端重讀原相，唔符預覽就要求重開。只有服務端角色可叫來源／寫入 RPC，普通帳號仍可按權限讀列表／原帖、舉報及撤回。管理員下架角色不變。

呢個 Edge Function 係新增嘅隔離驗收前置，唔包含喺草稿 PR 更新嘅操作範圍。另行獲批後只可部署到指定測試專案；使用 Supabase 注入嘅 `SUPABASE_URL`、`SUPABASE_ANON_KEY` 同 `SUPABASE_SERVICE_ROLE_KEY`，唔將值加到 repo、App 或聊天。若因 JWT 簽署模式需要停用舊 Edge gateway 驗 JWT，只可針對此函式設定；函式本身仍必須成功通過 `/auth/v1/user` 才接受請求。此次未部署或連接任何後端。

公開副本係不含原相 URL 嘅私有 DB bytes，只由已登入原帖 RPC 讀取。撤回／下架清走副本及心得；新查詢唔再返回相片。已下載或截圖嘅副本無法收回。

公開只投影核准內容（魚種、現有重量、去 metadata 魚相、公開心得），另有帖 ID 同操作旗標；無釣點、座標、行程或私人備註。心得會拒絕常見數字座標格式同網址，唔會自動辨識所有文字地名或相片背景；試用只用無可辨認釣點嘅示範相及心得。位置欄位原資料不變；舊外部分享唔係新帖資料來源。

## iPhone 步驟（創辦人操作）

1. 只喺創辦人另行批准、且隔離庫已加標記、套用 SQL 及完成部署測試 Edge Function 後，手動喺 Codemagic 揀 `codex/community-mvp-ios`，運行 `ios-testflight-test`，核對 `APP_ENV=test`、`hkf_test_environment` 同 test project ref。唔好用 `ios-testflight`。下載前確認 App 同正式包用相同 bundle ID，勿覆蓋需要保留嘅實機安裝。開 App 先確認黃底「測試環境」，如冇橫額即停。
2. 喺兩部裝置或兩個獨立測試會話，以普通示範帳號 A、B 登入。A 準備已同步自有魚獲，以示範魚相同虛構 GPS metadata；測無重量及已有重量兩種，私人備註及位置用示範值。「我的 → 全部記錄 → 分享到釣港」，檢查獨立預覽同選填心得、未調用舊分享連結；B 此時重新開「釣友魚獲」確認見唔到。關閉預覽再查 B 仍唔見。
3. A 再開預覽並確認；B 開列表及「睇原帖」，核對核准欄位、預覽一致、公開相無原始 URL、相片 bytes 無 EXIF/GPS。以乾淨空白測試帳號檢查原帖係新帖資料；絕對唔查正式後端或打開舊 Worker。B 舉報一次；無撤回或下架按鈕，再開原帖無重複舉報按鈕。
4. A 撳撤回；B 重新開列表，再試重讀同一原帖，兩者均無內容，冇社群相片 URL 可重用。A 私人魚獲相、重量及備註仍存在。確認撤回唔會改舊分享資料。
5. 另開一帖由 B 舉報，使用測試庫已授權嘅管理員（獨立會話）開原帖，見「收到舉報」提示並下架；B 重新開列表同原帖，兩處都無內容。確認 A 無得由同一魚獲重發畀管理員下架嘅帖。驗收以獨立 QA 證據為準。

## 本機驗證界線

`node --test tests/ios-community.test.js` 檢查產物分流、預覽零發帖、App 唔上載相片、錯誤不洩露同 SQL 防護合約（靜態）。`node --test tests/community-photo.test.mjs` 使用 `jpeg-js@0.4.4`、`pngjs@6.0.0`（可在獨立暫存目錄安裝並以 `NODE_PATH` 指向其 node_modules），以真編解碼檢驗示範 GPS metadata 清除、照片輸出可解碼、來源改變拒絕發帖，Auth／Storage／RPC HTTP 一律模擬。隔離帳號、實機 WKWebView、Deno 部署、真 SQL／RPC、管理員與撤回後讀取需按上面驗收，唔可以用 fixture 成功代替。未接遙測，無試用成效數據。
