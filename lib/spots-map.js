/* ============================================================
 * lib/spots-map.js — V1.9 全港公開釣點地圖（公點＋實釣 Top 3＋我的足跡＋潮汐站＋衛星圖）
 *
 * 特色：
 *   1. 永遠顯示香港地圖（訪客／新用戶零 GPS 魚獲亦即時可瀏覽 30+ 公開合法公點）
 *   2. 優先讀取 Supabase `public_spots_with_stats()`（含匿名實釣 Top 3），離線或未執行 SQL 時平滑使用內置 30 個核實公點
 *   3. 圖層開關：公開公點（預設開）｜我的魚獲（同位置自動聚合）｜潮汐站（即時水位＋24h曲線）
 *   4. 快篩膠囊＋地圖／清單雙檢視：近我、官方釣魚區、新手友善、有廁所、有夜燈、有泊車
 *   5. 街道／衛星混合圖切換（MapTiler streets-v2 ↔ hybrid，含 CartoDB 自動備援）
 *   6. 公點詳情 Bottom Sheet：即時潮汐＋天氣、實釣 Top 3（或參考魚種）直連百科、毒魚警示、設施、回報變動、一鍵導航、喺呢度開啟行程
 * ============================================================ */
(function () {
  'use strict';

  const CACHE_KEY = 'hk_public_spots_cache_v1';
  const CACHE_TTL_MS = 10 * 60 * 1000;

  const REGION_LABELS = {
    hk_island: '港島',
    kowloon: '九龍',
    nt_east: '新界東',
    nt_west: '新界西',
    islands: '離島'
  };

  const TYPE_META = {
    official_zone: { label: '官方釣魚區', short: '官方區', cls: 'is-official' },
    pier:          { label: '公眾碼頭',   short: '碼頭',   cls: 'is-pier' },
    promenade:     { label: '海濱長廊',   short: '海濱',   cls: 'is-promenade' },
    breakwater:    { label: '防波堤',     short: '防波堤', cls: 'is-breakwater' },
    shore:         { label: '岸邊／礁岸', short: '岸邊',   cls: 'is-shore' }
  };

  // 內置 30 個核實香港公開釣點（離線／未套用 SQL 時即時可用；成功讀取 Supabase RPC 後自動替換為即時線上版）
  const FALLBACK_SPOTS = [
    { slug:'central-promenade-zone', name_zh:'中環海濱長廊釣魚區（9/10號碼頭）', district:'中西區', region:'hk_island', spot_type:'official_zone', lat:22.2869, lng:114.1616, radius_m:350, beginner_friendly:true, has_toilet:true, toilet_note:'海濱長廊公廁（步行約2分鐘）', has_lighting:true, lighting_note:'海濱路燈充足，適合夜釣', has_parking:false, parking_note:'附近商場時租停車場較貴', transport_zh:'港鐵中環站 A 出口／香港站步行約 8–10 分鐘，或乘天星小輪', supplies_zh:'碼頭一帶有多間便利店、飲品機及食肆', safety_note_zh:'康文署官方指定釣魚區；請留意行人通道、切勿妨礙碼頭上落客，並自行清理魚絲雜物。', typical_species:['黃腳鱲','泥鯭','細鱗','釘公'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:10 },
    { slug:'tsuen-wan-park-zone', name_zh:'荃灣海濱公園釣魚區', district:'荃灣區', region:'nt_west', spot_type:'official_zone', lat:22.3627, lng:114.1112, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'荃灣公園及海濱洗手間（步行約2分鐘）', has_lighting:true, lighting_note:'海濱長廊燈光充足', has_parking:true, parking_note:'海之戀／如心廣場／荃灣公園周邊停車場', transport_zh:'港鐵荃灣西站 D 出口步行約 8 分鐘；多條巴士直達海濱', supplies_zh:'鄰近大型商場、超市及便利店，荃灣市中心有漁具店', safety_note_zh:'康文署官方指定釣魚區；請遵守現場告示於劃定範圍內垂釣，注意緩跑人士。', typical_species:['黃腳鱲','烏頭','沙鑽','連米'], toxic_species:['泥鯭','金鼓'], nearest_tide_station:'KCQ', verified_at:'2027-01-01', sort_order:20 },
    { slug:'pak-shek-kok-zone', name_zh:'白石角海濱長廊釣魚區（大埔）', district:'大埔區', region:'nt_east', spot_type:'official_zone', lat:22.4316, lng:114.2055, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'海濱公廁及科學園洗手間', has_lighting:true, lighting_note:'海濱長廊有路燈', has_parking:true, parking_note:'科學園及白石角周邊時租停車場', transport_zh:'巴士 272K / 74D / 272A 科學園站落車步行約 5 分鐘', supplies_zh:'科學園內有便利店、食肆及飲品機', safety_note_zh:'康文署官方指定釣魚區；單車徑人車較多，拋投前請留意後方，風大時注意浪花。', typical_species:['烏頭','泥鯭','黃腳鱲','釘公'], toxic_species:['泥鯭','坑鰜'], nearest_tide_station:'TPK', verified_at:'2027-01-01', sort_order:30 },
    { slug:'siu-sai-wan-promenade', name_zh:'小西灣海濱花園海傍', district:'東區', region:'hk_island', spot_type:'promenade', lat:22.2654, lng:114.2512, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'海濱花園洗手間及藍灣廣場', has_lighting:true, lighting_note:'海濱路燈充足', has_parking:true, parking_note:'藍灣廣場停車場', transport_zh:'巴士 8P / 82 / 85 藍灣半島總站步行 3 分鐘', supplies_zh:'藍灣廣場有超市、便利店及餐廳', safety_note_zh:'海面開揚水流較急，東北季候風時風浪偏大，請靠欄杆內側垂釣。', typical_species:['泥鯭','黃腳鱲','石狗公','雞魚'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:40 },
    { slug:'heng-fa-chuen-promenade', name_zh:'杏花邨海濱長廊', district:'東區', region:'hk_island', spot_type:'promenade', lat:22.2779, lng:114.2414, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'杏花新城商場洗手間（步行約5分鐘）', has_lighting:true, lighting_note:'海濱燈光充足', has_parking:true, parking_note:'杏花新城時租停車場', transport_zh:'港鐵杏花邨站 A 出口經商場步行約 5 分鐘', supplies_zh:'杏花新城有超市、便利店及多間食肆', safety_note_zh:'東北風時岸邊容易打浪，惡劣天氣切勿走近防波堤；請保持環境清潔。', typical_species:['黃腳鱲','黑鱲','泥鯭','細鱗'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:45 },
    { slug:'belcher-bay-promenade', name_zh:'卑路乍灣海濱／西環海傍', district:'中西區', region:'hk_island', spot_type:'promenade', lat:22.2845, lng:114.1277, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'卑路乍灣海濱公廁', has_lighting:true, lighting_note:'海濱路燈充足', has_parking:false, parking_note:'區內車位較少', transport_zh:'港鐵堅尼地城站 C 出口步行約 6 分鐘', supplies_zh:'堅尼地城一帶便利店、餐廳林立', safety_note_zh:'只限公眾海濱非禁釣段；避開裝卸區及遊樂設施人群，拋投留意後方行人。', typical_species:['黃腳鱲','泥鯭','石狗公','池魚'], toxic_species:['泥鯭','石狗公','雞泡'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:50 },
    { slug:'cyberport-waterfront', name_zh:'數碼港海濱公園岸邊', district:'南區', region:'hk_island', spot_type:'promenade', lat:22.2590, lng:114.1292, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'數碼港商場洗手間（步行約4分鐘）', has_lighting:true, lighting_note:'公園主徑有燈，岸邊偏柔和', has_parking:true, parking_note:'數碼港商場停車場', transport_zh:'巴士 30X / 73 / 107P 或小巴 69X 數碼港落車步行 5 分鐘', supplies_zh:'數碼港商場有超市、便利店及餐飲', safety_note_zh:'公園草地多親子及寵物活動，切勿亂拋魚鉤或魚絲，請於岸邊安全位置垂釣。', typical_species:['沙鑽','黃腳鱲','石狗公','泥鯭'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:55 },
    { slug:'aberdeen-promenade-pier', name_zh:'香港仔海濱公園／公眾碼頭', district:'南區', region:'hk_island', spot_type:'pier', lat:22.2468, lng:114.1544, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'香港仔海濱公園公廁', has_lighting:true, lighting_note:'海濱及碼頭燈光充足', has_parking:true, parking_note:'香港仔中心及漁市場周邊時租車位', transport_zh:'巴士 70 / 72 / 973 / 小巴香港仔海濱落車即達', supplies_zh:'香港仔市中心有漁具店、便利店、街市及食肆', safety_note_zh:'避風塘船隻出入頻繁，切勿喺街渡或魚船上落客泊位垂釣，留意船尾浪。', typical_species:['泥鯭','黃腳鱲','烏頭','池魚'], toxic_species:['泥鯭','坑鰜','雞泡'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:60 },
    { slug:'stanley-blake-pier', name_zh:'赤柱卜公碼頭', district:'南區', region:'hk_island', spot_type:'pier', lat:22.2179, lng:114.2089, radius_m:350, beginner_friendly:true, has_toilet:true, toilet_note:'赤柱廣場及海濱公廁（步行約3分鐘）', has_lighting:true, lighting_note:'碼頭照明充足', has_parking:true, parking_note:'赤柱廣場時租停車場', transport_zh:'巴士 6 / 6X / 260 / 973 赤柱廣場落車步行 5 分鐘', supplies_zh:'赤柱廣場有超市、便利店及大量食肆', safety_note_zh:'假日遊客極多，拋投務必小心；如遇船隻靠泊上落客請先收竿讓路。', typical_species:['泥鯭','雞魚','石狗公','連米'], toxic_species:['泥鯭','石狗公','老虎魚'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:65 },
    { slug:'kwun-tong-promenade', name_zh:'觀塘海濱花園（非禁釣段）', district:'觀塘區', region:'kowloon', spot_type:'promenade', lat:22.3065, lng:114.2212, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'觀塘海濱公廁（多處設有）', has_lighting:true, lighting_note:'燈光充足', has_parking:true, parking_note:'海濱道及周邊商廈停車場', transport_zh:'港鐵牛頭角站 B6 或觀塘站 B3 出口步行約 10–12 分鐘', supplies_zh:'海濱沿途有小食亭、飲品機及鄰近工廈食肆', safety_note_zh:'請嚴格避開碼頭上落客區及有禁釣告示範圍，晚上留意跑步人士。', typical_species:['烏頭','泥鯭','黃腳鱲','釘公'], toxic_species:['泥鯭','坑鰜'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:70 },
    { slug:'lei-yue-mun-sam-ka-tsuen', name_zh:'鯉魚門三家村公眾碼頭及防波堤', district:'觀塘區', region:'kowloon', spot_type:'breakwater', lat:22.2886, lng:114.2371, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'三家村公廁及海鮮街洗手間', has_lighting:true, lighting_note:'碼頭有燈，防波堤偏暗宜帶頭燈', has_parking:true, parking_note:'三家村一帶有少量咪錶及時租位', transport_zh:'港鐵油塘站 A2 出口步行約 10 分鐘，或西灣河乘渡輪直達', supplies_zh:'三家村有士多、便利店、海鮮街及補給', safety_note_zh:'鯉魚門海峽水流急、船隻密集，防波堤石面濕滑，夜釣務必穿防滑鞋及帶頭燈。', typical_species:['黃腳鱲','黑鱲','石狗公','青斑'], toxic_species:['泥鯭','石狗公','石崇'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:75 },
    { slug:'kai-tak-runway-park', name_zh:'啟德跑道公園海濱', district:'九龍城區', region:'kowloon', spot_type:'promenade', lat:22.3054, lng:114.2136, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'跑道公園公廁', has_lighting:true, lighting_note:'海濱步道燈光充足', has_parking:true, parking_note:'郵輪碼頭時租停車場', transport_zh:'巴士 5R / 22 / 小巴 86 郵輪碼頭總站步行約 5 分鐘', supplies_zh:'補給較少，建議出發前自備飲用水與魚餌', safety_note_zh:'部分路段或因工程臨時圍封，請依現場指示於開放海濱段安全垂釣。', typical_species:['黃腳鱲','黑鱲','泥鯭','沙鑽'], toxic_species:['泥鯭','金鼓'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:80 },
    { slug:'hung-hom-promenade', name_zh:'紅磡碼頭海濱長廊', district:'九龍城區', region:'kowloon', spot_type:'promenade', lat:22.3005, lng:114.1886, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'紅磡海濱公廁及黃埔商場', has_lighting:true, lighting_note:'燈光充足', has_parking:true, parking_note:'海濱廣場及黃埔花園停車場', transport_zh:'港鐵黃埔站 C2 出口步行約 6 分鐘，或北角乘渡輪至紅磡碼頭', supplies_zh:'附近黃埔及紅磡有多間便利店、食肆及漁具店', safety_note_zh:'避開渡輪泊位及上落客區，岸邊欄杆高，建議帶較長撈箕。', typical_species:['黃腳鱲','泥鯭','細鱗','烏頭'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:85 },
    { slug:'tst-east-promenade', name_zh:'尖東／紅磡繞道海濱長廊', district:'油尖旺區', region:'kowloon', spot_type:'promenade', lat:22.2974, lng:114.1797, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'尖東海濱公廁（步行約4分鐘）', has_lighting:true, lighting_note:'維港夜景燈光充足', has_parking:true, parking_note:'尖東商廈時租停車場', transport_zh:'港鐵紅磡站或尖東站步行約 8 分鐘', supplies_zh:'尖東一帶便利店及食肆齊全', safety_note_zh:'只限非星光大道禁釣段（往紅磡方向海濱長廊），注意行人及保持清潔。', typical_species:['黃腳鱲','黑鱲','泥鯭','石狗公'], toxic_species:['泥鯭','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:90 },
    { slug:'cheung-sha-wan-waterfront', name_zh:'長沙灣／南昌海濱公眾段', district:'深水埗區', region:'kowloon', spot_type:'promenade', lat:22.3267, lng:114.1476, radius_m:450, beginner_friendly:false, has_toilet:true, toilet_note:'海盈邨／凱樂苑及附近公園洗手間', has_lighting:true, lighting_note:'主幹道旁照明一般', has_parking:true, parking_note:'附近屋苑商場停車場', transport_zh:'港鐵南昌站 B 出口步行約 10–12 分鐘', supplies_zh:'南昌 V Walk 商場有超市與便利店', safety_note_zh:'鄰近副食品批發市場及船渠，只限公眾海濱安全範圍，切勿翻越圍欄。', typical_species:['黃腳鱲','烏頭','盲鰽','白鱲'], toxic_species:['泥鯭','金鼓','奄釘'], nearest_tide_station:'KCQ', verified_at:'2027-01-01', sort_order:95 },
    { slug:'sai-kung-public-pier', name_zh:'西貢公眾碼頭及海濱', district:'西貢區', region:'nt_east', spot_type:'pier', lat:22.3812, lng:114.2742, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'西貢海濱公園公廁（步行2分鐘）', has_lighting:true, lighting_note:'海濱及碼頭燈光充足', has_parking:true, parking_note:'西貢市中心多處時租停車場及咪錶', transport_zh:'巴士 92 / 299X / 792M 或小巴 1A 西貢市中心步行 3 分鐘', supplies_zh:'西貢市中心有多間漁具店、便利店、士多及海鮮食肆', safety_note_zh:'假日街渡與艇家非常繁忙，切勿喺上落客梯台拋竿，請移步至海濱或碼頭外側安全位置。', typical_species:['泥鯭','黃腳鱲','連米','雞魚'], toxic_species:['泥鯭','石狗公','雞泡'], nearest_tide_station:'SAI', verified_at:'2027-01-01', sort_order:100 },
    { slug:'pak-sha-wan-pier', name_zh:'白沙灣公眾碼頭', district:'西貢區', region:'nt_east', spot_type:'pier', lat:22.3646, lng:114.2591, radius_m:350, beginner_friendly:true, has_toilet:true, toilet_note:'白沙灣公廁（碼頭旁）', has_lighting:true, lighting_note:'碼頭有基本照明', has_parking:true, parking_note:'白沙灣碼頭外時租車位及咪錶（假日易滿）', transport_zh:'巴士 92 / 小巴 1A 白沙灣站落車步行 3 分鐘', supplies_zh:'村口有士多及少量食肆，西貢市中心有漁具店', safety_note_zh:'遊艇及小艇出入頻繁，請避開船隻航道與梯台，留意退潮露出的礁石。', typical_species:['黃腳鱲','泥鯭','沙鑽','細鱗'], toxic_species:['泥鯭','石狗公','老虎魚'], nearest_tide_station:'SAI', verified_at:'2027-01-01', sort_order:105 },
    { slug:'po-toi-o-pier', name_zh:'清水灣布袋澳碼頭周邊', district:'西貢區', region:'nt_east', spot_type:'pier', lat:22.2768, lng:114.2943, radius_m:350, beginner_friendly:false, has_toilet:true, toilet_note:'布袋澳村口公廁', has_lighting:false, lighting_note:'晚間較暗，夜釣須自備頭燈', has_parking:true, parking_note:'村口少量私人／收費車位（假日較難泊）', transport_zh:'專線小巴 16 號由寶琳站直達布袋澳總站', supplies_zh:'村內有海鮮食肆及小士多，建議自備魚餌', safety_note_zh:'部分魚排與私人碼頭屬私人地方切勿擅闖，只於公眾碼頭及岸邊安全範圍作釣。', typical_species:['石狗公','青斑','泥鯭','黑鱲'], toxic_species:['泥鯭','石狗公','石頭魚','坑鰜'], nearest_tide_station:'SAI', verified_at:'2027-01-01', sort_order:110 },
    { slug:'tko-south-waterfront', name_zh:'將軍澳海濱公園／南梯台', district:'西貢區', region:'nt_east', spot_type:'promenade', lat:22.3046, lng:114.2595, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'將軍澳海濱公園公廁及周邊商場', has_lighting:true, lighting_note:'海濱路燈充足', has_parking:true, parking_note:'將軍澳南各商場時租停車場', transport_zh:'港鐵將軍澳站或調景嶺站步行約 8 分鐘', supplies_zh:'海濱一帶便利店、餐廳、咖啡店極多', safety_note_zh:'行人及單車流量高，請使用短竿或注意後方安全，嚴守現場告示。', typical_species:['泥鯭','黃腳鱲','烏頭','沙鑽'], toxic_species:['泥鯭','坑鰜','石狗公'], nearest_tide_station:'QUB', verified_at:'2027-01-01', sort_order:115 },
    { slug:'ma-on-shan-wu-kai-sha', name_zh:'馬鞍山海濱長廊／烏溪沙碼頭', district:'沙田區', region:'nt_east', spot_type:'promenade', lat:22.4292, lng:114.2345, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'馬鞍山海濱長廊公廁', has_lighting:true, lighting_note:'長廊燈光充足，沙灘岸邊較暗', has_parking:true, parking_note:'馬鞍山公園及附近屋苑商場停車場', transport_zh:'港鐵烏溪沙站或馬鞍山站步行約 8 分鐘', supplies_zh:'鄰近商場及便利店，補給方便', safety_note_zh:'吐露港水淺沙泥底，退潮時退水較遠；勿走入泥灘深處以免滑倒。', typical_species:['沙鑽','連米','泥鯭','黃腳鱲'], toxic_species:['泥鯭','坑鰜','魔鬼魚'], nearest_tide_station:'TPK', verified_at:'2027-01-01', sort_order:120 },
    { slug:'tai-mei-tuk-pier', name_zh:'大美督船灣淡水湖主壩／公眾碼頭', district:'大埔區', region:'nt_east', spot_type:'pier', lat:22.4694, lng:114.2392, radius_m:500, beginner_friendly:true, has_toilet:true, toilet_note:'大美督公廁及燒烤區洗手間', has_lighting:false, lighting_note:'主壩夜間較暗，須備頭燈', has_parking:true, parking_note:'大美督大型公眾停車場（假日早到較佳）', transport_zh:'巴士 75K / 275R 或小巴 20C 大美督總站步行 3–8 分鐘', supplies_zh:'大美督村口有多間士多、飲品及單車店', safety_note_zh:'注意！只可於主壩「海側（吐露港）」垂釣，淡水湖一側屬水務署範圍（須持水塘釣魚牌照且有季節限制）。', typical_species:['泥鯭','沙鑽','黃腳鱲','連米'], toxic_species:['泥鯭','坑鰜','雞泡'], nearest_tide_station:'TPK', verified_at:'2027-01-01', sort_order:125 },
    { slug:'ma-liu-shui-pier', name_zh:'馬料水公眾碼頭', district:'沙田區', region:'nt_east', spot_type:'pier', lat:22.4121, lng:114.2121, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'馬料水碼頭公廁', has_lighting:true, lighting_note:'碼頭及周邊照明充足', has_parking:true, parking_note:'科學園／大學站附近收費車位', transport_zh:'港鐵大學站 B 出口步行約 10–12 分鐘，或巴士 272K', supplies_zh:'碼頭有小賣亭及飲品機，建議自備魚餌', safety_note_zh:'周末前往塔門／東平洲渡輪班次多，請遠離上落客登船位，切勿阻礙乘客。', typical_species:['泥鯭','烏頭','黃腳鱲','釘公'], toxic_species:['泥鯭','坑鰜'], nearest_tide_station:'TPK', verified_at:'2027-01-01', sort_order:130 },
    { slug:'tsing-lung-tau-pier', name_zh:'青龍頭碼頭／浪翠園海傍', district:'荃灣區', region:'nt_west', spot_type:'pier', lat:22.3612, lng:114.0487, radius_m:400, beginner_friendly:false, has_toilet:true, toilet_note:'青龍頭村口及附近商場洗手間', has_lighting:true, lighting_note:'碼頭基本照明，礁岸偏暗', has_parking:true, parking_note:'豪景花園商場時租位及少量路邊位', transport_zh:'巴士 52X / 53 / 234A / 小巴 96 青龍頭站落車步行 4 分鐘', supplies_zh:'豪景花園商場有超市、便利店及餐廳', safety_note_zh:'面向馬灣海峽流水極急、貨船經常見大湧浪，切勿站於過低濕滑石面。', typical_species:['黃腳鱲','黑鱲','石狗公','細鱗'], toxic_species:['泥鯭','石狗公','金鼓'], nearest_tide_station:'KCQ', verified_at:'2027-01-01', sort_order:135 },
    { slug:'sam-shing-pier', name_zh:'屯門三聖墟海濱／公眾碼頭', district:'屯門區', region:'nt_west', spot_type:'pier', lat:22.3788, lng:113.9778, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'三聖墟公廁及商場洗手間', has_lighting:true, lighting_note:'海濱及碼頭燈光充足', has_parking:true, parking_note:'三聖邨及海鮮街周邊停車場', transport_zh:'輕鐵三聖總站步行 3 分鐘，或巴士 52X / 53 / 61M', supplies_zh:'三聖海鮮街有漁具檔、蝦蟹活餌、便利店及食肆', safety_note_zh:'避風塘內船隻來往頻繁，請於公眾碼頭外側及安全海濱位作釣。', typical_species:['泥鯭','黃腳鱲','烏頭','沙鑽'], toxic_species:['泥鯭','金鼓','奄釘'], nearest_tide_station:'CHK', verified_at:'2027-01-01', sort_order:140 },
    { slug:'butterfly-bay-promenade', name_zh:'屯門蝴蝶灣海濱長廊／碼頭周邊', district:'屯門區', region:'nt_west', spot_type:'promenade', lat:22.3728, lng:113.9606, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'蝴蝶灣公園及泳灘公廁', has_lighting:true, lighting_note:'長廊路燈充足', has_parking:true, parking_note:'蝴蝶灣公園公眾停車場', transport_zh:'輕鐵美樂站／屯門碼頭站步行 5–8 分鐘，或巴士 59M / 59X', supplies_zh:'屯門碼頭海趣坊有超市、便利店、餐廳及附近漁具店', safety_note_zh:'嚴禁於泳灘防鯊網內或游泳區垂釣，請只於非泳區海濱長廊及防波堤外側作釣。', typical_species:['沙鑽','連米','黃腳鱲','釘公'], toxic_species:['泥鯭','金鼓','魔鬼魚'], nearest_tide_station:'CHK', verified_at:'2027-01-01', sort_order:145 },
    { slug:'gold-coast-dolphin-square', name_zh:'黃金海岸海豚廣場海傍', district:'屯門區', region:'nt_west', spot_type:'breakwater', lat:22.3694, lng:113.9936, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'黃金海岸商場洗手間（步行3分鐘）', has_lighting:true, lighting_note:'廣場及長廊燈光充足', has_parking:true, parking_note:'黃金海岸商場時租停車場', transport_zh:'巴士 52X / 53 / K51 / 962 黃金海岸站落車步行 5 分鐘', supplies_zh:'黃金海岸商場有超市、便利店及大量餐廳', safety_note_zh:'切勿走入泳灘或遊艇會私人區域；週末散步人多，拋竿留意安全。', typical_species:['黃腳鱲','泥鯭','沙鑽','黑鱲'], toxic_species:['泥鯭','金鼓','石狗公'], nearest_tide_station:'CHK', verified_at:'2027-01-01', sort_order:150 },
    { slug:'cheung-chau-pier-breakwater', name_zh:'長洲北社海傍／公眾碼頭防波堤', district:'離島區', region:'islands', spot_type:'breakwater', lat:22.2121, lng:114.0279, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'長洲公廁（海傍多處設有）', has_lighting:true, lighting_note:'海傍燈光充足，防波堤較暗', has_parking:false, parking_note:'離島無私家車通道', transport_zh:'中環 5 號碼頭乘渡輪至長洲碼頭步行約 5 分鐘', supplies_zh:'長洲市中心有漁具店、街市、便利店及大量小食店', safety_note_zh:'避開渡輪及漁船航道；防波堤斜坡青苔濕滑，留意潮位上漲。', typical_species:['泥鯭','黃腳鱲','石狗公','池魚'], toxic_species:['泥鯭','石狗公','雞泡','老虎魚'], nearest_tide_station:'CCH', verified_at:'2027-01-01', sort_order:155 },
    { slug:'lamma-yung-shue-wan', name_zh:'南丫島榕樹灣公眾碼頭', district:'離島區', region:'islands', spot_type:'pier', lat:22.2266, lng:114.1112, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'榕樹灣大街公廁（步行2分鐘）', has_lighting:true, lighting_note:'碼頭照明良好', has_parking:false, parking_note:'離島無私家車通道', transport_zh:'中環 4 號碼頭乘渡輪直達榕樹灣碼頭', supplies_zh:'榕樹灣大街有士多、超市及多間餐廳', safety_note_zh:'只於非渡輪泊位之公眾碼頭側邊垂釣，留意尾班船時間。', typical_species:['泥鯭','石狗公','細鱗','黃腳鱲'], toxic_species:['泥鯭','石狗公','石崇'], nearest_tide_station:'LAM', verified_at:'2027-01-01', sort_order:160 },
    { slug:'mui-wo-pier-waterfront', name_zh:'大嶼山梅窩公眾碼頭及銀礦灣海傍', district:'離島區', region:'islands', spot_type:'pier', lat:22.2646, lng:114.0014, radius_m:450, beginner_friendly:true, has_toilet:true, toilet_note:'梅窩碼頭及熟食市場公廁', has_lighting:true, lighting_note:'碼頭及海傍燈光充足', has_parking:false, parking_note:'梅窩屬大嶼山封閉道路區（須持許可證）', transport_zh:'中環 6 號碼頭渡輪直達，或東涌站乘新大嶼山巴士 3M', supplies_zh:'碼頭旁有超市、便利店、餐廳及漁具補給', safety_note_zh:'避開渡輪泊位及銀礦灣泳灘範圍，海傍散步單車較多請留意安全。', typical_species:['沙鑽','黃腳鱲','泥鯭','烏頭'], toxic_species:['泥鯭','金鼓','坑鰜'], nearest_tide_station:'CCH', verified_at:'2027-01-01', sort_order:165 },
    { slug:'ma-wan-pier-waterfront', name_zh:'馬灣公眾碼頭／珀麗灣海濱', district:'荃灣區', region:'nt_west', spot_type:'pier', lat:22.3497, lng:114.0604, radius_m:400, beginner_friendly:true, has_toilet:true, toilet_note:'馬灣公園／珀麗灣商場洗手間', has_lighting:true, lighting_note:'海濱及碼頭燈光充足', has_parking:false, parking_note:'馬灣屬管制區，非居民車輛不可駛入', transport_zh:'青衣／葵芳／荃灣乘巴士 NR330 / NR332 / NR331，或中環2號碼頭渡輪', supplies_zh:'珀麗灣商場有超市、便利店及餐廳', safety_note_zh:'馬灣海峽流速極快、暗流強，切勿落水或走近濕滑護岸，避開泳灘區。', typical_species:['黃腳鱲','黑鱲','石狗公','紅鮋'], toxic_species:['泥鯭','石狗公','雞泡'], nearest_tide_station:'KCQ', verified_at:'2027-01-01', sort_order:170 }
  ];

  let ctx = null;
  let spotsCache = null;
  let spotsCacheAt = 0;
  let fetchingPromise = null;

  let map = null;
  let streetLayer = null;
  let satelliteLayer = null;
  let cartoLayer = null;
  let publicLayerGroup = null;
  let myCatchesLayerGroup = null;
  let tideLayerGroup = null;
  let userDotMarker = null;
  let highlightMarker = null;

  let uiState = {
    viewMode: 'map',     // 'map' | 'list'
    basemap: 'street',   // 'street' | 'satellite'
    showPublic: true,
    showMine: true,
    showTides: false,
    filter: 'all'        // 'all' | 'near' | 'official' | 'beginner' | 'toilet' | 'lighting' | 'parking'
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeSpot(raw) {
    return {
      id: raw.id || raw.slug,
      slug: String(raw.slug || ''),
      name_zh: String(raw.name_zh || ''),
      district: String(raw.district || ''),
      region: String(raw.region || 'hk_island'),
      spot_type: String(raw.spot_type || 'pier'),
      lat: Number(raw.lat),
      lng: Number(raw.lng),
      radius_m: Number(raw.radius_m) || 400,
      beginner_friendly: !!raw.beginner_friendly,
      has_toilet: !!raw.has_toilet,
      toilet_note: String(raw.toilet_note || ''),
      has_lighting: !!raw.has_lighting,
      lighting_note: String(raw.lighting_note || ''),
      has_parking: !!raw.has_parking,
      parking_note: String(raw.parking_note || ''),
      transport_zh: String(raw.transport_zh || ''),
      supplies_zh: String(raw.supplies_zh || ''),
      safety_note_zh: String(raw.safety_note_zh || ''),
      typical_species: Array.isArray(raw.typical_species) ? raw.typical_species : [],
      toxic_species: Array.isArray(raw.toxic_species) ? raw.toxic_species : [],
      nearest_tide_station: String(raw.nearest_tide_station || 'QUB'),
      verified_at: String(raw.verified_at || '2027-01-01'),
      sort_order: Number(raw.sort_order) || 100,
      stats_unlocked: !!raw.stats_unlocked,
      sample_catches: Number(raw.sample_catches) || 0,
      top_species: Array.isArray(raw.top_species) ? raw.top_species : []
    };
  }

  function readLocalCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.spots) && parsed.spots.length && (Date.now() - Number(parsed.at || 0) < CACHE_TTL_MS)) {
        return parsed.spots.map(normalizeSpot);
      }
    } catch (_) {}
    return null;
  }

  function writeLocalCache(spots) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), spots }));
    } catch (_) {}
  }

  async function loadPublicSpots(force = false) {
    if (!force && spotsCache && (Date.now() - spotsCacheAt < CACHE_TTL_MS)) return spotsCache;
    if (!force && fetchingPromise) return fetchingPromise;

    const cached = !force ? readLocalCache() : null;
    if (cached) {
      spotsCache = cached;
      spotsCacheAt = Date.now();
    }

    fetchingPromise = (async () => {
      try {
        if (ctx?.sb) {
          const { data, error } = await ctx.sb.rpc('public_spots_with_stats');
          if (!error && Array.isArray(data) && data.length) {
            spotsCache = data.map(normalizeSpot);
            spotsCacheAt = Date.now();
            writeLocalCache(spotsCache);
            return spotsCache;
          }
        }
      } catch (e) {
        console.warn('[spots-map] RPC fallback to built-in spots:', e?.message || e);
      }
      if (!spotsCache) {
        spotsCache = FALLBACK_SPOTS.map(normalizeSpot);
        spotsCacheAt = Date.now();
      }
      return spotsCache;
    })().finally(() => { fetchingPromise = null; });

    return fetchingPromise;
  }

  function userLoc() {
    return ctx?.getUserLocation?.() || null;
  }

  function distKmToSpot(spot) {
    const loc = userLoc();
    if (!loc || !window.geoLib) return null;
    return window.geoLib.distanceKm(loc.lat, loc.lng, spot.lat, spot.lng);
  }

  function getFilteredSpots(forMap = false) {
    const all = (spotsCache || FALLBACK_SPOTS.map(normalizeSpot)).slice();
    const f = forMap ? 'all' : uiState.filter;
    let out = all.filter(s => {
      if (f === 'hk_island') return s.region === 'hk_island';
      if (f === 'kowloon') return s.region === 'kowloon';
      if (f === 'nt') return s.region === 'nt_east' || s.region === 'nt_west';
      if (f === 'islands') return s.region === 'islands';
      return true;
    });
    if (f === 'near') {
      const loc = userLoc();
      if (loc && window.geoLib) {
        out.sort((a, b) => window.geoLib.distanceKm(loc.lat, loc.lng, a.lat, a.lng) - window.geoLib.distanceKm(loc.lat, loc.lng, b.lat, b.lng));
      }
    } else {
      out.sort((a, b) => (a.sort_order - b.sort_order) || a.name_zh.localeCompare(b.name_zh, 'zh-HK'));
    }
    return out;
  }

  function getMyGpsCatches() {
    const all = typeof ctx?.getMyCatches === 'function' ? ctx.getMyCatches() : [];
    return all.filter(c => c && c.isMine && Number.isFinite(Number(c.latitude)) && Number.isFinite(Number(c.longitude)));
  }

  // 將距離 <= 60 米嘅個人魚獲聚合成一個群組點，避免 20 條魚重疊喺同一座標
  function clusterCatches(catches) {
    const clusters = [];
    for (const c of catches) {
      const lat = Number(c.latitude), lng = Number(c.longitude);
      let found = null;
      for (const cl of clusters) {
        const dKm = window.geoLib ? window.geoLib.distanceKm(cl.lat, cl.lng, lat, lng) : Math.hypot(cl.lat - lat, cl.lng - lng) * 111;
        if (dKm <= 0.06) { found = cl; break; }
      }
      if (found) {
        found.items.push(c);
        found.lat = (found.lat * (found.items.length - 1) + lat) / found.items.length;
        found.lng = (found.lng * (found.items.length - 1) + lng) / found.items.length;
      } else {
        clusters.push({ lat, lng, items: [c] });
      }
    }
    return clusters;
  }

  function buildBasemaps() {
    const key = (typeof localStorage !== 'undefined' && localStorage.getItem('maptiler_key')) || ctx?.maptilerKey || '';
    cartoLayer = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      attribution: '© OpenStreetMap © CARTO',
      subdomains: 'abcd',
      maxZoom: 19
    });
    streetLayer = L.tileLayer(`https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=${key}&language=zh-Hant`, {
      attribution: '© MapTiler © OpenStreetMap',
      maxZoom: 19
    });
    satelliteLayer = L.tileLayer(`https://api.maptiler.com/maps/hybrid/{z}/{x}/{y}.jpg?key=${key}&language=zh-Hant`, {
      attribution: '© MapTiler © OpenStreetMap',
      maxZoom: 19
    });

    let errCount = 0;
    let fellBack = false;
    const onTileErr = () => {
      errCount++;
      if (fellBack || errCount < 5 || !map) return;
      fellBack = true;
      try { map.removeLayer(streetLayer); } catch (_) {}
      try { map.removeLayer(satelliteLayer); } catch (_) {}
      cartoLayer.addTo(map);
      ctx?.toast?.('地圖圖磚暫時繁忙，已切換備用地圖', 4000);
    };
    streetLayer.on('tileerror', onTileErr);
    satelliteLayer.on('tileerror', onTileErr);
  }

  function applyBasemap() {
    if (!map) return;
    [streetLayer, satelliteLayer, cartoLayer].forEach(l => {
      if (l && map.hasLayer(l)) map.removeLayer(l);
    });
    (uiState.basemap === 'satellite' ? satelliteLayer : streetLayer).addTo(map);
    const btn = document.getElementById('smap-basemap-btn');
    if (btn) {
      btn.classList.toggle('is-sat', uiState.basemap === 'satellite');
      btn.textContent = uiState.basemap === 'satellite' ? '街道' : '衛星';
    }
  }

  const SHORT_NAMES = {
    'central-promenade-zone': '中環碼頭',
    'tsuen-wan-park-zone': '荃灣海濱',
    'pak-shek-kok-zone': '白石角',
    'siu-sai-wan-promenade': '小西灣',
    'heng-fa-chuen-promenade': '杏花邨',
    'belcher-bay-promenade': '堅尼地城',
    'cyberport-waterfront': '數碼港',
    'aberdeen-promenade-pier': '香港仔',
    'stanley-blake-pier': '赤柱',
    'kwun-tong-promenade': '觀塘海濱',
    'lei-yue-mun-sam-ka-tsuen': '鯉魚門',
    'kai-tak-runway-park': '啟德跑道',
    'hung-hom-promenade': '紅磡海濱',
    'tst-east-promenade': '尖東海濱',
    'cheung-sha-wan-waterfront': '南昌海濱',
    'sai-kung-public-pier': '西貢碼頭',
    'pak-sha-wan-pier': '白沙灣',
    'po-toi-o-pier': '布袋澳',
    'tko-south-waterfront': '將軍澳南',
    'ma-on-shan-wu-kai-sha': '烏溪沙',
    'tai-mei-tuk-pier': '大美督',
    'ma-liu-shui-pier': '馬料水',
    'tsing-lung-tau-pier': '青龍頭',
    'sam-shing-pier': '三聖墟',
    'butterfly-bay-promenade': '蝴蝶灣',
    'gold-coast-dolphin-square': '黃金海岸',
    'cheung-chau-pier-breakwater': '長洲',
    'lamma-yung-shue-wan': '南丫島',
    'mui-wo-pier-waterfront': '梅窩',
    'ma-wan-pier-waterfront': '馬灣'
  };

  function shortSpotLabel(spot) {
    if (SHORT_NAMES[spot.slug]) return SHORT_NAMES[spot.slug];
    return String(spot.name_zh || '')
      .replace(/（.*?）|\(.*?\)/g, '')
      .split(/[／/]/)[0]
      .replace(/(海濱長廊|海濱花園|海濱公園|公眾碼頭|釣魚區|海傍|周邊|及防波堤|防波堤|碼頭)/g, '')
      .trim()
      .slice(0, 4) || String(spot.name_zh || '').slice(0, 4);
  }

  function clusterPublicSpots(spots) {
    if (!map) return spots.map(s => ({ lat: s.lat, lng: s.lng, spots: [s] }));
    const z = map.getZoom();
    // 拉近到 zoom >= 13 時全部獨立展開顯示簡稱
    if (z >= 13) return spots.map(s => ({ lat: s.lat, lng: s.lng, spots: [s] }));
    const radiusPx = z <= 10 ? 64 : (z <= 11 ? 52 : 38);
    // 官方釣魚區優先做分組主名
    const ordered = spots.slice().sort((a, b) => {
      const ao = a.spot_type === 'official_zone' ? 0 : 1;
      const bo = b.spot_type === 'official_zone' ? 0 : 1;
      return ao - bo || (a.sort_order - b.sort_order);
    });
    const clusters = [];
    for (const s of ordered) {
      const pt = map.project([s.lat, s.lng], z);
      let target = null;
      for (const cl of clusters) {
        if (Math.hypot(cl.px - pt.x, cl.py - pt.y) <= radiusPx) {
          target = cl;
          break;
        }
      }
      if (target) {
        const n = target.spots.length;
        target.spots.push(s);
        target.lat = (target.lat * n + s.lat) / (n + 1);
        target.lng = (target.lng * n + s.lng) / (n + 1);
        const np = map.project([target.lat, target.lng], z);
        target.px = np.x;
        target.py = np.y;
      } else {
        clusters.push({ lat: s.lat, lng: s.lng, px: pt.x, py: pt.y, spots: [s] });
      }
    }
    return clusters;
  }

  function paintPublicMarkers() {
    if (!map || !publicLayerGroup) return;
    publicLayerGroup.clearLayers();
    if (!uiState.showPublic) return;

    const spots = getFilteredSpots(true);
    const groups = clusterPublicSpots(spots);
    groups.forEach(group => {
      if (group.spots.length === 1) {
        const spot = group.spots[0];
        const tm = TYPE_META[spot.spot_type] || TYPE_META.pier;
        const isOff = spot.spot_type === 'official_zone';
        const label = shortSpotLabel(spot);
        const iconHtml = `<div class="smap-pin ${tm.cls}${spot.stats_unlocked ? ' has-top3' : ''}">
          <span class="smap-pin-badge">${isOff ? '★' : '●'}</span>
          <span class="smap-pin-lbl">${esc(label)}</span>
        </div>`;
        const icon = L.divIcon({
          className: 'smap-pin-wrap',
          html: iconHtml,
          iconSize: null
        });
        const marker = L.marker([spot.lat, spot.lng], { icon, zIndexOffset: isOff ? 300 : 150 });
        marker.on('click', () => openSpotDetail(spot));
        marker.addTo(publicLayerGroup);
      } else {
        const anchor = group.spots[0];
        const hasOfficial = group.spots.some(s => s.spot_type === 'official_zone');
        const label = shortSpotLabel(anchor);
        const extra = group.spots.length - 1;
        const iconHtml = `<div class="smap-pin smap-spot-cluster${hasOfficial ? ' is-official' : ''}">
          <span class="smap-pin-lbl">${esc(label)}</span>
          <span class="smap-cluster-cnt">+${extra}</span>
        </div>`;
        const icon = L.divIcon({
          className: 'smap-pin-wrap',
          html: iconHtml,
          iconSize: null
        });
        const marker = L.marker([group.lat, group.lng], { icon, zIndexOffset: hasOfficial ? 340 : 210 });
        marker.on('click', () => {
          const bounds = L.latLngBounds(group.spots.map(s => [s.lat, s.lng]));
          const nextZoom = Math.min(14, Math.max((map.getZoom() || 11) + 2, 13));
          map.fitBounds(bounds.pad(0.45), { maxZoom: nextZoom, animate: true, duration: 0.45 });
        });
        marker.addTo(publicLayerGroup);
      }
    });
  }

  function paintMyCatchMarkers() {
    if (!map || !myCatchesLayerGroup) return;
    myCatchesLayerGroup.clearLayers();
    if (!uiState.showMine) return;

    const clusters = clusterCatches(getMyGpsCatches());
    clusters.forEach(cl => {
      const n = cl.items.length;
      const latest = cl.items.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
      let marker;
      if (n > 1) {
        const icon = L.divIcon({
          className: 'smap-cluster-wrap',
          html: `<div class="smap-catch-cluster">${n}</div>`,
          iconSize: [30, 30],
          iconAnchor: [15, 15]
        });
        marker = L.marker([cl.lat, cl.lng], { icon, zIndexOffset: 220 });
      } else {
        marker = L.circleMarker([cl.lat, cl.lng], {
          radius: 9,
          fillColor: '#f97316',
          color: '#fff',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9
        });
      }

      const speciesCount = new Map();
      cl.items.forEach(c => {
        const sp = c.species || '未知';
        speciesCount.set(sp, (speciesCount.get(sp) || 0) + 1);
      });
      const topList = [...speciesCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
        .map(([sp, cnt]) => `${esc(sp)} ×${cnt}`).join('、');

      const popupHtml = `<div class="map-popup-title">${n > 1 ? `我的魚獲（此點 ${n} 條）` : esc(latest.species)}</div>`
        + `<div class="map-popup-meta">${esc(latest.spot || '自訂釣點')}<br>${topList}<br>最近：${esc(latest.date || '—')}</div>`
        + (latest.spot ? `<button type="button" class="map-popup-share" data-s="${esc(latest.spot)}" onclick="openSpotShare(this.dataset.s)">分享此釣點</button>` : '');
      marker.bindPopup(popupHtml);
      marker.addTo(myCatchesLayerGroup);
    });
  }

  function paintTideMarkers() {
    if (!map || !tideLayerGroup) return;
    tideLayerGroup.clearLayers();
    if (!uiState.showTides || !window.tidesLib) return;

    const stations = window.tidesLib.getAllStations();
    const now = window.tidesLib.now ? window.tidesLib.now() : Date.now();
    stations.forEach(st => {
      const t = window.tidesLib.getCurrentTide(st.code, now);
      const h = t.height != null ? t.height.toFixed(2) + 'm' : '—';
      const trendCls = t.trend === 'rising' ? 'is-rising' : t.trend === 'falling' ? 'is-falling' : 'is-flat';
      const arrowSvg = t.trend === 'rising'
        ? '<svg class="smap-tide-arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 9.5L9.5 2.5M9.5 2.5H4.5M9.5 2.5V7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : t.trend === 'falling'
          ? '<svg class="smap-tide-arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 2.5L9.5 9.5M9.5 9.5H4.5M9.5 9.5V4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : '<svg class="smap-tide-arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 6h8M7 3.5L9.5 6 7 8.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      const radarSvg = '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M4.2 11.2a6.4 6.4 0 0 0 9.1 0l-9.1-9.1a6.4 6.4 0 0 0 0 9.1Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8.8 6.6l3.4-3.4M12.6 2.8a4.2 4.2 0 0 1 4.6 4.6M13.2 5.4a2.1 2.1 0 0 1 1.4 1.4M6.8 13.4l-2 3.8h5.2l-1.6-3.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      const iconHtml = `<div class="smap-tide-pill ${trendCls}" title="${esc(st.name_zh)}潮汐站">
        <span class="smap-tide-icon" aria-hidden="true">${radarSvg}</span>
        <span class="smap-tide-meta">
          <span class="smap-tide-name">${esc(st.name_zh)}</span>
          <span class="smap-tide-val">${esc(h)}${arrowSvg}</span>
        </span>
      </div>`;
      const icon = L.divIcon({
        className: 'smap-tide-wrap',
        html: iconHtml,
        iconSize: null
      });
      const marker = L.marker([st.lat, st.lng], { icon, zIndexOffset: 60 });
      if (typeof window.buildTideStationPopup === 'function') {
        marker.bindPopup(() => window.buildTideStationPopup(st.code), { maxWidth: 300 });
      }
      marker._stationCode = st.code;
      marker.addTo(tideLayerGroup);
    });
  }

  function paintUserDot() {
    if (!map) return;
    const loc = userLoc();
    if (!loc) return;
    if (userDotMarker) {
      try { map.removeLayer(userDotMarker); } catch (_) {}
    }
    userDotMarker = L.circleMarker([loc.lat, loc.lng], {
      radius: 7,
      fillColor: '#0284c7',
      color: '#fff',
      weight: 2.5,
      opacity: 1,
      fillOpacity: 1
    }).bindTooltip('我的位置').addTo(map);
  }

  function openExternalNav(spot) {
    window.trackEntryClick?.('map_spot_nav');
    const lat = spot.lat.toFixed(6);
    const lng = spot.lng.toFixed(6);
    const cap = window.Capacitor;
    const isNativeIOS = (cap?.isNativePlatform?.() && cap?.getPlatform?.() === 'ios');
    const isIOS = isNativeIOS || /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    if (isNativeIOS) {
      // 原生 iOS 直接呼叫 maps:// 並帶 saddr=Current Location + daddr（不帶會覆蓋導航模式嘅 q=）
      window.location.href = `maps://?saddr=Current%20Location&daddr=${lat},${lng}`;
      return;
    }
    const url = isIOS
      ? `https://maps.apple.com/?saddr=Current%20Location&daddr=${lat},${lng}`
      : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    try {
      const browser = cap?.Plugins?.Browser;
      if (cap?.isNativePlatform?.() && browser?.open) {
        browser.open({ url }).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
        return;
      }
    } catch (_) {}
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function getDetailDialog() {
    let dlg = document.getElementById('spot-detail-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'spot-detail-dialog';
      dlg.className = 'ui-glass-card com-dialog smap-detail-dialog';
      dlg.setAttribute('aria-label', '釣點詳情');
      dlg.addEventListener('click', e => {
        if (e.target === dlg) dlg.close();
      });
      document.body.appendChild(dlg);
    }
    return dlg;
  }

  function openSpotDetail(spot) {
    window.trackEntryClick?.('map_public_spot_open');
    const dlg = getDetailDialog();

    // 即時潮汐摘要
    let tideHtml = '<span>潮汐資料載入中</span>';
    const stCode = spot.nearest_tide_station || 'QUB';
    if (window.tidesLib) {
      const meta = window.tidesLib.getStationMeta(stCode);
      const now = window.tidesLib.now ? window.tidesLib.now() : Date.now();
      const cur = window.tidesLib.getCurrentTide(stCode, now);
      const h = cur.height != null ? cur.height.toFixed(2) + 'm' : '—';
      const trend = cur.trend === 'rising' ? '↗ 漲中' : cur.trend === 'falling' ? '↘ 退中' : '→ 平';
      const nextH = cur.nextHigh ? `高潮 ${window.tidesLib.formatTime(cur.nextHigh.ms)}` : '';
      const nextL = cur.nextLow ? `低潮 ${window.tidesLib.formatTime(cur.nextLow.ms)}` : '';
      tideHtml = `<strong>${esc(meta?.name_zh || stCode)} ${h} ${trend}</strong><span>${esc([nextH, nextL].filter(Boolean).join(' · '))}</span>`;
    }

    // 魚種情報：實釣 Top 3 vs 參考目標魚
    let speciesBlock = '';
    if (spot.stats_unlocked && spot.top_species.length) {
      speciesBlock = `<div class="smap-sec">
        <div class="smap-sec-head">
          <h3>釣港實釣 Top 3</h3>
          <span class="smap-sec-note">基於 ${spot.sample_catches} 條匿名實釣紀錄</span>
        </div>
        <div class="smap-top3-list">
          ${spot.top_species.map((item, idx) => `
            <button type="button" class="smap-top3-row" data-smap-fish="${esc(item.species)}">
              <span class="smap-top3-rank">#${idx + 1}</span>
              <span class="smap-top3-name">${esc(item.species)}</span>
              <span class="smap-top3-bar"><i style="width:${Math.max(10, Math.min(100, Number(item.share_pct) || 0))}%"></i></span>
              <span class="smap-top3-pct">${Number(item.share_pct) || 0}%</span>
            </button>`).join('')}
        </div>
      </div>`;
    } else if (spot.typical_species.length) {
      speciesBlock = `<div class="smap-sec">
        <div class="smap-sec-head">
          <h3>常見目標魚（參考）</h3>
        </div>
        <div class="smap-chip-row">
          ${spot.typical_species.map(sp => `<button type="button" class="smap-fish-chip" data-smap-fish="${esc(sp)}">${esc(sp)} ›</button>`).join('')}
        </div>
      </div>`;
    }

    const toxicBlock = spot.toxic_species.length
      ? `<div class="smap-sec smap-toxic-sec">
          <h3 class="smap-toxic-heading">⚠️ 注意毒魚</h3>
          <div class="smap-chip-row">
            ${spot.toxic_species.map(sp => `<button type="button" class="smap-toxic-chip" data-smap-fish="${esc(sp)}">${esc(sp)} ›</button>`).join('')}
          </div>
        </div>`
      : '';

    const facItems = [
      ['交通', spot.transport_zh || '請以導航查詢實時路線'],
      ['廁所', spot.has_toilet ? (spot.toilet_note || '現場或附近設有公廁') : (spot.toilet_note || '附近暫無公廁')],
      ['照明', spot.has_lighting ? (spot.lighting_note || '設有夜間路燈') : (spot.lighting_note || '夜間偏暗，建議自備頭燈')],
      ['泊車', spot.has_parking ? (spot.parking_note || '附近有停車場／車位') : (spot.parking_note || '車位較少或不設私家車位')],
      ['補給', spot.supplies_zh || '建議出發前自備飲用水及魚餌']
    ];

    dlg.innerHTML = `<div class="smap-detail-sheet">
      <div class="smap-detail-head">
        <h2>${esc(spot.name_zh)}</h2>
        <button type="button" class="ai-col-close" data-smap-close aria-label="關閉">關閉</button>
      </div>

      <div class="smap-detail-tabs" role="tablist" aria-label="釣點詳情分類">
        <button type="button" role="tab" class="smap-detail-tab active" data-smap-tab="fishing" aria-selected="true">釣況與魚種</button>
        <button type="button" role="tab" class="smap-detail-tab" data-smap-tab="facilities" aria-selected="false">交通與設施</button>
      </div>

      <div class="smap-detail-panels">
        <div class="smap-detail-panel" data-smap-panel="fishing" aria-hidden="false">
          <div class="smap-live-strip">
            <div class="smap-live-cell">
              <span class="smap-live-k">即時潮汐</span>
              <div class="smap-live-v">${tideHtml}</div>
            </div>
            <div class="smap-live-cell" id="smap-live-weather">
              <span class="smap-live-k">現場天氣</span>
              <div class="smap-live-v"><strong>載入中…</strong><span>—</span></div>
            </div>
          </div>

          ${speciesBlock}
          ${toxicBlock}

          ${spot.safety_note_zh ? `<div class="smap-safety-box"><strong>現場規則與安全提示</strong><p>${esc(spot.safety_note_zh)}</p></div>` : ''}

          <div class="smap-detail-meta">
            <span>最後核實：${esc(spot.verified_at)}</span>
            <button type="button" class="smap-report-btn" data-smap-report>回報現場變動（圍封／禁釣／設施）›</button>
          </div>
        </div>

        <div class="smap-detail-panel" data-smap-panel="facilities" aria-hidden="true" hidden>
          <dl class="smap-fac-grid">
            ${facItems.map(([k, v]) => `<div class="smap-fac-row"><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}
          </dl>
        </div>
      </div>

      <div class="smap-detail-actions">
        <button type="button" class="btn btn-outline" data-smap-nav>一鍵導航</button>
        <button type="button" class="btn btn-primary" data-smap-trip>在此位置開啟行程</button>
      </div>
    </div>`;

    dlg.querySelector('[data-smap-close]').onclick = () => dlg.close();
    dlg.querySelectorAll('[data-smap-tab]').forEach(tab => {
      tab.onclick = () => {
        const target = tab.dataset.smapTab;
        dlg.querySelectorAll('[data-smap-tab]').forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        dlg.querySelectorAll('[data-smap-panel]').forEach(p => {
          const isHidden = p.dataset.smapPanel !== target;
          p.hidden = isHidden;
          p.setAttribute('aria-hidden', String(isHidden));
        });
      };
    });
    dlg.querySelector('[data-smap-nav]').onclick = () => openExternalNav(spot);
    dlg.querySelector('[data-smap-trip]').onclick = () => {
      window.trackEntryClick?.('map_spot_start_trip');
      dlg.close();
      ctx?.startTripAtPublicSpot?.(spot);
    };
    dlg.querySelector('[data-smap-report]').onclick = () => {
      dlg.close();
      ctx?.reportSpotIssue?.(spot);
    };
    dlg.querySelectorAll('[data-smap-fish]').forEach(btn => {
      btn.onclick = () => {
        const sp = btn.dataset.smapFish;
        if (sp) ctx?.openFishAtlas?.(sp);
      };
    });

    if (!dlg.open) dlg.showModal();

    // 非同步補上該公點座標嘅即時天氣（用現有 weatherLib）
    if (window.weatherLib?.fetchWeather) {
      window.weatherLib.fetchWeather(spot.lat, spot.lng).then(w => {
        const cell = dlg.querySelector('#smap-live-weather .smap-live-v');
        if (!cell || !dlg.open) return;
        const now = w?.now;
        const temp = Number.isFinite(now?.temp) ? now.temp.toFixed(1) + '°C' : '—';
        const wind = Number.isFinite(now?.windSpeed) ? window.weatherLib.beaufortLevel(now.windSpeed) : null;
        const cond = Number.isFinite(now?.weatherCode) ? window.weatherLib.weatherCodeInfo(now.weatherCode).label : '';
        cell.innerHTML = `<strong>${esc(temp)} ${esc(cond)}</strong><span>${wind ? `風速 ${now.windSpeed.toFixed(0)} km/h (${wind.level}級)` : '—'}</span>`;
      }).catch(() => {});
    }
  }

  function renderListPanel(container) {
    const spots = getFilteredSpots();
    if (!spots.length) {
      container.innerHTML = '<div class="smap-list-empty">暫時冇符合條件嘅公開釣點，試下切換其他篩選。</div>';
      return;
    }
    container.innerHTML = spots.map(s => {
      const tm = TYPE_META[s.spot_type] || TYPE_META.pier;
      const dKm = distKmToSpot(s);
      const distStr = dKm != null && window.geoLib ? window.geoLib.formatDistance(dKm) : '';
      const speciesSummary = s.stats_unlocked && s.top_species.length
        ? '實釣魚類：' + s.top_species.map(x => x.species).join('、')
        : '常見魚類：' + s.typical_species.slice(0, 3).join('、');
      return `<button type="button" class="ui-glass-card smap-list-card" data-spot-slug="${esc(s.slug)}">
        <div class="smap-list-top">
          <span class="smap-type-pill ${tm.cls}">${esc(tm.short)}</span>
          <strong>${esc(s.name_zh)}</strong>
          ${distStr ? `<span class="smap-list-dist">${esc(distStr)}</span>` : ''}
        </div>
        <div class="smap-list-tags">
          <span>${esc(REGION_LABELS[s.region] || '')}·${esc(s.district)}</span>
          ${s.beginner_friendly ? '<span>新手友善</span>' : ''}
          ${s.has_toilet ? '<span>有廁所</span>' : ''}
          ${s.has_lighting ? '<span>有夜燈</span>' : ''}
          ${s.has_parking ? '<span>有泊車</span>' : ''}
        </div>
        <div class="smap-list-fish">${esc(speciesSummary)}</div>
      </button>`;
    }).join('');

    container.querySelectorAll('[data-spot-slug]').forEach(btn => {
      btn.onclick = () => {
        const spot = spots.find(x => x.slug === btn.dataset.spotSlug);
        if (spot) openSpotDetail(spot);
      };
    });
  }

  function refreshAllViews() {
    paintPublicMarkers();
    paintMyCatchMarkers();
    paintTideMarkers();
    paintUserDot();
    const listWrap = document.getElementById('smap-list-wrap');
    if (listWrap && !listWrap.hidden) renderListPanel(listWrap);
    const pubBtn = document.getElementById('smap-public-layer-btn');
    if (pubBtn) pubBtn.textContent = `公開釣點 (${getFilteredSpots(true).length})`;
  }

  let resizeBound = false;
  function fitMapBoxHeight() {
    const box = document.getElementById('smap-map-box');
    if (!box || box.hidden) return;
    const rect = box.getBoundingClientRect();
    if (!rect || rect.height === 0 && rect.top === 0) return;
    const nav = document.getElementById('bottom-nav');
    const navTop = nav ? nav.getBoundingClientRect().top : 0;
    const bottomLimit = navTop > 200 ? navTop - 10 : window.innerHeight - 92;
    const avail = Math.floor(bottomLimit - rect.top);
    if (avail >= 260 && avail <= window.innerHeight) {
      box.style.height = avail + 'px';
    }
  }

  function initLeafletMap(focusStationCode = null) {
    const canvas = document.getElementById('map-canvas');
    if (!canvas || typeof L === 'undefined') return;
    if (!resizeBound && typeof window !== 'undefined') {
      resizeBound = true;
      window.addEventListener('resize', () => {
        fitMapBoxHeight();
        try { map?.invalidateSize(); } catch (_) {}
      });
    }
    if (map) { try { map.remove(); } catch (_) {} map = null; }

    buildBasemaps();
    const loc = userLoc();
    const center = loc ? [loc.lat, loc.lng] : [22.3193, 114.1694];
    const zoom = loc ? 12 : 11;

    fitMapBoxHeight();
    map = L.map('map-canvas', { zoomControl: false }).setView(center, zoom);
    window._spotsLeafletMap = map;
    applyBasemap();
    setTimeout(() => { fitMapBoxHeight(); try { map?.invalidateSize(); } catch (_) {} }, 120);

    publicLayerGroup = L.layerGroup().addTo(map);
    myCatchesLayerGroup = L.layerGroup().addTo(map);
    tideLayerGroup = L.layerGroup().addTo(map);

    map.on('zoomend', () => paintPublicMarkers());
    refreshAllViews();

    if (focusStationCode && window.tidesLib) {
      const meta = window.tidesLib.getStationMeta(focusStationCode);
      if (meta) {
        uiState.showTides = true;
        const tideBtn = document.querySelector('[data-smap-layer="tides"]');
        if (tideBtn) { tideBtn.classList.add('active'); tideBtn.setAttribute('aria-pressed', 'true'); }
        paintTideMarkers();
        map.flyTo([meta.lat, meta.lng], 13, { duration: 0.7 });
        if (highlightMarker) { try { map.removeLayer(highlightMarker); } catch (_) {} }
        const hIcon = L.divIcon({
          className: 'station-highlight-marker',
          html: '<div class="station-highlight-pulse"></div><div class="station-highlight-pin">定位</div>',
          iconSize: [40, 40],
          iconAnchor: [20, 20]
        });
        highlightMarker = L.marker([meta.lat, meta.lng], { icon: hIcon, zIndexOffset: 1000 }).addTo(map);
      }
    }
  }

  function openSpotBySlug(slug) {
    const list = spotsCache || FALLBACK_SPOTS.map(normalizeSpot);
    const spot = list.find(s => s.slug === slug);
    if (spot) openSpotDetail(spot);
  }

  function renderPulseInto(pulseWrap) {
    if (!pulseWrap) return;
    if (window.fishingPulseLib?.renderPulsePanel) {
      window.fishingPulseLib.renderPulsePanel(pulseWrap, {
        getSpots: () => loadPublicSpots(false),
        openSpotBySlug,
        openFishAtlas: (sp) => ctx?.openFishAtlas?.(sp),
        openWeather: () => ctx?.openWeather?.()
      });
    } else {
      pulseWrap.innerHTML = '<div class="pulse-loading ui-glass-card">今日釣況載入中…</div>';
    }
  }

  function destroyLeafletMap() {
    if (map) {
      try { map.remove(); } catch (_) {}
    }
    map = null;
    window._spotsLeafletMap = null;
    publicLayerGroup = null;
    myCatchesLayerGroup = null;
    tideLayerGroup = null;
    userDotMarker = null;
    highlightMarker = null;
  }

  function render(view, options = {}) {
    if (!view) return;
    destroyLeafletMap();
    if (options.viewMode && ['map', 'list', 'pulse'].includes(options.viewMode)) {
      uiState.viewMode = options.viewMode;
    }
    const myGpsCount = getMyGpsCatches().length;
    const listFilters = [
      ['all', '全部'],
      ['near', '近我'],
      ['hk_island', '港島'],
      ['kowloon', '九龍'],
      ['nt', '新界'],
      ['islands', '離島']
    ];
    if (!listFilters.some(([k]) => k === uiState.filter)) uiState.filter = 'all';

    const mode = uiState.viewMode;

    view.innerHTML = `<div class="smap-shell">
      <div class="smap-topbar ui-glass-card">
        <div class="smap-view-tabs" role="tablist" aria-label="釣點分頁">
          <button type="button" role="tab" class="smap-view-tab${mode === 'map' ? ' active' : ''}" data-smap-view="map" aria-selected="${mode === 'map'}">地圖</button>
          <button type="button" role="tab" class="smap-view-tab${mode === 'list' ? ' active' : ''}" data-smap-view="list" aria-selected="${mode === 'list'}">清單</button>
          <button type="button" role="tab" class="smap-view-tab${mode === 'pulse' ? ' active' : ''}" data-smap-view="pulse" aria-selected="${mode === 'pulse'}">今日釣況</button>
        </div>
        <div class="smap-layers-row" id="smap-layers-row"${mode !== 'map' ? ' hidden' : ''}>
          <button type="button" class="smap-layer-pill${uiState.showPublic ? ' active' : ''}" data-smap-layer="public" id="smap-public-layer-btn" aria-pressed="${uiState.showPublic}">公開釣點 (${getFilteredSpots(true).length})</button>
          <button type="button" class="smap-layer-pill${uiState.showMine ? ' active' : ''}" data-smap-layer="mine" aria-pressed="${uiState.showMine}">我的魚獲${myGpsCount ? ` (${myGpsCount})` : ''}</button>
          <button type="button" class="smap-layer-pill${uiState.showTides ? ' active' : ''}" data-smap-layer="tides" aria-pressed="${uiState.showTides}">潮汐站</button>
        </div>
        <div class="smap-filter-strip" id="smap-filter-row" role="group" aria-label="篩選公開釣點地區"${mode !== 'list' ? ' hidden' : ''}>
          ${listFilters.map(([k, lbl]) => `<button type="button" class="smap-filter-chip${uiState.filter === k ? ' active' : ''}" data-smap-filter="${k}">${lbl}</button>`).join('')}
        </div>
      </div>

      <div class="smap-stage${mode !== 'map' ? ' is-list' : ''}">
        <div class="map-container smap-map-box" id="smap-map-box"${mode !== 'map' ? ' hidden' : ''}>
          <div id="map-canvas"></div>
          <div class="smap-fab-stack">
            <button type="button" class="smap-fab" id="smap-basemap-btn" title="切換街道／衛星底圖">${uiState.basemap === 'satellite' ? '街道' : '衛星'}</button>
            <button type="button" class="smap-fab" id="smap-locate-btn" title="回到我的位置" aria-label="回到我的位置">◎</button>
            <button type="button" class="smap-fab" id="smap-zoom-in" aria-label="放大">＋</button>
            <button type="button" class="smap-fab" id="smap-zoom-out" aria-label="縮小">－</button>
          </div>
          ${myGpsCount ? `<button type="button" class="smap-share-pill" onclick="openSpotShare()">分享我的釣點</button>` : ''}
        </div>
        <div class="smap-list-wrap" id="smap-list-wrap"${mode !== 'list' ? ' hidden' : ''}></div>
        <div class="smap-pulse-wrap" id="smap-pulse-wrap"${mode !== 'pulse' ? ' hidden' : ''}></div>
      </div>
    </div>`;

    view.querySelectorAll('[data-smap-layer]').forEach(btn => {
      btn.onclick = () => {
        const k = btn.dataset.smapLayer;
        if (k === 'public') uiState.showPublic = !uiState.showPublic;
        else if (k === 'mine') {
          if (!ctx?.getUser?.()) { ctx?.toast?.('登入並記錄帶 GPS 嘅魚獲後，就會顯示你嘅私人足跡'); return; }
          uiState.showMine = !uiState.showMine;
        } else if (k === 'tides') uiState.showTides = !uiState.showTides;
        const on = k === 'public' ? uiState.showPublic : k === 'mine' ? uiState.showMine : uiState.showTides;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
        refreshAllViews();
      };
    });

    view.querySelectorAll('[data-smap-filter]').forEach(btn => {
      btn.onclick = async () => {
        uiState.filter = btn.dataset.smapFilter;
        view.querySelectorAll('[data-smap-filter]').forEach(b => b.classList.toggle('active', b === btn));
        if (uiState.filter === 'near' && !userLoc() && typeof ctx?.requestLocation === 'function') {
          await ctx.requestLocation(true);
        }
        renderListPanel(view.querySelector('#smap-list-wrap'));
      };
    });

    view.querySelectorAll('[data-smap-view]').forEach(tab => {
      tab.onclick = () => {
        const next = tab.dataset.smapView;
        if (!['map', 'list', 'pulse'].includes(next)) return;
        uiState.viewMode = next;
        view.querySelectorAll('[data-smap-view]').forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        view.querySelector('#smap-layers-row').hidden = next !== 'map';
        view.querySelector('#smap-filter-row').hidden = next !== 'list';
        view.querySelector('.smap-stage').classList.toggle('is-list', next !== 'map');
        view.querySelector('#smap-map-box').hidden = next !== 'map';
        const listWrap = view.querySelector('#smap-list-wrap');
        const pulseWrap = view.querySelector('#smap-pulse-wrap');
        listWrap.hidden = next !== 'list';
        pulseWrap.hidden = next !== 'pulse';
        if (next === 'list') {
          renderListPanel(listWrap);
        } else if (next === 'pulse') {
          renderPulseInto(pulseWrap);
        } else {
          setTimeout(() => {
            fitMapBoxHeight();
            const canvas = document.getElementById('map-canvas');
            if (!map || !canvas || map.getContainer() !== canvas) initLeafletMap();
            else map.invalidateSize();
          }, 40);
        }
      };
    });

    view.querySelector('#smap-basemap-btn').onclick = () => {
      uiState.basemap = uiState.basemap === 'street' ? 'satellite' : 'street';
      applyBasemap();
    };
    view.querySelector('#smap-locate-btn').onclick = async () => {
      if (typeof ctx?.requestLocation === 'function') {
        await ctx.requestLocation(true);
      }
      const loc = userLoc();
      if (loc && map) {
        paintUserDot();
        map.flyTo([loc.lat, loc.lng], 13, { duration: 0.7 });
      } else {
        ctx?.toast?.('未能取得定位，請檢查定位權限');
      }
    };
    view.querySelector('#smap-zoom-in').onclick = () => map?.zoomIn();
    view.querySelector('#smap-zoom-out').onclick = () => map?.zoomOut();

    if (mode === 'list') {
      renderListPanel(view.querySelector('#smap-list-wrap'));
    } else if (mode === 'pulse') {
      renderPulseInto(view.querySelector('#smap-pulse-wrap'));
    } else {
      setTimeout(() => {
        if (document.getElementById('view-map')?.classList.contains('active')) {
          initLeafletMap(options.focusStationCode || null);
        }
      }, 40);
    }

    // 背景載入 Supabase 即時公開公點＋實釣 Top 3，完成後自動刷新
    loadPublicSpots(false).then(() => {
      if (document.getElementById('view-map')?.classList.contains('active')) {
        refreshAllViews();
      }
    });
  }

  window.spotsMapLib = {
    init(options) { ctx = options || null; },
    render,
    setViewMode(mode) {
      if (['map', 'list', 'pulse'].includes(mode)) uiState.viewMode = mode;
    },
    openSpotBySlug,
    focusStation(code) {
      uiState.viewMode = 'map';
      const view = document.getElementById('view-map');
      render(view, { focusStationCode: code });
    },
    onUserLocationUpdated() {
      if (document.getElementById('view-map')?.classList.contains('active')) {
        refreshAllViews();
      }
    },
    getFallbackSpots() { return FALLBACK_SPOTS.map(normalizeSpot); },
    getMap() { return map; }
  };
})();
