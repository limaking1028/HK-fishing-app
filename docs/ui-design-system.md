# 釣港網頁玻璃設計系統

`lib/ui.css` 集中定義網頁設計變數及共用元件，由 `index.html` 喺現有樣式之後載入。獨立檔案方便其他頁直接沿用同一套樣式。現有 Service Worker 只快取魚種相，CSS 照一般網頁資源載入。

| 用途 | 設計變數 |
| --- | --- |
| 玻璃底、邊同分隔線 | `--glass-bg`、`--glass-bg-strong`、`--glass-dark-bg`、`--glass-dark-bg-strong`、`--glass-border`、`--glass-line` |
| 模糊、陰影同圓角 | `--glass-blur`、`--glass-shadow`、`--glass-shadow-nav`、`--glass-radius-{lg,md,sm,pill}` |
| 間距同觸控 | `--ui-space-{1,2,3,4,6}` 對應 4、8、12、16、24 px，`--ui-target` 係 44 px |
| 字級同字色 | `--ui-body` 15 px、`--ui-small` 13 px、`--ui-heading` 22 px、`--ui-number` 24 px、`--ui-text`、`--ui-muted`、`--ui-on-dark` |
| 強調色 | `--ui-teal`、`--ui-orange`、`--ui-gold`、`--ui-focus`、`--ui-tide-rise`、`--ui-tide-fall`、`--ui-tide-read-line` |
| 海景同獎牌 | `--ui-ocean`、`--ui-deep`、`--ui-hero-shade`、`--ui-home-hero-shade`、`--ui-hero-image`、`--ui-hero-alternate`、`--ui-medal-{gold,silver,bronze}` |

- `.ui-glass-card` 包卡片。深色卡加 `.ui-glass-dark`。想用模糊時再加 `.ui-glass-blur`。
- `.ui-seg` 包一組 `.ui-seg-btn`，用 `aria-pressed` 表示選中項目。
- `.ui-bottom-nav` 提供底欄外觀，配合現有 `.nav-item` 同 `.nav-label`。
- `.ui-nav-primary` 用喺底欄中央主掣，圓形圖示同互動範圍至少 56px，並提供文字標籤同 `aria-label`。
- `.ui-home-hero` 用青馬大橋相做頭圖，設定入口疊喺相上方，青色 `.ui-quick-action` 膠囊掣疊住下緣。強玻璃首頁嘅 `.ui-home-shortcuts` 將四格入口排成一行。
- `.ui-home-summary` 用 `.ui-summary-link` 覆蓋整張卡。重試掣係獨立按鈕，疊喺主掣之上。天氣圖示只喺首頁開住同容許動態時播放。
- `.ui-view-link` 用於成行入口，`.ui-view-back` 用於頁面返回。設計樣板有以上元件同底欄實例。
- `.ui-hero` 提供本機 WebP 海景同遮罩，加 `.ui-hero-alt` 可以切換至另一張海景。頭圖上嘅文字用深色玻璃卡托底。
- 排行榜沿用 `.lb-podium`、`.lb-item`、`.lb-promo-card` 配共用玻璃卡。設定用 `.settings-card` 包 `.settings-row`，開關用原生 checkbox 同 `.settings-switch-track`。

新增頁面時沿用以上 token 同元件。禁止自行定義同用途嘅玻璃底色、陰影、圓角或模糊。標準頁面同時最多三個模糊元素，清單逐行用半透明底。排行榜嘅模糊用喺比賽橫幅、類別選擇同底欄。瀏覽器未支援模糊、使用者開咗減少透明度，或者頁面加咗 `ui-no-blur` 時，元件會用較實嘅半透明底。

正文對比度至少 4.5:1，大字至少 3:1。互動區域最少 44 × 44 px，減少動態設定會停用介面過渡。開 `index.html#styleguide` 可以睇全部 token 同兩套元件示範。樣板獨立於登入同資料 API。

## 我的、記錄、行程、釣點同天氣潮汐

- 「我的」分頁用 `.ui-seg`，總覽用 `.stats-row` 同 `.stat-card`，統計用 `.ms-card`、`.ms-kpi`。`--ui-stats-glass` 同 `--ui-stats-inset` 保留玻璃下嘅像素魚效果。`--ui-medal-gold-text` 用於深色最重紀錄卡。
- 記錄表單用 `.record-form-card` 同 `.record-section` 分組。魚種卡頂部延用 `--ui-record-glass` 顯示海景過渡。表單控制最少 44 px 高，輸入字級為 16 px。
- 行程開始卡、詳情、總結同行程橫幅沿用 `.ui-glass-card`。詳情數字用 `.trip-stats-grid` 同 `.trip-stat-box`。釣點定位卡同地圖浮層用半透明底。
- 潮汐、天氣同來源署名用同一套玻璃底。狀態色用 `--ui-danger`、`--ui-weather-alert`、`--ui-weather-good` 同 `--ui-weather-good-bg`。保留潮汐同風速 SVG 嘅內部刻度及事件標籤尺寸，避免窄位重疊。HTML 軸字至少 13 px。
- 魚獲縮圖用固定 4:3 框，`.ui-catch-upload` 置中裁切。魚種參考相及相片放大檢視用 `contain`，保留完整魚身或原相。相片載入失敗沿用現有後備。

## 強玻璃試行

只套用喺首頁同「我的」各分頁。`switchView()` 透過 `html.ui-glass-strong` 啟用固定全屏海景同強玻璃 CSS。相片沿用 `--ui-hero-alternate`，以固定定位鋪底，透明內容可以望到海景。設定係蓋喺現有頁面上嘅視窗，開住期間停用底下畫面嘅強玻璃。

| 用途 | 強玻璃 token |
| --- | --- |
| 表面 | `--glass-strong-bg` 冷白青 17%、`--glass-strong-dark-bg` 深藍 48%、`--glass-strong-solid` 實色 `#082638` |
| 模糊 | `--glass-strong-blur` 18px、`--glass-strong-saturation` 164%、`--glass-strong-filter` 組合兩者 |
| 邊、高光同陰影 | `--glass-strong-border` 冷白 35%、`--glass-strong-highlight` 冷白 72%、`--glass-strong-shadow` 內沿高光加柔和外陰影 |
| 字色 | `--glass-strong-text` `#fff`、`--glass-strong-muted` `#e2f3fa`、`--glass-strong-accent` `#b6f4f8`、`--glass-strong-text-shadow` |
| 漸變同數字卡 | `--glass-strong-scene` 海景遮罩、`--glass-strong-glaze` 玻璃反光、`--glass-strong-hero-glaze` 主掣反光、`--glass-strong-active` 選中狀態、`--glass-strong-metric` 同 `--glass-strong-kpi` |

一般卡沿用 `.ui-glass-card`。樣板嘅 `.ui-glass-strong-card` 示範有模糊嘅淺色表面。畫面可見範圍內最多八個模糊面，計頂欄、底欄同卡片嘅玻璃面。首頁頭圖同快速釣魚掣用實底。魚獲卡、圖鑑、魚種行同統計列用半透明底。兩頁取消會隔開背景嘅入場淡入，首頁小天氣圖示仍然尊重減少動態設定。

`ui-no-blur`、減少透明度同瀏覽器後備用同一實色深藍，同時停用模糊。喺 `#styleguide` 展開「強玻璃」可以覆核兩種表面。對比度用截圖量文字區域嘅背景像素，正文至少 4.5:1，大字至少 3:1。
