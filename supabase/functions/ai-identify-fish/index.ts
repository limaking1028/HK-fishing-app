// ============================================================
// Supabase Edge Function: ai-identify-fish
// ============================================================
// 功能：記錄魚獲實時 AI 認魚（Beta），使用 Gemini 3.5 Flash-Lite
//       比對釣港 61 種香港常見魚類清單，附毒魚／食安安全二次校驗。
//
// 安全與成本控制：
//   1. 驗證 Supabase Auth JWT（必須登入）
//   2. 伺服器端原子檢查個人每日額度（5 次＋合規解鎖 +2）與全站安全熔斷（預設 250 次／日）
//   3. 圖片大小上限 1.5MB（前端已壓縮 1024px 並去 GPS EXIF）
//   4. Gemini Interactions API 設 store: false + thinking_level: 'minimal'
//   5. 上游 API 故障時自動標記 error 退回額度，不白扣用戶次數
//
// 部署：
//   supabase functions deploy ai-identify-fish --no-verify-jwt
//   supabase secrets set GEMINI_API_KEY=你的_Google_AI_Studio_Paid_Key
//
// 環境變數：
//   - GEMINI_API_KEY             Google AI Studio Paid Tier API Key（必設）
//   - SUPABASE_URL               （由 Supabase 自動注入）
//   - SUPABASE_SERVICE_ROLE_KEY  （由 Supabase 自動注入）
// ============================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') || '';
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1/interactions';

const MAX_IMAGE_BASE64_LEN = 2_100_000; // ~1.5MB binary
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/webp', 'image/png']);
const GEMINI_TIMEOUT_MS = 20_000;

const sbAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

// 釣港內建 61 種香港常見魚類（同步自 index.html FISH_SPECIES）
interface CatalogFish {
  name: string;
  sci: string;
  hazard?: 'toxic' | 'food';
  hazardLabel?: string;
  hazardAdvice?: string;
  source?: string;
}

