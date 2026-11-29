import { AVAILABLE_TAGS } from '../data/seedData';
import {
  DeliveryMethod,
  ParsedCondition,
  PaymentMethod,
  Review,
} from '../types/alle';
import { ALL_FOOD_TAGS, parseConditionInput } from './parser';

let serverProxyAvailable: boolean | null = null;
let serverProxyFailedAt = 0;
let serverProxyCheckPromise: Promise<boolean> | null = null;

export async function checkServerGeminiAvailable(): Promise<boolean> {
  if (serverProxyAvailable === true) return true;
  if (
    serverProxyAvailable === false &&
    Date.now() - serverProxyFailedAt < 15_000
  ) {
    return false;
  }
  if (serverProxyCheckPromise) return serverProxyCheckPromise;

  serverProxyCheckPromise = fetch('/api/gemini', { method: 'GET' })
    .then(async (res) => {
      if (!res.ok) {
        serverProxyAvailable = false;
        serverProxyFailedAt = Date.now();
        return false;
      }
      const json = (await res.json().catch(() => null)) as {
        available?: boolean;
      } | null;
      const ok = Boolean(json?.available);
      serverProxyAvailable = ok;
      if (!ok) {
        serverProxyFailedAt = Date.now();
      }
      return ok;
    })
    .catch(() => {
      serverProxyAvailable = false;
      serverProxyFailedAt = Date.now();
      return false;
    })
    .finally(() => {
      serverProxyCheckPromise = null;
    });

  return serverProxyCheckPromise;
}

export function normalizePaymentMethod(raw: unknown): PaymentMethod | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  const directMap: Record<string, PaymentMethod> = {
    kakaopay: 'kakaopay',
    tosspay: 'tosspay',
    naverpay: 'naverpay',
    card_oneclick: 'card_oneclick',
    openbanking: 'openbanking',
    alle_pay: 'alle_pay',
    local_currency: 'local_currency',
    b2b_meal_point: 'b2b_meal_point',
    corporate_card: 'corporate_card',
    personal_card: 'personal_card',
    bank_transfer: 'bank_transfer',
    // Legacy/alias mappings
    card: 'card_oneclick',
    daeguro_pay: 'local_currency',
    corporate_meal: 'b2b_meal_point',
  };

  if (directMap[lower]) return directMap[lower];
  if (lower.includes('카카오')) return 'kakaopay';
  if (lower.includes('토스')) return 'tosspay';
  if (lower.includes('네이버')) return 'naverpay';
  if (lower.includes('오픈뱅킹') || lower.includes('계좌')) return 'openbanking';
  if (lower.includes('바로페이') || lower.includes('baro') || lower.includes('alle')) {
    return 'alle_pay';
  }
  if (lower.includes('지역화폐') || lower.includes('대구로') || lower.includes('동백전')) {
    return 'local_currency';
  }
  if (lower.includes('식대') || lower.includes('법인')) return 'b2b_meal_point';
  if (lower.includes('카드')) return 'card_oneclick';
  return null;
}

export function normalizeDeliveryMethod(raw: unknown): DeliveryMethod | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'partner_direct' ||
    lower === 'auto_bundle' ||
    lower === 'single_express'
  ) {
    return lower;
  }
  if (lower.includes('묶음') || lower.includes('알뜰')) return 'auto_bundle';
  if (lower.includes('한집') || lower.includes('빠른') || lower.includes('단건')) {
    return 'single_express';
  }
  if (lower.includes('파트너') || lower.includes('기본') || lower.includes('일반')) {
    return 'partner_direct';
  }
  return null;
}

export function isServerProxyAvailable(): boolean {
  return serverProxyAvailable === true;
}

export function hasGeminiApiKey(): boolean {
  return serverProxyAvailable === true;
}

async function generateGeminiText(params: {
  prompt: string;
  inlineData?: { data: string; mimeType: string };
  temperature?: number;
}): Promise<string | null> {
  const available = await checkServerGeminiAvailable();
  if (!available) return null;

  const res = await fetch('/api/gemini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(`서버 AI 프록시 오류 (${res.status})`);
  }
  const data = (await res.json()) as { text?: string };
  return data.text ?? null;
}

function extractJsonObject<T>(text: string | undefined): T | null {
  if (!text) return null;
  const cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const match = cleaned.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (!match) return null;
    try {
      return JSON.parse(match[1]) as T;
    } catch {
      return null;
    }
  }
}

