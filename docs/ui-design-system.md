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
- `.ui-home-hero` 將整張海景圖做成大掣，用由下而上嘅遮罩保護白字對比度。`.ui-home-shortcuts` 以兩欄擺 `.ui-entry-tile` 入口格。
- `.ui-home-summary` 用 `.ui-summary-link` 覆蓋整張卡。重試掣係獨立按鈕，疊喺主掣之上。天氣圖示只喺首頁開住同容許動態時播放。
- `.ui-view-link` 用於成行入口，`.ui-view-back` 用於頁面返回。設計樣板有以上元件同底欄實例。
- `.ui-hero` 提供本機 WebP 海景同遮罩，加 `.ui-hero-alt` 可以切換至另一張海景。頭圖上嘅文字用深色玻璃卡托底。
- 排行榜沿用 `.lb-podium`、`.lb-item`、`.lb-promo-card` 配共用玻璃卡。設定用 `.settings-card` 包 `.settings-row`，開關用原生 checkbox 同 `.settings-switch-track`。

新增頁面時沿用以上 token 同元件。禁止自行定義同用途嘅玻璃底色、陰影、圓角或模糊。每頁同時最多三個模糊元素，清單逐行用半透明底。排行榜嘅模糊用喺比賽橫幅、類別選擇同底欄。瀏覽器未支援模糊、使用者開咗減少透明度，或者頁面加咗 `ui-no-blur` 時，元件會用較實嘅半透明底。

正文對比度至少 4.5:1，大字至少 3:1。互動區域最少 44 × 44 px，減少動態設定會停用介面過渡。開 `index.html#styleguide` 可以睇全部 token 同兩套元件示範。樣板獨立於登入同資料 API。