const HK_FISH_CATALOG: CatalogFish[] = [
  { name: '泥鯭', sci: 'Siganus fuscescens', hazard: 'toxic', hazardLabel: '背鰭毒棘', hazardAdvice: '背鰭、腹鰭及臀鰭均具毒棘，刺傷會劇痛；請勿徒手緊握，建議用夾魚鉗或厚布處理。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '石狗公', sci: 'Sebastiscus marmoratus', hazard: 'toxic', hazardLabel: '背鰭毒棘', hazardAdvice: '背鰭硬棘及鰓蓋刺帶弱毒，刺傷會腫痛；摘鉤時請小心避開背鰭並使用夾魚鉗。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '釘公', sci: 'Terapon jarbua' },
  { name: '黃腳鱲', sci: 'Acanthopagrus latus' },
  { name: '雞泡', sci: 'Tetraodontidae', hazard: 'food', hazardLabel: '河豚毒素（不可食用）', hazardAdvice: '切勿食用。河豚毒素極耐熱，烹煮無法去除，進食可致命。', source: 'https://www.cfs.gov.hk/tc_chi/faq/faq_17.html' },
  { name: '沙鯭', sci: 'Monacanthidae' },
  { name: '黑鱲', sci: 'Acanthopagrus schlegelii' },
  { name: '三鬚', sci: 'Mullidae' },
  { name: '梳羅', sci: 'Apogonidae' },
  { name: '牛鰍', sci: 'Platycephalus indicus' },
  { name: '油蠟', sci: 'Parapercis / local reef fish' },
  { name: '紅衫魚', sci: 'Nemipterus virgatus' },
  { name: '盲鰽', sci: 'Lates calcarifer' },
  { name: '金鼓', sci: 'Scatophagus argus', hazard: 'toxic', hazardLabel: '背鰭毒棘', hazardAdvice: '背鰭硬棘具毒，刺傷會劇痛發炎；摘鉤請用夾魚鉗固定。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '烏頭', sci: 'Mugil cephalus' },
  { name: '沙鑽', sci: 'Sillago japonica' },
  { name: '沙巴龍躉', sci: 'Epinephelus fuscoguttatus x Epinephelus lanceolatus' },
  { name: '赤鱲', sci: 'Pagrus major' },
  { name: '火點', sci: 'Lutjanus russellii' },
  { name: '牙點', sci: 'Lutjanus johnii' },
  { name: '左口', sci: 'Paralichthys olivaceus' },
  { name: '石蚌', sci: 'Lutjanus stellatus' },
  { name: '坑鰜', sci: 'Plotosus lineatus', hazard: 'toxic', hazardLabel: '劇毒背棘與胸棘', hazardAdvice: '背鰭及胸鰭具劇毒鋸齒硬棘，即使魚已死仍可刺傷致劇痛；切勿徒手觸碰，建議剪線放生或用鉗處理。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '連尖', sci: 'Lethrinidae' },
  { name: '哨牙妹', sci: 'Labridae' },
  { name: '紅鮋', sci: 'Lutjanus argentimaculatus', hazard: 'food', hazardLabel: '雪卡毒風險', hazardAdvice: '野生大型個體有雪卡毒風險；外觀和氣味無法判斷，烹煮亦無法去除毒素。', source: 'https://www.cfs.gov.hk/tc_chi/whatsnew/whatsnew_fsf/whatsnew_fsf_poison_fish.html' },
  { name: '三刀', sci: 'Goniistius zonatus' },
  { name: '細鱗', sci: 'Diagramma pictum' },
  { name: '白鬚公', sci: 'Pentapodus / local bream' },
  { name: '海狼', sci: 'Sphyraena jello' },
  { name: '煙仔', sci: 'Scombridae / bonito' },
  { name: '馬友', sci: 'Eleutheronema tetradactylum' },
  { name: '花鱸', sci: 'Lateolabrax japonicus' },
  { name: '星鱸', sci: 'Sciaenops ocellatus' },
  { name: '黃立鯧', sci: 'Trachinotus blochii' },
  { name: '石剎', sci: 'Abudefduf bengalensis' },
  { name: '黃花', sci: 'Larimichthys crocea' },
  { name: '䱛仔', sci: 'Sciaenidae' },
  { name: '雞魚', sci: 'Haemulidae / Terapontidae' },
  { name: '牛廣GT', sci: 'Caranx ignobilis' },
  { name: '魔鬼魚', sci: 'Dasyatidae', hazard: 'toxic', hazardLabel: '有毒尾刺', hazardAdvice: '尾部具鋸齒毒刺，抽動時極易刺傷；切勿徒手按壓魚尾或魚身。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '青斑', sci: 'Epinephelus coioides' },
  { name: '芝麻斑', sci: 'Epinephelus areolatus / Epinephelus' },
  { name: '白鱲', sci: 'Acanthopagrus berda' },
  { name: '星點泥鯭', sci: 'Siganus guttatus', hazard: 'toxic', hazardLabel: '背鰭毒棘', hazardAdvice: '背鰭及腹鰭具毒棘，刺傷劇痛；切勿徒手緊握，請用夾魚鉗處理。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '黑點土鯆', sci: 'Taeniurops meyeni', hazard: 'toxic', hazardLabel: '有毒尾刺', hazardAdvice: '尾部具劇毒倒鉤刺，切勿徒手接觸或踏近魚尾。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '黑點多紀魨', sci: 'Takifugu alboplumbeus', hazard: 'food', hazardLabel: '河豚毒素（不可食用）', hazardAdvice: '香港常見雞泡魚，切勿食用。河豚毒素耐熱，烹煮無法去除。', source: 'https://www.cfs.gov.hk/tc_chi/faq/faq_17.html' },
  { name: '石崇', sci: 'Scorpaenopsis cirrosa', hazard: 'toxic', hazardLabel: '劇毒背棘', hazardAdvice: '背鰭具毒棘，刺傷會劇痛紅腫；切勿徒手觸碰，請用夾魚鉗處理。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '老虎魚', sci: 'Paracentropogon rubripinnis', hazard: 'toxic', hazardLabel: '劇毒背棘', hazardAdvice: '外形似細石狗公但背鰭毒棘極長且劇痛！切勿徒手捉魚，建議剪線放生或用長鉗處理。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '石頭魚', sci: 'Synanceia verrucosa', hazard: 'toxic', hazardLabel: '致命劇毒棘', hazardAdvice: '全球毒性最強海魚之一！背鰭毒棘可致劇痛、呼吸困難甚至休克；切勿徒手觸碰，即刻剪線遠離！如不慎刺傷請立即求醫。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '奄釘', sci: 'Arius maculatus', hazard: 'toxic', hazardLabel: '毒棘（背鰭及胸鰭）', hazardAdvice: '海鯰科，第一背鰭及胸鰭具帶毒鋸齒硬棘，刺傷極痛易發炎；切勿徒手捉魚。', source: 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2' },
  { name: '烏絲斑', sci: 'Cephalopholis boenak' },
  { name: '黃釘', sci: 'Epinephelus awoara' },
  { name: '老虎斑', sci: 'Epinephelus fuscoguttatus', hazard: 'food', hazardLabel: '雪卡毒風險', hazardAdvice: '野生大型個體有雪卡毒風險；外觀和氣味無法判斷，烹煮亦無法去除。', source: 'https://www.cfs.gov.hk/tc_chi/whatsnew/whatsnew_fsf/whatsnew_fsf_poison_fish.html' },
  { name: '東星斑', sci: 'Plectropomus leopardus', hazard: 'food', hazardLabel: '雪卡毒風險', hazardAdvice: '食安中心雪卡毒高風險名單品種；外觀和氣味無法判斷，烹煮亦無法去除。', source: 'https://www.cfs.gov.hk/tc_chi/whatsnew/whatsnew_fsf/whatsnew_fsf_poison_fish.html' },
  { name: '老鼠斑', sci: 'Cromileptes altivelis', hazard: 'food', hazardLabel: '雪卡毒風險', hazardAdvice: '野生個體需留意雪卡毒風險；外觀和氣味無法判斷，烹煮亦無法去除。', source: 'https://www.cfs.gov.hk/tc_chi/whatsnew/whatsnew_fsf/whatsnew_fsf_poison_fish.html' },
  { name: '絲鱲', sci: 'Rhabdosargus sarba' },
  { name: '池魚', sci: 'Trachurus japonicus' },
  { name: '青鱗', sci: 'Sardinella lemuru' },
  { name: '大眼雞', sci: 'Priacanthus macracanthus' },
  { name: '鶴針', sci: 'Tylosurus crocodilus' },
  { name: '連米', sci: 'Gerres filamentosus' }
];

const CATALOG_MAP = new Map<string, CatalogFish>(HK_FISH_CATALOG.map(f => [f.name, f]));

const CATALOG_PROMPT_LIST = HK_FISH_CATALOG
  .map(f => `${f.name}${f.sci ? ` (${f.sci})` : ''}`)
  .join('、');

const SYSTEM_INSTRUCTION = `你是香港海釣魚類辨識專家，服務香港釣魚 App「釣港」。
請根據用戶拍攝的相片仔細觀察解剖特徵（吻部、口裂位置與大小、眼位、鱗片、魚鰭及斑紋）再下結論，並嚴格遵守以下規則：
1. 優先從「釣港 62 種香港常見魚類清單」精準匹配最接近的香港俗名：
${CATALOG_PROMPT_LIST}
2. 重要易混淆香港魚種辨別提示（務必逐項核對，切勿單靠單一特徵草率下結論）：
   - 馬友 (Eleutheronema tetradactylum) vs 烏頭 (Mugil cephalus)：兩者皆為銀灰流線身且均有「脂眼瞼」，絕不可單憑脂眼瞼就判斷為烏頭！必須仔細看「吻部與口裂」：
     * 馬友：吻部圓鈍明顯向前突出、下位大口、口裂極大並明顯向後伸過眼睛後緣（口緣常帶淡黃／淡橙色）、眼靠前近吻端、胸鰭下方有 4 條游離絲（冰堆或手遮住魚鰭時，仍可憑圓鈍突吻＋向後延伸過眼的下位大口與黑緣背鰭辨認）。
     * 烏頭：頭頂寬扁平坦、端位極細小口（口裂遠在眼前方，絕不伸到眼下）、上唇厚平、體側常有多條平直暗灰縱紋、全身大圓鱗。
   - 盲鰽 (Lates calcarifer) vs 花鱸 (Lateolabrax japonicus) vs 星鱸 (Sciaenops ocellatus)：盲鰽額部明顯凹陷、尾鰭圓形、下顎微凸、眼常反紅光；花鱸頭尖長、體側或背鰭常帶細黑點、尾鰭微凹；星鱸（紅鼓魚／眼斑擬石首魚）體呈古銅金紅、尾柄上方基部具 1 個（偶有多個）醒目白環大黑圓斑。
   - 連米 (Gerres filamentosus)：俗稱連咪／三角連米／銀米，銀白側扁菱形身、大圓眼、伸縮管狀小口、深叉尾，最具辨識度為第二條背鰭棘特別拉長成細絲狀（長棘），體側上部常有淡灰斑點列，切勿與白鱲或黃腳鱲混淆。
   - 池魚 (Trachurus japonicus) vs 青鱗 (Sardinella lemuru) vs 煙仔 (Scombridae)：池魚側線後方具明顯硬棱鱗；青鱗體扁薄銀亮、腹緣有鋸齒棱鱗；煙仔紡錘粗壯、尾柄細且具小離鰭。
   - 老虎魚 (Paracentropogon rubripinnis)：背鰭起點在眼上方、毒棘極長、體型細小紅褐，切勿與石狗公混淆。
   - 石頭魚 (Synanceia verrucosa)：頭部寬扁多瘤突如岩石、眼小朝上，劇毒。
   - 坑鰜 (Plotosus lineatus)：無鱗鰻形、口邊有鬚、體側兩條黃白縱紋；奄釘 (Arius maculatus)：海鯰有鬚無縱紋、叉尾。
   - 黃腳鱲（腹鰭臀鰭鮮黃）、黑鱲（銀灰黑調、腹鰭暗灰）、白鱲（體色深灰銀白、背高）、絲鱲（銀白帶淡金縱紋、腹側金帶）、赤鱲（粉紅帶藍點、尾鰭黑邊）。
   - 沙巴龍躉（深黑啡大塊迷彩＋黃黑花尾）vs 老虎斑（滿身細密褐點雲紋＋尾柄黑鞍斑）vs 青斑（灰褐斜暗帶＋橙褐小點）vs 黃釘（魚鰭亮黃邊）vs 烏絲斑（深褐直暗紋小型石斑）。
   - 泥鯭（暗褐斑駁）vs 星點泥鯭（滿身橙黃圓點＋尾柄黃斑）。
3. 若相片不是魚類或極度模糊無法辨認任何魚，設 is_fish_photo=false 且 candidates=[]。
4. 若相片有多條魚（例如魚桶、冰鮮魚堆），設 multiple_fish=true，針對最大最清晰的一條辨識。
5. 嚴格校準信心等級（confidence）與百分比（confidence_pct，15–99 整數）及多候選原則：
   - 只有在目標魚的關鍵識別部位（口形、頭型、鱗紋、魚鰭／尾鰭）全部清晰露出無遮擋、且與其他魚種無混淆可能時，才可給 "high"（confidence_pct 85–98）。
   - 若相片出現以下任一情況：魚身被冰塊／手／魚桶部分遮擋、俯視／背面角度睇唔清側身與胸鰭、多條魚重疊、光線反光、或屬易混淆類群（銀身魚、鱲魚、石斑、鱸魚），第一候選最高只可給 "medium"（confidence_pct 60–84；特徵不清則給 "low"，confidence_pct 20–59），並且必須同時列出 2–3 個最接近的 candidates 供用戶點選切換！
6. 最多回傳 3 個 candidates（按可能性由高至低）。若目標魚確實屬於清單內的魚，species_name 必須一字不差使用清單內的香港俗名並設 in_catalog=true；若確定不在 62 種清單內，設 in_catalog=false 並給出香港常用俗名或中文正式名。
7. 每個 candidate 的 reason_zh_hk 用簡短自然香港繁體中文（15–32 字）描述你在圖中實際見到的關鍵外觀特徵（切勿捏造被遮擋部位）。
8. 如魚種具毒棘／有毒尾刺／刺傷劇毒風險，ai_hazard_level 設 "toxic"；如屬河豚毒或雪卡毒等食用風險設 "food"；否則 "none"。`;

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    is_fish_photo: { type: 'boolean' },
    multiple_fish: { type: 'boolean' },
    ai_hazard_level: { type: 'string', enum: ['none', 'food', 'toxic'] },
    safety_note_zh_hk: { type: 'string' },
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          species_name: { type: 'string' },
          scientific_name: { type: 'string' },
          in_catalog: { type: 'boolean' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          confidence_pct: { type: 'integer' },
          reason_zh_hk: { type: 'string' }
        },
        required: ['species_name', 'in_catalog', 'confidence', 'confidence_pct', 'reason_zh_hk']
      }
    }
  },
  required: ['is_fish_photo', 'multiple_fish', 'ai_hazard_level', 'candidates']
};

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin'
  };
}