export function sanitizeAiKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k): k is string => typeof k === 'string')
    .map((k) => k.trim())
    .filter((k) => {
      if (k.length < 2) return false;
      if (
        /^(?:음식|메뉴|추천|점심|저녁|아침|식사|요리|배달|거|것|가게|식당|맛집)$/.test(
          k
        )
      ) {
        return false;
      }
      if (
        /^(?:매콤한|매운|달달한|달콤한|담백한|바삭한|시원한|따뜻한|뜨끈한|얼큰한|깔끔한|순한|안\s*매운)(?:\s*(?:음식|메뉴|거|것|요리|식사))?$/.test(
          k
        )
      ) {
        return false;
      }
      return true;
    });
}

export interface AiConditionResult {
  condition: ParsedCondition;
  conversationalReply?: string;
  source: 'gemini' | 'rule';
}

export async function parseConditionWithAI(
  rawInput: string,
  previousCondition?: ParsedCondition
): Promise<AiConditionResult> {
  const ruleFallback = parseConditionInput(rawInput);
  if (!hasGeminiApiKey() && !(await checkServerGeminiAvailable())) {
    return { condition: ruleFallback, source: 'rule' };
  }

  try {
    const prompt = `당신은 전국 매장 동일가 배달앱 'Baro'의 AI 주문 파서입니다.
사용자의 자연어 주문 요청 문장 전체를 맥락까지 함께 분석해 아래 JSON 형식으로만 응답하세요.

사용 가능한 표준 태그 목록:
${ALL_FOOD_TAGS.join(', ')}

이전 대화 조건(참고용):
${
  previousCondition
    ? JSON.stringify({
        servings: previousCondition.servings,
        tags: previousCondition.tags,
        excludeTags: previousCondition.excludeTags ?? [],
        keywords: previousCondition.keywords ?? [],
        maxBudget: previousCondition.maxBudget,
        maxMinutes: previousCondition.maxMinutes,
      })
    : '없음'
}

사용자 입력: "${rawInput}"

응답 JSON 스키마:
{
  "servings": number (기본 1, 인원 언급 없으면 이전 조건 또는 1),
  "tags": string[] (반드시 위 표준 태그 목록 중에서 의미상 가장 잘 맞는 태그 1~4개 선택. 예: "어제 회식해서 속 쓰린데 안 맵고 따뜻한 거" -> ["해장", "국물", "순한맛", "담백한"]. 주의: 사용자가 "매콤한 음식", "달달한 거"처럼 맛만 말한 경우 불필요하게 "한식" 같은 특정 국가/카테고리 태그를 임의로 추가하지 말고 해당 맛 태그만 선택하세요.),
  "excludeTags": string[] (제외해야 할 표준 태그 목록. 예: "안 매운", "매운거 빼고" -> ["얼큰한"], 없으면 빈 배열),
  "keywords": string[] (문장에 언급된 구체적 메뉴명/가게명/재료 키워드 0~3개. 예: ["사골국밥", "만두"]. "매콤한 음식", "점심", "메뉴", "추천" 같은 일반 표현은 넣지 말고 없으면 빈 배열),
  "maxBudget": number | null (총액 예산 원 단위, 언급 없으면 null),
  "maxMinutes": number | null (도착 제한 시간 분 단위, 언급 없으면 null),
  "conversationalReply": string (사용자의 상황과 컨디션에 공감하며 메뉴를 제안하는 1~2문장의 자연스러운 한국어 안내)
}`;

    const text = await generateGeminiText({ prompt, temperature: 0.2 });

    const data = extractJsonObject<{
      servings?: number;
      tags?: string[];
      excludeTags?: string[];
      keywords?: string[];
      maxBudget?: number | null;
      maxMinutes?: number | null;
      conversationalReply?: string;
    }>(text ?? undefined);

    if (!data) {
      return { condition: ruleFallback, source: 'rule' };
    }

    const validTags = Array.isArray(data.tags)
      ? data.tags.filter((t) => (ALL_FOOD_TAGS as readonly string[]).includes(t))
      : ruleFallback.tags;

    const validExcludeTags = Array.isArray(data.excludeTags)
      ? data.excludeTags.filter((t) =>
          (ALL_FOOD_TAGS as readonly string[]).includes(t)
        )
      : ruleFallback.excludeTags ?? [];

    const validKeywords = sanitizeAiKeywords(data.keywords);

    const mergedExcludeTags = Array.from(
      new Set([...(ruleFallback.excludeTags ?? []), ...validExcludeTags])
    );

    const condition: ParsedCondition = {
      rawInput: rawInput.trim(),
      servings:
        typeof data.servings === 'number' && data.servings >= 1
          ? Math.round(data.servings)
          : ruleFallback.servings,
      tags: (validTags.length > 0 ? validTags : ruleFallback.tags).filter(
        (t) => !mergedExcludeTags.includes(t)
      ),
      excludeTags: mergedExcludeTags,
      keywords: validKeywords,
      maxBudget:
        typeof data.maxBudget === 'number' && data.maxBudget > 0
          ? Math.round(data.maxBudget)
          : data.maxBudget === null
          ? null
          : ruleFallback.maxBudget,
      maxMinutes:
        typeof data.maxMinutes === 'number' && data.maxMinutes > 0
          ? Math.round(data.maxMinutes)
          : data.maxMinutes === null
          ? null
          : ruleFallback.maxMinutes,
      unknownTokens: [],
      needsConfirmation:
        validTags.length === 0 &&
        validKeywords.length === 0 &&
        mergedExcludeTags.length === 0 &&
        ruleFallback.needsConfirmation,
    };

    return {
      condition,
      conversationalReply: data.conversationalReply?.trim() || undefined,
      source: 'gemini',
    };
  } catch {
    return { condition: ruleFallback, source: 'rule' };
  }
}

