# v216 強玻璃全頁驗證

首頁同「我的」由頂欄到底下第一個主要元件都係 24px。首頁保留四格一行，四格同高。「漁具店／船家」顯示為兩行，讀屏名稱為「漁具店・船家」。390×844 同 360×740 嘅日間、夜間都核對咗 `13.5 km/h` 維持一行。

八個主頁用同一張固定海景相 `assets/record-hero.webp`。設定用同一張相做固定畫面背景。記錄頁嘅表單用淺底深字，重複清單卡用深色表面，主要操作掣維持 44px 或以上。

## 檔案同 token

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 首頁入口文字結構同八個頁面嘅主題開關。返回登入畫面時清除主題 class。 |
| `lib/ui.css` | 各頁、表單、對話框、圖表同後備主題。 |
| `lib/ui-styleguide.js` | 加入三個共用 token 嘅樣板。 |
| `tests/ui-glass-strong.playwright.py`、`tests/ui_glass.py` | 離線手機尺寸、截圖量度、像素比較、可見模糊層同效能驗證。 |
| `tests/ui-p1.playwright.py`、`tests/ui-p2.playwright.py`、`tests/ui-p3.playwright.py`、`tests/v222-ui.playwright.py` | 跟進既有回歸測試嘅外觀斷言。 |
| `docs/screenshots/ui-p3-glass-all/` | 雙尺寸截圖同前後對比。 |

新共用 token 為 `--glass-strong-sheet`（`rgb(8 38 56 / .98)`）、`--glass-strong-field-bg`（`#f3f9fc`）同 `--glass-strong-field-text`（`#102f40`）。後備用實色 `#082638`。主要磨砂層使用 18px 模糊同 164% 飽和度。圖表用局部 `--chart-high`（`#ffc18c`）、`--chart-low`（`#b6f4f8`）同 `--chart-now`（`#ff9f9e`）。頒獎台嘅局部 `--medal` 沿用金銀銅漸變。

## 量度方法

Chromium 用本機魚獲、帳戶、潮汐、天氣同地圖 fixture。測試取文字底下最光同最暗各 5% 嘅背景，取較低對比度。報告列出每個尺寸量到嘅最低比率同對應文字，並計埋頂欄、底欄同進行中橫幅嘅可見模糊層。所有文字樣本以 4.5:1 作門檻。

| 畫面 | 模糊峰值 390／360 | 390 最低對比 | 360 最低對比 |
| --- | --- | --- | --- |
| 首頁日間 | 8／8 | 6.862:1 氣溫 · `home-summary` | 6.844:1 氣溫 · `home-summary` |
| 首頁夜間 | 8／8 | 6.851:1 氣溫 · `home-summary` | 6.830:1 氣溫 · `home-summary` |
| 訪客首頁 | 8／8 | 6.862:1 氣溫 · `home-summary` | 6.844:1 氣溫 · `home-summary` |
| 訪客我的 | 3／3 | 8.823:1 設定 · `header-edit` | 8.928:1 設定 · `header-edit` |
| 我的魚獲 | 8／8 | 5.708:1 2.0 · `biggest-weight` | 5.788:1 2.0 · `biggest-weight` |
| 魚種圖鑑 | 4／4 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 我的統計 | 5／5 | 5.649:1 1 · `ms-card.ui-glass-card` | 5.641:1 1 · `ms-card.ui-glass-card` |
| 排行榜 | 7／7 | 5.572:1 ⋯ · `lb-more` | 5.532:1 ⋯ · `lb-more` |
| 上榜條件 | 1／1 | 11.646:1 關閉 · `login-link` | 11.646:1 關閉 · `login-link` |
| 排行榜後備 | 0／0 | 5.660:1 ⋯ · `lb-more` | 5.644:1 ⋯ · `lb-more` |
| 潮汐 | 3／3 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 潮汐後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 天氣日間 | 3／3 | 4.778:1 14 · `view-weather` | 5.883:1 #1 · `founder-badge` |
| 天氣夜間 | 3／3 | 4.778:1 14 · `view-weather` | 5.883:1 #1 · `founder-badge` |
| 天氣後備 | 0／0 | 4.778:1 14 · `view-weather` | 5.883:1 #1 · `founder-badge` |
| 釣點地圖 | 5／5 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 個人魚獲 popup | 4／4 | 12.228:1 2.0 斤 · `map-popup-weight` | 12.228:1 2.0 斤 · `map-popup-weight` |
| 潮汐站 popup | 4／4 | 9.601:1 睇 3 日潮汐 · `tide-popup-action` | 9.601:1 睇 3 日潮汐 · `tide-popup-action` |
| 釣點後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 記錄 | 5／5 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 記錄後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 行程提示 | 0／0 | 9.328:1 開啟行程 · `btn.btn-primary` | 9.328:1 開啟行程 · `btn.btn-primary` |
| 記錄同行程橫幅 | 6／5 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 行程開始頁 | 3／3 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 行程後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 行程選擇器 | 3／3 | 5.229:1 點按下方按鈕，無需手動選擇釣點 · `trip-help` | 5.241:1 點按下方按鈕，無需手動選擇釣點 · `trip-help` |
| 行程詳情 | 3／3 | 5.588:1 未有計數 · `trip-help` | 5.843:1 2026年11月14日 09:00 · 結束 11:00 · `trip-detail-meta` |
| 行程結束總結 | 3／3 | 5.480:1 行程已結束 · `trip-ended-title` | 5.486:1 行程已結束 · `trip-ended-title` |
| 我的行程 | 2／2 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 設定 | 2／2 | 5.588:1 帳戶 · `name-modal` | 5.478:1 帳戶 · `name-modal` |
| 設定後備 | 0／0 | 5.588:1 帳戶 · `name-modal` | 5.478:1 帳戶 · `name-modal` |
| 釣友名稱對話框 | 1／1 | 9.601:1 保存 · `btn.btn-primary` | 9.585:1 保存 · `btn.btn-primary` |
| 密碼對話框 | 1／1 | 9.328:1 儲存密碼 · `settings-pw-btn` | 9.313:1 儲存密碼 · `settings-pw-btn` |
| 漁具店・船家 | 3／3 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 漁具店・船家後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 分享對話框 | 1／1 | 4.759:1 香港 · 2026/11/15 · `sc-pl` | 4.759:1 香港 · 2026/11/15 · `sc-pl` |
| 同意對話框 | 1／1 | 9.720:1 同意(推薦) · `btn.btn-primary` | 9.601:1 同意(推薦) · `btn.btn-primary` |
| 匯入對話框 | 1／1 | 9.182:1 收藏到我手機 · `btn.btn-primary` | 9.069:1 收藏到我手機 · `btn.btn-primary` |
| 首頁後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |
| 我的魚獲後備 | 0／0 | 5.883:1 #1 · `founder-badge` | 5.883:1 #1 · `founder-badge` |