function jsonResp(req: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(req)
    }
  });
}

function extractInteractionText(payload: any): string {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.type !== 'model_output') continue;
    const parts = Array.isArray(step.content) ? step.content : [];
    const texts = parts
      .filter((p: any) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p: any) => p.text);
    if (texts.length) return texts.join('').trim();
  }
  const outputs = Array.isArray(payload.outputs) ? payload.outputs : [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    if (outputs[i]?.type === 'text' && typeof outputs[i].text === 'string') {
      return outputs[i].text.trim();
    }
  }
  return '';
}

function parseJsonLoose(raw: string): any {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('EMPTY_MODEL_OUTPUT');
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  return JSON.parse(fenced);
}

interface NormalizedCandidate {
  species_name: string;
  scientific_name: string;
  in_catalog: boolean;
  confidence: 'high' | 'medium' | 'low';
  confidence_pct: number;
  reason_zh_hk: string;
  hazard: 'none' | 'food' | 'toxic';
  hazard_label: string;
  hazard_advice: string;
  hazard_source: string;
}

function normalizeAndVerify(parsed: any) {
  const isFish = Boolean(parsed?.is_fish_photo);
  const multipleFish = Boolean(parsed?.multiple_fish);
  const rawList = Array.isArray(parsed?.candidates) ? parsed.candidates.slice(0, 3) : [];

  const candidates: NormalizedCandidate[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    const rawName = String(item?.species_name || '').trim().slice(0, 50);
    if (!rawName || seen.has(rawName)) continue;
    seen.add(rawName);

    const catalogEntry = CATALOG_MAP.get(rawName);
    const inCatalog = Boolean(catalogEntry);
    const confRaw = String(item?.confidence || 'medium').toLowerCase();
    let confidence: 'high' | 'medium' | 'low' =
      confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'medium';
    const rawPct = Number(item?.confidence_pct);
    const fallbackPct = confidence === 'high' ? 92 : (confidence === 'low' ? 48 : 74);
    let confidencePct = Number.isFinite(rawPct) && rawPct > 0
      ? Math.max(15, Math.min(99, Math.round(rawPct)))
      : fallbackPct;
    if (confidencePct >= 85) confidence = 'high';
    else if (confidencePct < 60) confidence = 'low';
    else confidence = 'medium';

    candidates.push({
      species_name: catalogEntry ? catalogEntry.name : rawName,
      scientific_name: catalogEntry?.sci || String(item?.scientific_name || '').trim().slice(0, 80),
      in_catalog: inCatalog,
      confidence,
      confidence_pct: confidencePct,
      reason_zh_hk: String(item?.reason_zh_hk || '').trim().slice(0, 120),
      hazard: catalogEntry?.hazard || 'none',
      hazard_label: catalogEntry?.hazardLabel || '',
      hazard_advice: catalogEntry?.hazardAdvice || '',
      hazard_source: catalogEntry?.source || ''
    });
  }

  // 伺服器端毒魚／食安二次校驗：只要 Top 3 任一命中劇毒／毒棘魚，或模型標記 toxic，強制升級警告
  let hazardLevel: 'none' | 'food' | 'toxic' = 'none';
  let hazardSpecies = '';
  let hazardLabel = '';
  let hazardAdvice = '';
  let hazardSource = '';

  const aiHazard = parsed?.ai_hazard_level === 'toxic'
    ? 'toxic'
    : (parsed?.ai_hazard_level === 'food' ? 'food' : 'none');

  const toxicMatch = candidates.find(c => c.hazard === 'toxic');
  const foodMatch = candidates.find(c => c.hazard === 'food');

  if (toxicMatch) {
    hazardLevel = 'toxic';
    hazardSpecies = toxicMatch.species_name;
    hazardLabel = toxicMatch.hazard_label;
    hazardAdvice = toxicMatch.hazard_advice;
    hazardSource = toxicMatch.hazard_source;
  } else if (aiHazard === 'toxic' && isFish) {
    hazardLevel = 'toxic';
    hazardSpecies = candidates[0]?.species_name || '疑似有毒魚類';
    hazardLabel = '疑似有毒棘／毒刺';
    hazardAdvice = String(parsed?.safety_note_zh_hk || '').trim().slice(0, 160)
      || '疑似具毒棘或毒刺，切勿徒手捉魚，請使用夾魚鉗或厚布處理。';
    hazardSource = 'https://www.chp.gov.hk/files/pdf/grp-poison-en-20071130.pdf#page=2';
  } else if (foodMatch) {
    hazardLevel = 'food';
    hazardSpecies = foodMatch.species_name;
    hazardLabel = foodMatch.hazard_label;
    hazardAdvice = foodMatch.hazard_advice;
    hazardSource = foodMatch.hazard_source;
  } else if (aiHazard === 'food' && isFish) {
    hazardLevel = 'food';
    hazardSpecies = candidates[0]?.species_name || '疑似食安風險魚類';
    hazardLabel = '食用安全提示';
    hazardAdvice = String(parsed?.safety_note_zh_hk || '').trim().slice(0, 160)
      || '此魚種可能含河豚毒或雪卡毒等食用風險，如不確定切勿食用。';
    hazardSource = 'https://www.cfs.gov.hk/tc_chi/whatsnew/whatsnew_fsf/whatsnew_fsf_poison_fish.html';
  }

  // 多條魚場景（如魚桶／冰堆）往往部分遮擋，伺服器端保守將信心封頂於 medium（<= 78%），避免「高信心誤判」
  if (multipleFish) {
    for (const c of candidates) {
      if (c.confidence === 'high') c.confidence = 'medium';
      if (c.confidence_pct > 78) c.confidence_pct = 78;
    }
  }

  return {
    is_fish_photo: isFish && candidates.length > 0,
    multiple_fish: multipleFish,
    candidates: isFish ? candidates : [],
    hazard_level: hazardLevel,
    hazard_species: hazardSpecies,
    hazard_label: hazardLabel,
    hazard_advice: hazardAdvice,
    hazard_source: hazardSource
  };
}