export interface ReviewAiSummary {
  headline: string;
  pros: string[];
  cons: string[];
  recommendationTip: string;
  source: 'gemini' | 'rule';
}

export function buildRuleReviewSummary(reviews: Review[]): ReviewAiSummary {
  const prosMap = new Map<string, number>();
  const consMap = new Map<string, number>();
  let totalRating = 0;

  for (const r of reviews) {
    totalRating += r.rating;
    for (const p of r.prosTags) prosMap.set(p, (prosMap.get(p) ?? 0) + 1);
    for (const c of r.consTags) consMap.set(c, (consMap.get(c) ?? 0) + 1);
  }

  const topPros = Array.from(prosMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([tag, cnt]) => `${tag} (${cnt}건)`);

  const topCons = Array.from(consMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([tag, cnt]) => `${tag} (${cnt}건)`);

  const avg = reviews.length > 0 ? (totalRating / reviews.length).toFixed(1) : '0.0';

  return {
    headline:
      reviews.length > 0
        ? `리뷰 ${reviews.length}건 평균 ${avg}점 · 실주문 검증 요약`
        : '아직 등록된 리뷰가 없습니다.',
    pros: topPros.length > 0 ? topPros : ['전반적으로 무난한 평가'],
    cons: topCons,
    recommendationTip:
      topCons.length > 0
        ? `주문 시 요청 메모에 '${topCons[0].split(' (')[0]}' 관련 취향을 남겨보세요.`
        : '호불호가 거의 없는 안정적인 인기 메뉴입니다.',
    source: 'rule',
  };
}

export async function summarizeReviewsWithAI(
  menuName: string,
  storeName: string,
  reviews: Review[]
): Promise<ReviewAiSummary> {
  const fallback = buildRuleReviewSummary(reviews);
  if (reviews.length === 0) return fallback;

  if (!hasGeminiApiKey() && !(await checkServerGeminiAvailable())) {
    return fallback;
  }

  try {
    const compactReviews = reviews
      .slice(0, 12)
      .map(
        (r) =>
          `[${r.rating}점] ${r.content} (장점: ${r.prosTags.join(', ') || '없음'}, 아쉬운점: ${
            r.consTags.join(', ') || '없음'
          })`
      )
      .join('\n');

    const prompt = `다음은 "${storeName}"의 "${menuName}" 메뉴에 대한 실제 주문자 리뷰입니다.
리뷰를 객관적으로 요약하여 JSON으로 응답하세요.

리뷰 목록:
${compactReviews}

응답 JSON 스키마:
{
  "headline": "한 줄 핵심 요약 (25자 이내)",
  "pros": ["핵심 장점 1", "핵심 장점 2"],
  "cons": ["아쉬운 점이나 주의할 점 (없으면 빈 배열)"],
  "recommendationTip": "주문자 맞춤 팁 한 문장"
}`;

    const text = await generateGeminiText({ prompt, temperature: 0.2 });

    const data = extractJsonObject<{
      headline?: string;
      pros?: string[];
      cons?: string[];
      recommendationTip?: string;
    }>(text ?? undefined);

    if (!data || !data.headline) return fallback;

    return {
      headline: data.headline,
      pros: Array.isArray(data.pros) && data.pros.length > 0 ? data.pros : fallback.pros,
      cons: Array.isArray(data.cons) ? data.cons : fallback.cons,
      recommendationTip: data.recommendationTip || fallback.recommendationTip,
      source: 'gemini',
    };
  } catch {
    return fallback;
  }
}