## 後備同效能

`html.ui-no-blur`、`prefers-reduced-transparency` 同 `@supports not` 嘅後備規則都核對咗實色表面同零可見模糊層。無支援情境喺 Chromium 套用 CSS 原有 `@supports not` 宣告做測試。SVG 文字例外係潮汐高度同時間刻度 8／10px、日期刻度 10px、高低潮標籤 8／10px、現時潮高標籤 9px、風速時間同峰值 8px。潮汐高低潮三角標記為 14px，測試另外核對佢哋嘅顏色同描邊。

360×740、CDP 4 倍 CPU 減速。捲動每次由頂到底，Leaflet 拖動三次。為配合固定測試時間，地圖 fixture 關閉慣性同自動平移動畫。中階 Android 實機仍須核對滾動、拖圖同相片上載時嘅表現。

| 操作 | 幀時間中位數 | 超過 50ms 幀數 |
| --- | --- | --- |
| 我的魚獲 | 16.0ms | 1/108 |
| 魚種圖鑑 | 16.0ms | 0/112 |
| 排行榜 | 16.0ms | 0/112 |
| 潮汐 | 16.0ms | 0/97 |
| 天氣 | 16.0ms | 0/113 |
| 記錄 | 16.0ms | 0/113 |
| 行程歷史 | 16.0ms | 0/112 |
| 拖動地圖 | 16.0ms | 0/54 |

## 回歸測試同斷言

- `tests/*.playwright.py` 共 24 份通過，`tutorial-highlight.playwright.py` 單獨連跑三次通過。
- `node --test tests/*.test.js` 共 20 項通過。`node scripts/check-tide-hourly.js` 通過。原有潮汐 SVG 雜湊檢查通過。
- `ui-glass-strong` 由樣板期間嘅其他頁無主題、設定暫停主題、舊版逐像素相同，改成核對八頁開關、設定嘅固定海景、後備、實際截圖同新版有可見差異。延續 4.5:1 文字門檻，加入圖表、popup、對話框同進行中橫幅嘅驗證。
- `ui-p1` 用 `:root` 檢查完整共用 token 清單，排行榜核對七個可模糊表面、重複列零模糊、上榜條件只用一個遮罩模糊、後備實色。實際截圖接替淺底估算，保留 4.5:1。
- `ui-p2` 商戶頁核對固定海景、覆蓋範圍同深藍像素，潮汐同天氣維持可見範圍最多三個模糊層，同時驗證每張站卡零模糊。
- `ui-p3` 全部頁面用實際截圖驗證 4.5:1，逐頁核對強玻璃、尺寸同文字溢出，釣點頁最多五個模糊層。
- `v222-ui` 將記錄頁頭圖比例、淺色表單漸變同疊位換成核對全屏海景相、隱藏重複相片、18px 表單玻璃、12px 標題同表單間距。保留魚種區幾何、視窗內標題同行程模式檢查。

Leaflet 使用現有捏合及雙擊縮放。應用原本設定 `zoomControl: false`，潮汐站 popup 現有掣係「睇 3 日潮汐」。刪除同結束確認沿用瀏覽器原生 `confirm()`。CSS 主題覆蓋應用內畫出嘅對話框。

## 截圖

雙尺寸截圖喺 [ui-p3-glass-all](screenshots/ui-p3-glass-all/)，比較圖左邊係 `76d754f`，右邊係今次版本。設 `UI_GLASS_SHOTS=docs/screenshots/ui-p3-glass-all` 再跑 `python tests/ui-glass-strong.playwright.py` 可重建。`UI_GLASS_MAP_TILES` 可指定本機 OpenStreetMap 圖磚。

## iOS 移植

WKWebView 保留 `-webkit-backdrop-filter`。海景用固定圖層，避開 `background-attachment: fixed`。要喺 iPhone 核對 Leaflet popup 近實底同細字對比，以及安全區、橫向圖表同上載控件。