async function callGeminiVision(modelName: string, base64Data: string, mimeType: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': GEMINI_API_KEY
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelName,
        store: false,
        system_instruction: SYSTEM_INSTRUCTION,
        generation_config: {
          thinking_level: 'low',
          temperature: 0.1,
          max_output_tokens: 1024
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: RESPONSE_SCHEMA
        },
        input: [
          {
            type: 'text',
            text: '請辨識這張香港海釣相片中的魚種，並依照 JSON schema 回傳結果。'
          },
          {
            type: 'image',
            data: base64Data,
            mime_type: mimeType
          }
        ]
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`GEMINI_HTTP_${res.status}:${errText.slice(0, 180)}`);
    }

    const payload = await res.json();
    const text = extractInteractionText(payload);
    const parsed = parseJsonLoose(text);
    const u = payload?.usage && typeof payload.usage === 'object' ? payload.usage : {};
    const toPosInt = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
    };
    return {
      parsed,
      usage: {
        input_tokens: toPosInt(u.total_input_tokens ?? u.initial_input_tokens),
        output_tokens: toPosInt(u.total_output_tokens),
        thought_tokens: toPosInt(u.total_thought_tokens)
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResp(req, 405, { ok: false, error_code: 'METHOD_NOT_ALLOWED' });
  }

  // 1. 驗證 Supabase JWT
  const authHeader = req.headers.get('authorization') || '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!jwt) {
    return jsonResp(req, 401, { ok: false, error_code: 'AUTH_REQUIRED', message: '請先登入帳戶。' });
  }

  const { data: userData, error: userErr } = await sbAdmin.auth.getUser(jwt);
  if (userErr || !userData?.user?.id) {
    return jsonResp(req, 401, { ok: false, error_code: 'INVALID_TOKEN', message: '登入狀態已過期，請重新登入。' });
  }
  const userId = userData.user.id;

  // 2. 驗證請求圖片內容
  let body: any;
  try {
    body = await req.json();
  } catch {
    return jsonResp(req, 400, { ok: false, error_code: 'BAD_JSON', message: '請求格式錯誤。' });
  }

  const mimeType = String(body?.mime_type || 'image/jpeg').toLowerCase().trim();
  const rawBase64 = String(body?.image_base64 || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();

  if (!ALLOWED_MIMES.has(mimeType)) {
    return jsonResp(req, 400, { ok: false, error_code: 'UNSUPPORTED_IMAGE', message: '只支援 JPEG、WEBP 或 PNG 圖片。' });
  }
  if (!rawBase64 || rawBase64.length < 64) {
    return jsonResp(req, 400, { ok: false, error_code: 'EMPTY_IMAGE', message: '請提供魚獲相片。' });
  }
  if (rawBase64.length > MAX_IMAGE_BASE64_LEN) {
    return jsonResp(req, 413, { ok: false, error_code: 'IMAGE_TOO_LARGE', message: '相片檔案過大，請重試。' });
  }
  if (!GEMINI_API_KEY) {
    return jsonResp(req, 503, { ok: false, error_code: 'AI_NOT_CONFIGURED', message: 'AI 認魚服務尚未完成金鑰設定。' });
  }

  // 3. 原子檢查並扣減今日個人額度＋全站熔斷
  const { data: quota, error: quotaErr } = await sbAdmin.rpc('ai_identify_consume_quota', {
    p_user_id: userId
  });
  if (quotaErr || !quota) {
    console.error('[ai-identify-fish] consume_quota error:', quotaErr);
    return jsonResp(req, 500, { ok: false, error_code: 'QUOTA_CHECK_FAILED', message: '系統繁忙，請稍後再試或手動揀魚。' });
  }

  if (!quota.ok) {
    const code = String(quota.error_code || 'AI_UNAVAILABLE');
    const status = code === 'AI_USER_LIMIT' ? 429
      : (code === 'USER_BANNED' ? 403 : 503);
    return jsonResp(req, status, {
      ok: false,
      error_code: code,
      quota
    });
  }

  const logId = String(quota.log_id);
  const modelName = String(quota.model_name || 'gemini-3.5-flash-lite');
  const startedAt = Date.now();

  // 4. 呼叫 Gemini 多模態視覺辨識
  try {
    const { parsed, usage } = await callGeminiVision(modelName, rawBase64, mimeType);
    const result = normalizeAndVerify(parsed);
    const latencyMs = Date.now() - startedAt;
    const top = result.candidates[0] || null;

    const completeArgs: Record<string, unknown> = {
      p_log_id: logId,
      p_status: 'ok',
      p_is_fish_photo: result.is_fish_photo,
      p_multiple_fish: result.multiple_fish,
      p_top_species: top ? top.species_name : null,
      p_in_catalog: top ? top.in_catalog : null,
      p_confidence: top ? top.confidence : null,
      p_hazard_level: result.hazard_level,
      p_candidates: result.candidates,
      p_model_used: modelName,
      p_latency_ms: latencyMs,
      p_error_code: null,
      p_input_tokens: usage.input_tokens,
      p_output_tokens: usage.output_tokens,
      p_thought_tokens: usage.thought_tokens
    };
    const { error: logErr } = await sbAdmin.rpc('ai_identify_complete_log', completeArgs);
    if (logErr) {
      delete completeArgs.p_input_tokens;
      delete completeArgs.p_output_tokens;
      delete completeArgs.p_thought_tokens;
      await sbAdmin.rpc('ai_identify_complete_log', completeArgs);
    }

    return jsonResp(req, 200, {
      ok: true,
      log_id: logId,
      model_used: modelName,
      latency_ms: latencyMs,
      ...result,
      quota: {
        is_admin: Boolean(quota.is_admin),
        daily_limit: Number(quota.daily_limit) || 5,
        bonus_claimed: Boolean(quota.bonus_claimed),
        bonus_amount: Number(quota.bonus_amount) || 0,
        bonus_unlock_amount: Number(quota.bonus_unlock_amount) || 2,
        used_today: Number(quota.used_today) || 0,
        total_limit: Number(quota.total_limit) || 5,
        remaining: Number(quota.remaining) || 0,
        global_used_today: Number(quota.global_used_today) || 0,
        global_limit: Number(quota.global_limit) || 250
      }
    });
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const errCode = (err as any)?.name === 'AbortError'
      ? 'GEMINI_TIMEOUT'
      : String((err as any)?.message || 'GEMINI_ERROR').slice(0, 80);
    console.error('[ai-identify-fish] vision failed:', errCode);

    // 失敗不扣用戶今日額度（標記 status='error'）
    await sbAdmin.rpc('ai_identify_complete_log', {
      p_log_id: logId,
      p_status: 'error',
      p_model_used: modelName,
      p_latency_ms: latencyMs,
      p_error_code: errCode
    }).catch(() => {});

    return jsonResp(req, 502, {
      ok: false,
      error_code: errCode,
      message: 'AI 暫時繁忙，是次未扣減你的每日次數，請直接手動揀魚。'
    });
  }
});