export interface ExtractedMenuCandidate {
  name: string;
  price: number;
  tags: string[];
  description: string;
}

export async function extractMenusFromImageWithAI(
  base64Data: string,
  mimeType: string
): Promise<ExtractedMenuCandidate[]> {
  if (!(await checkServerGeminiAvailable())) {
    throw new Error(
      'Cloudflare 서버에 Gemini API 키가 연결되어 있지 않습니다. 배포 환경에서 이용하거나 "샘플 일괄 등록"을 이용해 주세요.'
    );
  }

  const prompt = `첨부된 음식점 메뉴판/전단지 이미지에서 메뉴명과 가격을 모두 추출해 JSON 배열로 반환하세요.
각 항목 스키마:
{
  "name": "메뉴 이름",
  "price": 숫자(원 단위 정수, 불명확하면 10000),
  "tags": [${AVAILABLE_TAGS.slice(0, 20).map((t) => `"${t}"`).join(', ')} 중에서 어울리는 태그 1~3개],
  "description": "메뉴 한 줄 설명 (20자 이내)"
}
반드시 JSON 배열([...])만 출력하세요.`;

  const text = await generateGeminiText({
    prompt,
    inlineData: { data: base64Data, mimeType },
    temperature: 0.1,
  });

  const parsed = extractJsonObject<ExtractedMenuCandidate[]>(text ?? undefined);
  if (!Array.isArray(parsed)) {
    throw new Error('메뉴판 이미지에서 메뉴를 추출하지 못했습니다.');
  }

  return parsed
    .filter((item) => item && typeof item.name === 'string' && item.name.trim())
    .map((item) => ({
      name: item.name.trim(),
      price:
        typeof item.price === 'number' && item.price >= 1000
          ? Math.round(item.price)
          : 10000,
      tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : ['한식'],
      description:
        typeof item.description === 'string' && item.description.trim()
          ? item.description.trim()
          : '메뉴판 사진 인식으로 등록된 메뉴입니다.',
    }));
}

export interface ParsedOwnerCommand {
  action:
    | 'accept_order'
    | 'start_cooking'
    | 'pickup_order'
    | 'complete_order'
    | 'sold_out'
    | 'restock'
    | 'add_prep_minutes'
    | 'toggle_store'
    | 'unknown';
  targetName?: string;
  value?: number;
  dispatchMode?: 'neighbor_walk' | 'agency_rider';
  summary: string;
}

export async function parseOwnerVoiceCommandWithAI(
  transcript: string,
  storeNames: string[],
  menuNames: string[]
): Promise<ParsedOwnerCommand | null> {
  if (!hasGeminiApiKey() && !(await checkServerGeminiAvailable())) {
    return null;
  }

  try {
    const prompt = `당신은 음식점 주방 핸즈프리 음성 비서입니다.
점주의 음성 명령을 아래 JSON 중 하나로 분류하세요.

가게 목록: ${storeNames.join(', ')}
메뉴 목록: ${menuNames.slice(0, 40).join(', ')}

음성 입력: "${transcript}"

응답 JSON:
{
  "action": "accept_order" | "start_cooking" | "pickup_order" | "complete_order" | "sold_out" | "restock" | "add_prep_minutes" | "toggle_store" | "unknown",
  "targetName": "해당하는 메뉴명 또는 가게명 (없으면 생략)",
  "value": 숫자 (재고 추가 수량 또는 조리 지연 추가 분, 없으면 생략),
  "dispatchMode": "neighbor_walk" | "agency_rider" (pickup_order일 때만),
  "summary": "수행할 작업 한 줄 설명"
}`;

    const text = await generateGeminiText({ prompt, temperature: 0.1 });

    return extractJsonObject<ParsedOwnerCommand>(text ?? undefined);
  } catch {
    return null;
  }
}

export type ChatActionIntent =
  | 'search_food'
  | 'pick_recommended'
  | 'order_current'
  | 'toggle_option'
  | 'change_quantity'
  | 'update_checkout'
  | 'open_checkout_panel'
  | 'add_to_cart'
  | 'confirm_checkout'
  | 'cancel_checkout'
  | 'ask_menu_info'
  | 'switch_next'
  | 'special_route'
  | 'chitchat';

export interface ChatTurnUnderstanding {
  action: ChatActionIntent;
  pickedIndex?: number | null;
  optionIdsToAdd?: string[];
  optionIdsToRemove?: string[];
  extraMenuIdsToAdd?: string[];
  extraMenuIdsToRemove?: string[];
  servings?: number | null;
  deliveryMethod?: DeliveryMethod | null;
  paymentMethod?: PaymentMethod | null;
  editPanel?: 'options' | 'payment' | 'delivery' | 'extras' | null;
  customerNote?: string | null;
  pivotSort?: 'cheaper' | 'faster' | 'top_rated' | 'low_fee' | null;
  specialRoute?:
    | 'events'
    | 'closing_sale'
    | 'errand'
    | 'b2b'
    | 'relay_coupon'
    | 'store_menus'
    | null;
  autoOpenCheckout?: boolean;
  searchCondition?: {
    servings?: number;
    tags?: string[];
    excludeTags?: string[];
    keywords?: string[];
    maxBudget?: number | null;
    maxMinutes?: number | null;
  };
  replyText: string;
}

export interface ChatTurnContext {
  userInput: string;
  recentMessages: Array<{ sender: 'user' | 'bot'; text: string }>;
  activeAreaName?: string;
  inCheckoutConfirm: boolean;
  currentDeliveryMethod?: DeliveryMethod;
  currentPaymentMethod?: PaymentMethod;
  activeEditPanel?: 'none' | 'options' | 'payment' | 'delivery' | 'extras';
  activeCondition: ParsedCondition;
  focusedMenu?: {
    id: string;
    name: string;
    storeName: string;
    pricePerPerson: number;
    deliveryFee: number;
    estimatedMinutes: number;
    servings: number;
    selectedOptionIds: string[];
    options: Array<{ id: string; name: string; priceDelta: number }>;
    rating: number;
    reviewSnippet?: string;
  };
  otherStoreMenus?: Array<{
    id: string;
    name: string;
    price: number;
  }>;
  recommendedList?: Array<{
    index: number;
    id: string;
    name: string;
    storeName: string;
    totalEstimate: number;
  }>;
}

export async function understandChatTurnWithAI(
  ctx: ChatTurnContext
): Promise<ChatTurnUnderstanding | null> {
  if (!hasGeminiApiKey() && !(await checkServerGeminiAvailable())) {
    return null;
  }

  try {
    const historyText = ctx.recentMessages
      .slice(-6)
      .map((m) => `${m.sender === 'user' ? '사용자' : '바로'}: ${m.text}`)
      .join('\n');

    const prompt = `당신은 AI 생활주문 플랫폼 'Baro(바로)'의 한국어 대화형 주문 어시스턴트입니다.
단어나 키워드 하나만 보지 말고, 사용자의 마지막 발화 문장 전체와 직전 대화 맥락, 현재 보고 있는 메뉴/결제 상태를 종합적으로 이해하여 다음에 수행할 액션(복합 요청 포함)과 자연스러운 응답을 JSON으로만 반환하세요.

[현재 상태]
- 배달 지역: ${ctx.activeAreaName ?? '대구 수성구 범어동'}
- 결제 확인창 열림 여부(inCheckoutConfirm): ${ctx.inCheckoutConfirm}
- 현재 열린 결제 편집 패널(activeEditPanel): ${ctx.activeEditPanel ?? 'none'}
- 현재 선택된 배송 방식(currentDeliveryMethod): ${ctx.currentDeliveryMethod ?? 'partner_direct'}
- 현재 선택된 결제 수단(currentPaymentMethod): ${ctx.currentPaymentMethod ?? 'kakaopay'}
- 현재 선택/포커스된 메뉴: ${ctx.focusedMenu ? JSON.stringify(ctx.focusedMenu) : '없음'}
- 같은 가게의 추가 가능 메뉴 목록(otherStoreMenus): ${ctx.otherStoreMenus && ctx.otherStoreMenus.length > 0 ? JSON.stringify(ctx.otherStoreMenus.slice(0, 8)) : '없음'}
- 직전 추천 메뉴 목록(recommendedList): ${ctx.recommendedList && ctx.recommendedList.length > 0 ? JSON.stringify(ctx.recommendedList) : '없음'}
- 현재 검색 조건(activeCondition): ${JSON.stringify({
      servings: ctx.activeCondition.servings,
      tags: ctx.activeCondition.tags,
      excludeTags: ctx.activeCondition.excludeTags ?? [],
      keywords: ctx.activeCondition.keywords ?? [],
      maxBudget: ctx.activeCondition.maxBudget,
      maxMinutes: ctx.activeCondition.maxMinutes,
    })}
- 사용 가능한 표준 음식 태그(ALL_FOOD_TAGS): ${ALL_FOOD_TAGS.join(', ')}

[최근 대화 기록]
${historyText || '없음'}

[사용자 마지막 발화]
"${ctx.userInput}"

[문장 전체 해석 및 분류 규칙]
1. 복합 발화 동시 반영: 한 문장에 여러 요구가 함께 들어있으면(예: "2인분으로 바꾸고 곱빼기 추가해서 자동 묶음배송에 토스페이로 결제해줘") 해당 action을 선택하되 servings, optionIdsToAdd/Remove, extraMenuIdsToAdd/Remove, deliveryMethod, paymentMethod, customerNote 필드에 모두 누락 없이 채우세요.
2. search_food: 새로운 음식/맛/상황/컨디션/예산/시간 조건이나 "더 싼 거", "더 빠른 거", "리뷰 좋은 거", "배달비 무료" 등 탐색 요청일 때 선택합니다.
   - 주의: 문장에 새로운 음식(예: "국밥", "치킨", "피자")이나 컨디션/취향(예: "속 쓰린데", "안 매운 거")이 들어있다면 결제창이 열려 있었더라도 "옵션/배달/결제" 단어에 낚이지 말고 반드시 search_food로 새 음식을 찾아주세요.
   - searchCondition.tags는 반드시 위 표준 음식 태그 목록에서만 고르고, 구체적 메뉴명/가게명/재료 단어만 searchCondition.keywords에 0~3개 넣으세요("매콤한 음식", "점심", "메뉴", "추천" 같은 일반 표현은 넣지 마세요). 사용자가 "매콤한 음식", "달달한 거"처럼 맛만 말한 경우 불필요하게 "한식" 같은 특정 국가/카테고리 태그를 임의로 추가하지 말고 해당 맛 태그만 선택하세요.
   - 가격/시간/평점/배달비 정렬 pivot 요청이면 pivotSort("cheaper" | "faster" | "top_rated" | "low_fee")를 설정하세요.
   - 사용자가 "치킨 2마리 토스페이로 바로 주문해줘"처럼 새 음식을 말하면서 동시에 즉시 주문/결제를 원하면 action은 search_food로 하고 autoOpenCheckout: true, paymentMethod/deliveryMethod를 함께 채우세요.
3. pick_recommended: 추천 목록(recommendedList) 중 특정 번호(0부터 시작)나 매장/메뉴를 고를 때("2번으로 할게", "범어사골국밥으로 주문해줘").
4. order_current: 현재 포커스된 메뉴를 주문/결제창으로 넘기려 할 때("이거 주문해줘", "이걸로 할게", "응 시켜줘").
5. confirm_checkout: 결제 확인창(inCheckoutConfirm=true)에서 결제를 승인할 때("네 결제해줘", "그대로 결제", "2인분으로 바꾸고 토스페이로 결제해줘").
6. update_checkout: 결제 확인창이나 현재 선택 메뉴에서 수량/옵션/사이드추가/배송방식/결제수단/요청사항 등을 수정하되 아직 최종 결제는 보류할 때("자동 묶음배송으로 바꾸고 공기밥 추가해줘", "토스페이로 바꿔줘", "문 앞에 놔달라고 적어줘").
7. open_checkout_panel: 배송방식/결제수단/메뉴추가/수량옵션 선택창을 열어달라고 할 때(editPanel: "options" | "payment" | "delivery" | "extras").
8. cancel_checkout: 결제/주문을 취소하거나 보류할 때("취소해줘", "잠깐만 그만").
9. toggle_option / change_quantity: 단일 옵션 추가/제거 또는 수량 변경만 요청할 때(focusedMenu.options의 정확한 id 사용).
10. switch_next: 현재 메뉴 말고 다음 후보를 보여달라고 할 때("이거 말고 다른 거", "다음 메뉴").
11. ask_menu_info: 현재 메뉴의 배달시간, 가격, 배달비, 리뷰, 옵션 등을 질문할 때(replyText에 현재 상태 숫자로 정확히 답변).
12. add_to_cart: 장바구니에 담아달라고 할 때.
13. special_route: 가게 이벤트/쿠폰 할인("events"), 마감 특가("closing_sale"), 생활 심부름("errand"), B2B 단체/법인 식사("b2b"), 옆집 릴레이 쿠폰("relay_coupon"), 현재 가게 다른 메뉴 보기("store_menus")로 안내해야 할 때.
14. chitchat: 인사, 감사 등 음식 주문과 무관한 대화.

배송 방식(deliveryMethod) 허용값: "partner_direct" (동네 파트너 배송) | "auto_bundle" (자동 묶음배송) | "single_express" (한집 빠른배송)
결제 수단(paymentMethod) 허용값: "kakaopay" | "tosspay" | "naverpay" | "card_oneclick" | "openbanking" | "alle_pay" | "local_currency" | "b2b_meal_point"

반드시 아래 JSON 형식으로만 응답하세요:
{
  "action": "search_food" | "pick_recommended" | "order_current" | "toggle_option" | "change_quantity" | "update_checkout" | "open_checkout_panel" | "add_to_cart" | "confirm_checkout" | "cancel_checkout" | "ask_menu_info" | "switch_next" | "special_route" | "chitchat",
  "pickedIndex": number | null,
  "optionIdsToAdd": string[],
  "optionIdsToRemove": string[],
  "extraMenuIdsToAdd": string[],
  "extraMenuIdsToRemove": string[],
  "servings": number | null,
  "deliveryMethod": "partner_direct" | "auto_bundle" | "single_express" | null,
  "paymentMethod": "kakaopay" | "tosspay" | "naverpay" | "card_oneclick" | "openbanking" | "alle_pay" | "local_currency" | "b2b_meal_point" | null,
  "editPanel": "options" | "payment" | "delivery" | "extras" | null,
  "customerNote": string | null,
  "pivotSort": "cheaper" | "faster" | "top_rated" | "low_fee" | null,
  "specialRoute": "events" | "closing_sale" | "errand" | "b2b" | "relay_coupon" | "store_menus" | null,
  "autoOpenCheckout": boolean,
  "searchCondition": {
    "servings": number,
    "tags": string[],
    "excludeTags": string[],
    "keywords": string[],
    "maxBudget": number | null,
    "maxMinutes": number | null
  },
  "replyText": string (사용자의 전체 문장을 이해했음이 드러나도록 공감하고 다음 행동을 안내하는 1~2문장의 자연스러운 한국어 응답)
}`;

    const text = await generateGeminiText({ prompt, temperature: 0.2 });
    const parsed = extractJsonObject<ChatTurnUnderstanding>(text ?? undefined);
    if (!parsed || !parsed.action || !parsed.replyText) {
      return null;
    }

    parsed.paymentMethod = normalizePaymentMethod(parsed.paymentMethod);
    parsed.deliveryMethod = normalizeDeliveryMethod(parsed.deliveryMethod);

    if (parsed.searchCondition) {
      if (Array.isArray(parsed.searchCondition.tags)) {
        parsed.searchCondition.tags = parsed.searchCondition.tags.filter((t) =>
          (ALL_FOOD_TAGS as readonly string[]).includes(t)
        );
      }
      if (Array.isArray(parsed.searchCondition.excludeTags)) {
        parsed.searchCondition.excludeTags =
          parsed.searchCondition.excludeTags.filter((t) =>
            (ALL_FOOD_TAGS as readonly string[]).includes(t)
          );
      }
      if (Array.isArray(parsed.searchCondition.keywords)) {
        parsed.searchCondition.keywords = sanitizeAiKeywords(
          parsed.searchCondition.keywords
        );
      }
    }
    return parsed;
  } catch {
    return null;
  }
}
