import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  AudioLines,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Heart,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Star,
  Store as StoreIcon,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { MOCK_COUPONS, VOICE_TRANSCRIPT_SAMPLES } from '../data/seedData';
import {
  CartLineItem,
  DeliveryMethod,
  MenuItem,
  OrderLineItem,
  ParsedCondition,
  PaymentMethod,
  Review,
  SavedLocation,
  Store,
  StoreCoupon,
  StorePromotion,
} from '../types/alle';
import { PlatformCategoryId } from '../utils/categories';
import {
  buildRuleReviewSummary,
  type ChatTurnUnderstanding,
  checkServerGeminiAvailable,
  hasGeminiApiKey,
  parseConditionWithAI,
  understandChatTurnWithAI,
} from '../utils/gemini';
import {
  DISH_CATEGORY_TAGS,
  evaluateRecommendations,
  formatWon,
  getEffectiveMenuPrice,
  isStoreDeliverableToLocation,
  parseConditionInput,
} from '../utils/parser';
import {
  calculateStoreDeliveryFee,
  calculateStorePackagingFee,
  DELIVERY_METHOD_OPTIONS,
  estimateCompetitorSavings,
  getAvailableCouponsForStore,
  getBestCoupon,
  getDeliveryMethodMeta,
  getLocalCurrencyLabel,
} from '../utils/pricing';
import {
  getSpeechRecognitionConstructor,
  isSpeechSynthesisSupported,
  speakKoreanText,
  startKoreanVoiceInput,
  stopSpeaking,
  type StopVoiceFn,
} from '../utils/voice';
import { AlleBotIllustration } from './AlleBrand';
import { FoodImage } from './FoodImage';

interface VoiceCheckoutDraft {
  menuId: string;
  servings: number;
  selectedOptionIds: string[];
  extraItems?: CartLineItem[];
  deliveryMethod?: DeliveryMethod;
  paymentMethod: PaymentMethod;
  customerNote: string;
}

interface ChatMessage {
  id: string;
  sender: 'bot' | 'user';
  text: string;
  spokenText?: string;
  parsed?: ParsedCondition;
  matchedMenuIds?: string[];
  servings?: number;
  isEmptyRelaxPrompt?: boolean;
  stagedMenuId?: string;
  checkoutDraftSnapshot?: VoiceCheckoutDraft;
  aiSource?: 'gemini' | 'rule';
  actionLink?: {
    label: string;
    target?: 'b2b' | 'errand';
    relayMenuId?: string;
  };
}

interface RecommendedSpotlightState {
  msgId: string;
  menuIds: string[];
  activeIndex: number;
  explanation: string;
  servings: number;
}

interface AiChatOrderViewProps {
  stores: Store[];
  menus: MenuItem[];
  reviews?: Review[];
  wishlistIds: string[];
  activeLocation?: SavedLocation;
  initialPrompt?: string;
  walletBalance?: number;
  stampCount?: number;
  defaultNote?: string;
  hasOverlayOpen?: boolean;
  storePromotions?: StorePromotion[];
  storeCoupons?: StoreCoupon[];
  onToggleWishlist: (menuId: string) => void;
  onBackToHome: () => void;
  onOpenB2BMeal?: () => void;
  onOpenErrand?: () => void;
  onUseRelayCoupon?: (menuId: string) => void;
  onAddToCart?: (
    menuId: string,
    quantity?: number,
    selectedOptionIds?: string[]
  ) => void;
  onAddMultipleToCart?: (storeId: string, items: CartLineItem[]) => void;
  onOpenStoreMenu?: (
    storeId: string,
    options?: {
      highlightMenuId?: string;
      initialServings?: number;
      initialOptionIds?: string[];
      preselectHighlight?: boolean;
    }
  ) => void;
  onProceedToConfirmWithItems?: (payload: {
    storeId: string;
    items: CartLineItem[];
    couponCode?: string;
  }) => void;
  onOpenBrowse?: (options?: {
    category?: PlatformCategoryId;
    query?: string;
  }) => void;
  onOpenRecommendationWithCondition: (
    condition: ParsedCondition,
    selectedMenuId?: string
  ) => void;
  onProceedToConfirm: (payload: {
    menuId: string;
    servings: number;
    selectedOptionIds: string[];
    couponCode: string;
  }) => void;
  onCompleteVoiceOrder?: (payload: {
    menuId: string;
    servings: number;
    selectedOptionIds: string[];
    items: OrderLineItem[];
    couponCode: string;
    couponDiscount: number;
    deliveryMethod?: DeliveryMethod;
    sharedDeliveryApplied: boolean;
    reservationSlot: string | null;
    customerAlias: string;
    addressAlias: string;
    customerNote: string;
    paymentMethod: PaymentMethod;
    paymentMethodLabel: string;
    estimatedSavings: number;
  }) => { ok: boolean; error?: string };
}

function detectPaymentMethodFromSpeech(rawText: string): PaymentMethod | null {
  const t = rawText.toLowerCase().trim();
  if (/카카오/.test(t)) return 'kakaopay';
  if (/토스/.test(t)) return 'tosspay';
  if (/네이버/.test(t)) return 'naverpay';
  if (/(baro\s*페이|바로\s*페이|alle\s*페이|알레\s*페이|올레\s*페이|페이\s*잔액|지갑\s*잔액|예치금)/.test(t)) {
    return 'alle_pay';
  }
  if (/(지역\s*화폐|사랑\s*상품권|동백전|대구로페이|이음|상생카드)/.test(t)) {
    return 'local_currency';
  }
  if (/(기업\s*식대|복지\s*식대|식대\s*포인트|식대|법인)/.test(t)) {
    return 'b2b_meal_point';
  }
  if (/(오픈\s*뱅킹|계좌\s*이체|계좌\s*결제|무통장)/.test(t)) {
    return 'openbanking';
  }
  if (/(등록\s*카드|원클릭\s*카드|신용카드|카드)/.test(t)) {
    return 'card_oneclick';
  }
  return null;
}

function detectDeliveryMethodFromSpeech(rawText: string): DeliveryMethod | null {
  const t = rawText.toLowerCase().trim();
  if (/(동네\s*파트너|파트너\s*배송|이웃\s*파트너|기본\s*배송|일반\s*배송)/.test(t)) {
    return 'partner_direct';
  }
  if (/(자동\s*묶음|묶음\s*배송|알뜰\s*배송|알뜰|묶음|절약)/.test(t)) {
    return 'auto_bundle';
  }
  if (/(한\s*집|한집\s*빠른|빠른\s*배송|직행|단건)/.test(t)) {
    return 'single_express';
  }
  return null;
}

function extractOrdinalIndex(rawText: string, max: number): number | null {
  if (max <= 0) return null;
  const trimmed = rawText.trim();
  const numMatch = trimmed.match(/^(?:제?\s*)?(\d+)\s*번?(?:째|으로|로|요)?$/);
  if (numMatch) {
    const idx = parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < max) return idx;
  }
  const ordinals: Array<[RegExp, number]> = [
    [/^(?:첫\s*번?\s*째?|맨\s*앞|맨\s*위|하나)(?:으로|로|요)?$/, 0],
    [/^(?:두\s*번?\s*째?|둘\s*째)(?:으로|로|요)?$/, 1],
    [/^(?:세\s*번?\s*째?|셋\s*째)(?:으로|로|요)?$/, 2],
    [/^(?:네\s*번?\s*째?|넷\s*째)(?:으로|로|요)?$/, 3],
  ];
  for (const [re, idx] of ordinals) {
    if (re.test(trimmed) && idx < max) return idx;
  }
  return null;
}

function extractExplicitQuantity(rawText: string): number | null {
  const trimmed = rawText.trim();
  const numeric = trimmed.match(/(\d+)\s*(?:인분|개|명|잔|그릇|마리)/);
  if (numeric) {
    const n = parseInt(numeric[1], 10);
    if (n >= 1 && n <= 20) return n;
  }
  if (/(?:^|\s)(?:한\s*(?:개|인분|명|잔|그릇|마리)|하나(?:만)?)(?:\s|$|[,.!?])/.test(trimmed)) {
    return 1;
  }
  if (/(?:^|\s)(?:두\s*(?:개|인분|명|잔|그릇|마리)|둘)(?:\s|$|[,.!?])/.test(trimmed)) {
    return 2;
  }
  if (/(?:^|\s)(?:세\s*(?:개|인분|명|잔|그릇|마리)|셋)(?:\s|$|[,.!?])/.test(trimmed)) {
    return 3;
  }
  if (/(?:^|\s)(?:네\s*(?:개|인분|명|잔|그릇|마리)|넷)(?:\s|$|[,.!?])/.test(trimmed)) {
    return 4;
  }
  return null;
}

interface AnalyzingStatus {
  bubbleText: string;
  barHeadline: string;
  barSubline: string;
}

const DEFAULT_ANALYZING_STATUS: AnalyzingStatus = {
  bubbleText: '말씀하신 조건에 맞는 매장과 메뉴를 찾고 있어요...',
  barHeadline: '잠시만요, 요청을 확인하고 있어요',
  barSubline: '금방 맞춤 답변을 드릴게요',
};

function buildAnalyzingStatus(
  rawText: string,
  options: {
    inCheckout: boolean;
    activeMenuName?: string;
    areaName?: string;
  }
): AnalyzingStatus {
  const trimmed = rawText.trim();
  const parsed = parseConditionInput(trimmed);
  const areaPrefix = options.areaName ? `${options.areaName} ` : '';

  if (
    options.inCheckout &&
    /(결제|주문|진행|할게|할래|응|네|예|좋아|맞아|오케이)/.test(trimmed)
  ) {
    return {
      bubbleText: '말씀하신 주문과 결제 내용을 최종 확인하고 있어요...',
      barHeadline: '결제 내용을 확인하고 있어요',
      barSubline: '곧 결제 완료 여부를 안내해드릴게요',
    };
  }

  if (/(취소|안\s*할|그만|말고)/.test(trimmed)) {
    return {
      bubbleText: '요청하신 변경·취소 내용을 정리하고 있어요...',
      barHeadline: '변경·취소 요청을 처리하고 있어요',
      barSubline: '대화 흐름을 바로 이어갈게요',
    };
  }

  if (parsed.tags.length > 0) {
    const tagPreview = parsed.tags.slice(0, 2).join(' · ');
    return {
      bubbleText: `말씀하신 ‘${tagPreview}’ 조건에 맞는 ${areaPrefix}주변 맛집을 찾고 있어요...`,
      barHeadline: `‘${tagPreview}’ 메뉴를 찾고 있어요`,
      barSubline: '착한가격·배달 시간 순으로 고르는 중이에요',
    };
  }

  if (/(몇\s*분|얼마나\s*걸|빨리|빠른|시간|언제\s*와|도착)/.test(trimmed)) {
    return {
      bubbleText: '가장 빨리 도착하는 매장과 예상 배달 시간을 확인하고 있어요...',
      barHeadline: '배달 시간을 확인하고 있어요',
      barSubline: '가장 빠른 가게를 추려볼게요',
    };
  }

  if (/(얼마|싼|저렴|가성비|배달비|무료|예산|원\s*이하|만원|가격)/.test(trimmed)) {
    return {
      bubbleText: '예산과 배달비 조건에 맞는 착한가격 메뉴를 비교하고 있어요...',
      barHeadline: '가격·배달비 조건을 비교하고 있어요',
      barSubline: '부담 없는 메뉴를 찾아드릴게요',
    };
  }

  if (/(이벤트|쿠폰|할인|특가|마감|혜택|세일)/.test(trimmed)) {
    return {
      bubbleText: '지금 바로 쓸 수 있는 쿠폰과 할인 혜택을 찾고 있어요...',
      barHeadline: '할인·쿠폰 혜택을 찾고 있어요',
      barSubline: '적용 가능한 매장을 확인 중이에요',
    };
  }

  if (/(리뷰|후기|별점|평점|인기|맛집|맛있)/.test(trimmed)) {
    return {
      bubbleText: '실제 고객 리뷰와 평점이 좋은 메뉴를 살펴보고 있어요...',
      barHeadline: '리뷰·평점이 좋은 메뉴를 찾고 있어요',
      barSubline: '후기를 정리해서 알려드릴게요',
    };
  }

  if (
    options.activeMenuName &&
    /(인분|개|옵션|추가|빼|맵기|어때|설명|알려)/.test(trimmed)
  ) {
    return {
      bubbleText: `‘${options.activeMenuName}’ 관련 요청을 확인하고 있어요...`,
      barHeadline: `‘${options.activeMenuName}’ 내용을 확인 중이에요`,
      barSubline: '바로 답변해드릴게요',
    };
  }

  const snippet = trimmed.length > 18 ? `${trimmed.slice(0, 18)}…` : trimmed;
  return {
    bubbleText: `“${snippet}” 요청에 맞춰 생각하고 있어요...`,
    barHeadline: `“${snippet}” 요청을 확인 중이에요`,
    barSubline: '잠시만 기다려 주세요',
  };
}

function getVoicePaymentOptions(
  areaName: string,
  walletBalance: number
): Array<{ id: PaymentMethod; shortLabel: string; label: string }> {
  const localCur = getLocalCurrencyLabel(areaName);
  return [
    { id: 'kakaopay', shortLabel: '카카오페이', label: '카카오페이' },
    { id: 'tosspay', shortLabel: '토스페이', label: '토스페이' },
    { id: 'naverpay', shortLabel: '네이버페이', label: '네이버페이' },
    { id: 'card_oneclick', shortLabel: '등록카드', label: '등록카드 1초결제' },
    {
      id: 'openbanking',
      shortLabel: '오픈뱅킹',
      label: '오픈뱅킹 1초 계좌이체',
    },
    {
      id: 'alle_pay',
      shortLabel: `Baro페이 (${formatWon(walletBalance)})`,
      label: 'Baro페이 잔액',
    },
    {
      id: 'local_currency',
      shortLabel: localCur.shortLabel,
      label: localCur.fullLabel,
    },
    {
      id: 'b2b_meal_point',
      shortLabel: '기업 식대',
      label: '기업 식대 포인트',
    },
  ];
}

function isLikelyAmbientNoise(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const compact = trimmed.replace(/[^가-힣a-zA-Z0-9]/g, '');
  if (!compact) return true;
  if (compact.length === 1 && !/^(네|예|응|어)$/.test(compact)) {
    return true;
  }
  if (/^(음+|어+|아+|그+|저+|에+|음\s*그|아\s*저|하+|휴+)$/.test(compact)) {
    return true;
  }
  return false;
}

function isLikelyBotEcho(
  heardText: string,
  botSpeech: string,
  isSpeakingNow: boolean,
  lastBotEndedAt: number
): boolean {
  const trimmed = heardText.trim();
  if (!trimmed || !botSpeech.trim()) return false;
  if (!isSpeakingNow && Date.now() - lastBotEndedAt > 1100) return false;
  if (
    /(잠깐|아니|그만|취소|바꿔|말고|다른|결제|결재|주문|다시|싼|빠른|리뷰|인기|배달비|마이크\s*꺼|조용히|다음\s*메뉴|닫아)/.test(
      trimmed
    )
  ) {
    return false;
  }
  const cleanHeard = trimmed.toLowerCase().replace(/[^가-힣a-z0-9\s]/g, ' ');
  const cleanBot = botSpeech.toLowerCase().replace(/[^가-힣a-z0-9\s]/g, ' ');
  const compactHeard = cleanHeard.replace(/\s+/g, '');
  const compactBot = cleanBot.replace(/\s+/g, '');
  if (compactHeard.length >= 4 && compactBot.includes(compactHeard)) {
    return true;
  }
  const heardTokens = cleanHeard.split(/\s+/).filter((t) => t.length >= 1);
  const botTokens = new Set(cleanBot.split(/\s+/).filter((t) => t.length >= 1));
  if (heardTokens.length >= 2) {
    const overlapCount = heardTokens.filter((t) => botTokens.has(t)).length;
    if (overlapCount / heardTokens.length >= 0.42) {
      return true;
    }
  }
  return false;
}

const COUNSELOR_QUICK_STARTERS = [
  {
    label: '🍲 따뜻한 국밥 추천',
    prompt: '따뜻한 국밥 추천해줘',
  },
  {
    label: '🍗 바삭한 치킨',
    prompt: '치킨 시켜줘',
  },
  {
    label: '🎉 이벤트·할인 맛집',
    prompt: '오늘 이벤트나 할인되는 메뉴 뭐 있어?',
  },
  {
    label: '☕ 커피·디저트 1개',
    prompt: '달달한 커피랑 케이크 찾아줘',
  },
];

function mergeConversationalCondition(
  prev: ParsedCondition,
  rawText: string
): ParsedCondition {
  const next = parseConditionInput(rawText);
  const trimmed = rawText.trim();

  if (/초기화|처음부터|새로/.test(trimmed)) {
    return parseConditionInput('성인 2명, 얼큰한 국물, 총액 25,000원 이하, 30분 이내');
  }

  const hasExplicitServings =
    /(\d+\s*(?:명|인분|인)|혼자|혼밥|1인|둘이|커플|셋이|넷이)/.test(trimmed);
  const hasExplicitBudget = /(\d[\d,]*)\s*만?\s*원/.test(trimmed);
  const hasExplicitMinutes = /(\d+)\s*분/.test(trimmed);

  const hasNewDishCategory = next.tags.some((t) => DISH_CATEGORY_TAGS.has(t));
  const nextExcludes = next.excludeTags ?? [];

  // When user asks for a brand-new dish/category, replace previous category and reset stale filters unless explicit
  if (hasNewDishCategory) {
    return {
      rawInput: trimmed,
      servings: hasExplicitServings ? next.servings : 1,
      tags: next.tags,
      excludeTags: nextExcludes,
      maxBudget: hasExplicitBudget ? next.maxBudget : null,
      maxMinutes: hasExplicitMinutes ? next.maxMinutes : null,
      unknownTokens: next.unknownTokens,
      needsConfirmation: next.needsConfirmation,
    };
  }

  // Follow-up refinement with traits/exclusions/budget/time preserves previous dish category tags
  if (/전체|아무거나|상관없/.test(trimmed)) {
    return {
      rawInput: trimmed,
      servings: hasExplicitServings ? next.servings : prev.servings,
      tags: [],
      excludeTags: nextExcludes,
      maxBudget: hasExplicitBudget ? next.maxBudget : prev.maxBudget,
      maxMinutes: hasExplicitMinutes ? next.maxMinutes : prev.maxMinutes,
      unknownTokens: next.unknownTokens,
      needsConfirmation: false,
    };
  }

  const mergedExcludes = Array.from(
    new Set([...(prev.excludeTags ?? []), ...nextExcludes])
  );
  // Remove conflicts between '얼큰한' and '순한맛' when refining taste
  let baseTags = [...prev.tags];
  if (next.tags.includes('순한맛') || mergedExcludes.includes('얼큰한')) {
    baseTags = baseTags.filter((t) => t !== '얼큰한');
  }
  if (next.tags.includes('얼큰한')) {
    baseTags = baseTags.filter((t) => t !== '순한맛');
  }

  const mergedTags = Array.from(new Set([...baseTags, ...next.tags])).filter(
    (t) => !mergedExcludes.includes(t)
  );

  return {
    rawInput: trimmed,
    servings: hasExplicitServings ? next.servings : prev.servings,
    tags: mergedTags,
    excludeTags: mergedExcludes,
    maxBudget: hasExplicitBudget ? next.maxBudget : prev.maxBudget,
    maxMinutes: hasExplicitMinutes ? next.maxMinutes : prev.maxMinutes,
    unknownTokens: next.unknownTokens,
    needsConfirmation:
      mergedTags.length === 0 &&
      mergedExcludes.length === 0 &&
      next.needsConfirmation,
  };
}

export function AiChatOrderView({
  stores,
  menus,
  reviews = [],
  wishlistIds,
  activeLocation,
  initialPrompt,
  walletBalance = 0,
  stampCount = 0,
  defaultNote = '',
  hasOverlayOpen = false,
  storePromotions = [],
  storeCoupons = [],
  onToggleWishlist,
  onBackToHome,
  onOpenB2BMeal,
  onOpenErrand,
  onUseRelayCoupon,
  onAddToCart,
  onAddMultipleToCart,
  onOpenStoreMenu,
  onProceedToConfirmWithItems,
  onOpenBrowse,
  onOpenRecommendationWithCondition,
  onProceedToConfirm,
  onCompleteVoiceOrder,
}: AiChatOrderViewProps) {
  const [input, setInput] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceAutoplayBlocked, setVoiceAutoplayBlocked] = useState(false);
  const [voiceCheckoutDraft, setVoiceCheckoutDraft] =
    useState<VoiceCheckoutDraft | null>(null);
  const [voiceCheckoutCompleted, setVoiceCheckoutCompleted] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzingStatus, setAnalyzingStatus] = useState<AnalyzingStatus>(
    DEFAULT_ANALYZING_STATUS
  );
  const [aiReady, setAiReady] = useState(() => hasGeminiApiKey());
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('alle_voice_reply_enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [showVoiceTips, setShowVoiceTips] = useState(false);

  useEffect(() => {
    void checkServerGeminiAvailable().then((ok) => {
      if (ok || hasGeminiApiKey()) setAiReady(true);
    });
  }, []);

  const [stagedServings, setStagedServings] = useState<Record<string, number>>({});
  const [stagedOptions, setStagedOptions] = useState<Record<string, string[]>>({});
  const [extraItemsByStore, setExtraItemsByStore] = useState<
    Record<string, CartLineItem[]>
  >({});
  type CheckoutEditPanel = 'none' | 'options' | 'payment' | 'delivery' | 'extras';
  const [activeCheckoutEditPanel, setActiveCheckoutEditPanel] =
    useState<CheckoutEditPanel>('none');
  const [expandedOldListIds, setExpandedOldListIds] = useState<
    Record<string, boolean>
  >({});
  const [recommendedSpotlight, setRecommendedSpotlight] =
    useState<RecommendedSpotlightState | null>(null);
  const spotlightPillRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const checkoutEditPanelRef = useRef<HTMLDivElement | null>(null);
  const stopVoiceRef = useRef<StopVoiceFn | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const latestTurnStartRef = useRef<HTMLDivElement | null>(null);
  const lastSpokenMsgIdRef = useRef<string | null>(null);
  const lastSpotlightMsgIdRef = useRef<string | null>(null);
  const didInitialGreetRef = useRef(false);
  const didRunInitialPromptRef = useRef(false);
  const keepSpeechOnUnmountRef = useRef(false);
  const autoListenTimerRef = useRef<number | null>(null);
  const restartListenTimerRef = useRef<number | null>(null);
  const voiceReplyEnabledRef = useRef(voiceReplyEnabled);
  const isListeningRef = useRef(isListening);
  const isSpeakingRef = useRef(isSpeaking);
  const isAnalyzingRef = useRef(isAnalyzing);
  const isNearSpeechEndRef = useRef(false);
  const pendingVoiceQueryRef = useRef<string | null>(null);
  const currentSpokenTextRef = useRef('');
  const lastBotSpeechEndedAtRef = useRef(0);
  const lastTranscriptRef = useRef<{ text: string; at: number }>({
    text: '',
    at: 0,
  });
  const voiceDeniedRef = useRef(false);
  const shouldContinueListeningRef = useRef(true);
  const consecutiveEmptyListenRef = useRef(0);
  const voiceCheckoutCompletedRef = useRef(voiceCheckoutCompleted);
  const startListeningRef = useRef<() => void>(() => {});
  const runChatQueryRef = useRef<(rawText: string) => void>(() => {});

  voiceReplyEnabledRef.current = voiceReplyEnabled;
  isListeningRef.current = isListening;
  isSpeakingRef.current = isSpeaking;
  isAnalyzingRef.current = isAnalyzing;
  voiceCheckoutCompletedRef.current = voiceCheckoutCompleted;

  const [activeCondition, setActiveCondition] = useState<ParsedCondition>(() =>
    parseConditionInput(
      initialPrompt?.trim() ||
        '성인 2명, 얼큰한 국물, 총액 25,000원 이하, 30분 이내'
    )
  );

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const seedQuery = initialPrompt?.trim();
    if (seedQuery) {
      return [];
    }

    const defaultParsed = parseConditionInput(
      '성인 2명, 얼큰한 국물, 총액 25,000원 이하, 30분 이내'
    );
    const defaultEval = evaluateRecommendations(defaultParsed, stores, menus, activeLocation);
    return [
      {
        id: 'welcome',
        sender: 'bot',
        text: '어떤 음식을 찾아드릴까요? 아래 빠른 버튼을 누르거나 직접 말씀해 보세요.',
        spokenText: '어떤 음식을 찾아드릴까요?',
        parsed: defaultParsed,
        matchedMenuIds: defaultEval.matches.slice(0, 3).map((m) => m.menu.id),
        servings: defaultParsed.servings,
      },
    ];
  });

  const storeMap = useMemo(() => new Map(stores.map((s) => [s.id, s])), [stores]);
  const menuMap = useMemo(() => new Map(menus.map((m) => [m.id, m])), [menus]);
  const menusByStore = useMemo(() => {
    const map = new Map<string, MenuItem[]>();
    for (const m of menus) {
      const list = map.get(m.storeId) ?? [];
      list.push(m);
      map.set(m.storeId, list);
    }
    return map;
  }, [menus]);

  const activePromoByStore = useMemo(() => {
    const map = new Map<string, StorePromotion>();
    for (const p of storePromotions) {
      if (p.isActive && !map.has(p.storeId)) {
        map.set(p.storeId, p);
      }
    }
    return map;
  }, [storePromotions]);

  const activeCouponByStore = useMemo(() => {
    const map = new Map<string, StoreCoupon>();
    for (const c of storeCoupons) {
      if (c.isActive && !map.has(c.storeId)) {
        map.set(c.storeId, c);
      }
    }
    return map;
  }, [storeCoupons]);

  const adjustStoreExtraItem = (
    storeId: string,
    menu: MenuItem,
    delta: number
  ) => {
    setExtraItemsByStore((prev) => {
      const list = prev[storeId] ?? [];
      const idx = list.findIndex((it) => it.menuId === menu.id);
      if (idx === -1) {
        if (delta <= 0 || menu.isSoldOut || menu.stock < 1) return prev;
        return {
          ...prev,
          [storeId]: [
            ...list,
            {
              menuId: menu.id,
              quantity: Math.min(delta, menu.stock),
              selectedOptionIds: [],
            },
          ],
        };
      }
      const nextQty = list[idx].quantity + delta;
      const updatedList =
        nextQty <= 0
          ? list.filter((_, i) => i !== idx)
          : list.map((it, i) =>
              i === idx
                ? { ...it, quantity: Math.min(menu.stock, nextQty) }
                : it
            );
      return {
        ...prev,
        [storeId]: updatedList,
      };
    });
  };
  const hasDeliverableInArea = useMemo(
    () =>
      Boolean(
        activeLocation &&
          stores.some((s) => isStoreDeliverableToLocation(s, activeLocation))
      ),
    [stores, activeLocation]
  );

  const paymentOptions = useMemo(
    () => getVoicePaymentOptions(activeLocation?.areaName ?? '', walletBalance),
    [activeLocation?.areaName, walletBalance]
  );

  const latestMatchedIds = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const ids = messages[i].matchedMenuIds;
      if (ids && ids.length > 0 && messages[i].id !== 'welcome') {
        return ids;
      }
    }
    return [];
  }, [messages]);

  const latestStagedMenuId = useMemo(() => {
    if (voiceCheckoutDraft?.menuId) return voiceCheckoutDraft.menuId;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].stagedMenuId) {
        return messages[i].stagedMenuId;
      }
    }
    return latestMatchedIds[0];
  }, [voiceCheckoutDraft?.menuId, messages, latestMatchedIds]);

  const latestCheckoutMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].checkoutDraftSnapshot) return messages[i].id;
    }
    return null;
  }, [messages]);

  const latestMatchedMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].matchedMenuIds && messages[i].matchedMenuIds!.length > 0) {
        return messages[i].id;
      }
    }
    return null;
  }, [messages]);

  const clearAutoListenTimer = () => {
    if (autoListenTimerRef.current !== null) {
      window.clearTimeout(autoListenTimerRef.current);
      autoListenTimerRef.current = null;
    }
  };

  const clearRestartListenTimer = () => {
    if (restartListenTimerRef.current !== null) {
      window.clearTimeout(restartListenTimerRef.current);
      restartListenTimerRef.current = null;
    }
  };

  const startListening = () => {
    clearAutoListenTimer();
    clearRestartListenTimer();
    if (voiceCheckoutCompletedRef.current || voiceDeniedRef.current) {
      return;
    }
    if (!getSpeechRecognitionConstructor()) {
      setShowVoiceTips(true);
      return;
    }
    if (isSpeakingRef.current || isListeningRef.current) {
      return;
    }

    shouldContinueListeningRef.current = true;
    setVoiceAutoplayBlocked(false);
    setShowVoiceTips(false);
    setInterimTranscript('');
    setIsListening(true);
    isListeningRef.current = true;

    const sessionStartedAt = Date.now();
    let heardSpeechInSession = false;
    let lastErrCode = '';
    stopVoiceRef.current = startKoreanVoiceInput({
      continuous: true,
      utterancePauseMs: 1750,
      onInterim: (text) => {
        const cleaned = text.trim();
        if (!cleaned || isLikelyAmbientNoise(cleaned)) {
          setInterimTranscript('');
          return;
        }
        if (
          isLikelyBotEcho(
            cleaned,
            currentSpokenTextRef.current,
            isSpeakingRef.current,
            lastBotSpeechEndedAtRef.current
          )
        ) {
          return;
        }
        heardSpeechInSession = true;
        consecutiveEmptyListenRef.current = 0;
        if (!isSpeakingRef.current || isNearSpeechEndRef.current) {
          setInterimTranscript(cleaned);
        }
      },
      onTranscript: (text) => {
        const cleaned = text.trim();
        setInterimTranscript('');
        if (!cleaned || isLikelyAmbientNoise(cleaned)) return;
        if (
          isLikelyBotEcho(
            cleaned,
            currentSpokenTextRef.current,
            isSpeakingRef.current,
            lastBotSpeechEndedAtRef.current
          )
        ) {
          return;
        }
        heardSpeechInSession = true;
        consecutiveEmptyListenRef.current = 0;
        const now = Date.now();
        if (
          lastTranscriptRef.current.text === cleaned &&
          now - lastTranscriptRef.current.at < 1500
        ) {
          return;
        }
        lastTranscriptRef.current = { text: cleaned, at: now };

        // Do NOT cut off AI speech mid-sentence unless user explicitly presses a button.
        // If spoken right near the end of AI speech, queue it to execute right when AI finishes.
        if (isSpeakingRef.current) {
          if (isNearSpeechEndRef.current) {
            pendingVoiceQueryRef.current = cleaned;
          }
          return;
        }
        shouldContinueListeningRef.current = false;
        clearAutoListenTimer();
        clearRestartListenTimer();
        stopVoiceRef.current?.();
        setIsListening(false);
        isListeningRef.current = false;
        void runChatQueryRef.current(cleaned);
      },
      onErrorCode: (err) => {
        lastErrCode = err;
        if (
          err === 'not-allowed' ||
          err === 'service-not-allowed' ||
          err === 'not-supported'
        ) {
          voiceDeniedRef.current = true;
          shouldContinueListeningRef.current = false;
        } else if (
          err === 'network' ||
          err === 'audio-capture' ||
          err === 'aborted'
        ) {
          shouldContinueListeningRef.current = false;
        }
      },
      onUnavailableOrError: () => {
        setInterimTranscript('');
        if (
          lastErrCode === 'not-allowed' ||
          lastErrCode === 'service-not-allowed' ||
          lastErrCode === 'not-supported'
        ) {
          setIsListening(false);
          isListeningRef.current = false;
          setShowVoiceTips(true);
        }
      },
      onEnd: () => {
        setInterimTranscript('');
        setIsListening(false);
        isListeningRef.current = false;
        const elapsed = Date.now() - sessionStartedAt;
        if (!heardSpeechInSession) {
          consecutiveEmptyListenRef.current += 1;
        }
        const fatalOrLoopErr =
          lastErrCode === 'network' ||
          lastErrCode === 'audio-capture' ||
          lastErrCode === 'aborted' ||
          lastErrCode === 'not-allowed' ||
          lastErrCode === 'service-not-allowed' ||
          lastErrCode === 'not-supported';

        if (
          !fatalOrLoopErr &&
          elapsed >= 1500 &&
          consecutiveEmptyListenRef.current <= 1 &&
          !isSpeakingRef.current &&
          !isAnalyzingRef.current &&
          shouldContinueListeningRef.current &&
          voiceReplyEnabledRef.current &&
          !voiceCheckoutCompletedRef.current &&
          !voiceDeniedRef.current &&
          getSpeechRecognitionConstructor()
        ) {
          restartListenTimerRef.current = window.setTimeout(() => {
            startListeningRef.current();
          }, 700);
        } else {
          shouldContinueListeningRef.current = false;
        }
      },
    });
  };
  startListeningRef.current = startListening;

  const speakBotReply = (spokenMessage: string, allowAutoListen: boolean) => {
    clearAutoListenTimer();
    clearRestartListenTimer();
    if (!voiceReplyEnabledRef.current) return;
    currentSpokenTextRef.current = spokenMessage;
    shouldContinueListeningRef.current = false;
    consecutiveEmptyListenRef.current = 0;
    isNearSpeechEndRef.current = false;
    pendingVoiceQueryRef.current = null;

    // Turn OFF mic while AI speaks; auto-turns ON when AI finishes (or via "말 끊고 내가 말하기")
    stopVoiceRef.current?.();
    setIsListening(false);
    isListeningRef.current = false;
    setInterimTranscript('');

    speakKoreanText(spokenMessage, {
      onStart: () => {
        setIsSpeaking(true);
        isSpeakingRef.current = true;
        isNearSpeechEndRef.current = false;
        setVoiceAutoplayBlocked(false);
      },
      onNearEnd: () => {
        isNearSpeechEndRef.current = true;
      },
      onEnd: () => {
        setIsSpeaking(false);
        isSpeakingRef.current = false;
        isNearSpeechEndRef.current = false;
        lastBotSpeechEndedAtRef.current = Date.now();
        shouldContinueListeningRef.current = allowAutoListen;
        const queuedCommand = pendingVoiceQueryRef.current;
        pendingVoiceQueryRef.current = null;
        if (queuedCommand) {
          void runChatQueryRef.current(queuedCommand);
          return;
        }
        if (
          allowAutoListen &&
          voiceReplyEnabledRef.current &&
          !voiceCheckoutCompletedRef.current &&
          !voiceDeniedRef.current &&
          !isListeningRef.current &&
          getSpeechRecognitionConstructor()
        ) {
          autoListenTimerRef.current = window.setTimeout(() => {
            startListeningRef.current();
          }, 300);
        }
      },
      onError: () => {
        setIsSpeaking(false);
        isSpeakingRef.current = false;
        setVoiceAutoplayBlocked(true);
      },
    });
  };

  const lastUserMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].sender === 'user') return messages[i].id;
    }
    return null;
  }, [messages]);

  const latestBotMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].sender === 'bot') return messages[i];
    }
    return null;
  }, [messages]);

  const latestBotMessageId = latestBotMessage?.id ?? null;
  const latestBotHasMatchedMenus = Boolean(
    latestBotMessage?.matchedMenuIds &&
      latestBotMessage.matchedMenuIds.length > 0
  );

  useEffect(() => {
    if (voiceCheckoutDraft || (isListening && !latestBotHasMatchedMenus)) {
      bottomAnchorRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
      return;
    }
    if (lastUserMessageId && latestTurnStartRef.current) {
      latestTurnStartRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }
  }, [
    messages.length,
    lastUserMessageId,
    isListening,
    voiceCheckoutDraft,
    latestBotHasMatchedMenus,
  ]);

  const selectRecommendedMenuForMessage = (
    msgId: string,
    item: MenuItem,
    servings: number
  ) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, stagedMenuId: item.id } : m))
    );
    setStagedServings((prev) =>
      prev[item.id] ? prev : { ...prev, [item.id]: Math.max(1, servings) }
    );
  };

  useEffect(() => {
    if (voiceCheckoutDraft) {
      setRecommendedSpotlight(null);
    } else {
      setActiveCheckoutEditPanel('none');
    }
  }, [voiceCheckoutDraft]);

  useEffect(() => {
    if (!voiceCheckoutDraft || activeCheckoutEditPanel === 'none') return;
    const timer = window.setTimeout(() => {
      const panelEl = checkoutEditPanelRef.current;
      if (!panelEl) return;
      panelEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      panelEl.focus({ preventScroll: true });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [activeCheckoutEditPanel, voiceCheckoutDraft]);

  useEffect(() => {
    if (!recommendedSpotlight) return;
    const activePill =
      spotlightPillRefs.current[recommendedSpotlight.activeIndex];
    if (activePill) {
      activePill.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  }, [recommendedSpotlight?.activeIndex, recommendedSpotlight?.msgId]);

  useEffect(() => {
    if (!recommendedSpotlight || typeof document === 'undefined') return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
    };
  }, [recommendedSpotlight]);

  useEffect(() => {
    if (!voiceReplyEnabled || messages.length === 0) {
      return;
    }
    const last = messages[messages.length - 1];
    if (
      last.sender === 'bot' &&
      last.id !== 'welcome' &&
      last.id !== lastSpokenMsgIdRef.current
    ) {
      lastSpokenMsgIdRef.current = last.id;
      speakBotReply(
        last.spokenText ?? last.text,
        !voiceCheckoutCompletedRef.current
      );
    }
  }, [messages, voiceReplyEnabled]);

  useEffect(() => {
    const seedQuery = initialPrompt?.trim();
    if (seedQuery && !didRunInitialPromptRef.current) {
      didRunInitialPromptRef.current = true;
      didInitialGreetRef.current = true;
      void runChatQueryRef.current(seedQuery);
    } else if (!didInitialGreetRef.current && voiceReplyEnabledRef.current) {
      didInitialGreetRef.current = true;
      const last = messages[messages.length - 1];
      if (last && last.sender === 'bot') {
        lastSpokenMsgIdRef.current = last.id;
        const textToSpeak =
          last.id === 'welcome'
            ? '어떤 음식을 찾아드릴까요?'
            : last.spokenText ?? last.text;
        speakBotReply(textToSpeak, true);
      }
    }

    return () => {
      shouldContinueListeningRef.current = false;
      clearAutoListenTimer();
      clearRestartListenTimer();
      stopVoiceRef.current?.();
      if (!keepSpeechOnUnmountRef.current) {
        stopSpeaking();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buildVoiceCheckoutSummary = (draft: VoiceCheckoutDraft) => {
    const menu = menuMap.get(draft.menuId);
    const store = menu ? storeMap.get(menu.storeId) : undefined;
    if (!menu || !store) return null;

    const qty = Math.min(Math.max(1, draft.servings), Math.max(1, menu.stock));
    const unitPrice = getEffectiveMenuPrice(menu);
    const selectedOpts = menu.options.filter((o) =>
      draft.selectedOptionIds.includes(o.id)
    );
    const primaryOptionsSubtotal =
      selectedOpts.reduce((sum, o) => sum + o.priceDelta, 0) * qty;
    const primaryMenuSubtotal = unitPrice * qty;

    const resolvedLines: OrderLineItem[] = [
      {
        menuId: menu.id,
        menuName: menu.name,
        unitPrice,
        originalUnitPrice: menu.pricePerPerson,
        quantity: qty,
        selectedOptionIds: selectedOpts.map((o) => o.id),
        selectedOptionNames: selectedOpts.map((o) => o.name),
        optionsSubtotal: primaryOptionsSubtotal,
        lineSubtotal: primaryMenuSubtotal,
      },
    ];

    let extraMenuSubtotal = 0;
    let extraOriginalSubtotal = 0;
    let extraOptionsSubtotal = 0;
    let totalQty = qty;
    let allSameStore = menu.storePrice === menu.pricePerPerson;

    for (const extra of draft.extraItems ?? []) {
      const extraMenu = menuMap.get(extra.menuId);
      if (!extraMenu || extraMenu.storeId !== store.id || extra.quantity <= 0) {
        continue;
      }
      const extraQty = Math.min(extra.quantity, Math.max(1, extraMenu.stock));
      const extraUnit = getEffectiveMenuPrice(extraMenu);
      const extraOpts = extraMenu.options.filter((o) =>
        extra.selectedOptionIds.includes(o.id)
      );
      const extraOptSum =
        extraOpts.reduce((sum, o) => sum + o.priceDelta, 0) * extraQty;
      const lineSub = extraUnit * extraQty;

      extraMenuSubtotal += lineSub;
      extraOriginalSubtotal += extraMenu.pricePerPerson * extraQty;
      extraOptionsSubtotal += extraOptSum;
      totalQty += extraQty;
      if (extraMenu.storePrice !== extraMenu.pricePerPerson) {
        allSameStore = false;
      }

      resolvedLines.push({
        menuId: extraMenu.id,
        menuName: extraMenu.name,
        unitPrice: extraUnit,
        originalUnitPrice: extraMenu.pricePerPerson,
        quantity: extraQty,
        selectedOptionIds: extraOpts.map((o) => o.id),
        selectedOptionNames: extraOpts.map((o) => o.name),
        optionsSubtotal: extraOptSum,
        lineSubtotal: lineSub,
      });
    }

    const menuSubtotal = primaryMenuSubtotal + extraMenuSubtotal;
    const optionsSubtotal = primaryOptionsSubtotal + extraOptionsSubtotal;
    const originalMenuSubtotal =
      menu.pricePerPerson * qty + extraOriginalSubtotal;
    const deliveryMethod: DeliveryMethod =
      draft.deliveryMethod ?? 'partner_direct';
    const deliveryFeeCalc = calculateStoreDeliveryFee(
      store,
      menuSubtotal,
      deliveryMethod
    );
    const deliveryFee = deliveryFeeCalc.finalDeliveryFee;
    const packagingFeeCalc = calculateStorePackagingFee(store, menuSubtotal);
    const packagingFee = packagingFeeCalc.finalPackagingFee;
    const preCouponTotal =
      menuSubtotal + optionsSubtotal + deliveryFee + packagingFee;
    const storeCouponPool = getAvailableCouponsForStore(
      MOCK_COUPONS,
      storeCoupons,
      store.id,
      menuSubtotal
    );
    const bestCoupon = getBestCoupon(storeCouponPool, {
      menuSubtotal,
      stampCount,
      paymentMethod: draft.paymentMethod,
    });
    const couponDiscount =
      bestCoupon.code !== 'NONE'
        ? Math.min(bestCoupon.discountAmount, menuSubtotal)
        : 0;
    const finalTotal = Math.max(0, preCouponTotal - couponDiscount);
    const savings = estimateCompetitorSavings({
      menuSubtotal,
      originalMenuSubtotal,
      deliveryFee,
      originalDeliveryFee: deliveryFeeCalc.baseFee,
      packagingFee,
      couponDiscount,
      isSameStorePrice: allSameStore,
    });
    const effectiveMinutes = Math.max(
      10,
      menu.estimatedMinutes +
        (store.extraPrepMinutes ?? 0) +
        deliveryFeeCalc.etaDeltaMinutes
    );
    const paymentOption =
      paymentOptions.find((p) => p.id === draft.paymentMethod) ??
      paymentOptions[0];

    return {
      menu,
      store,
      qty,
      totalQty,
      resolvedLines,
      selectedOpts,
      unitPrice,
      menuSubtotal,
      optionsSubtotal,
      deliveryMethod,
      deliveryFee,
      deliveryFeeCalc,
      packagingFee,
      packagingFeeCalc,
      preCouponTotal,
      bestCoupon,
      couponDiscount,
      finalTotal,
      savings,
      effectiveMinutes,
      paymentOption,
    };
  };

  const openCheckoutDraftMessage = (
    draft: VoiceCheckoutDraft,
    leadPrefix?: string
  ) => {
    const summary = buildVoiceCheckoutSummary(draft);
    if (!summary) return;
    setVoiceCheckoutDraft(draft);
    setActiveCheckoutEditPanel('none');

    const availableOpts = summary.menu.options ?? [];
    const selectedOpts = summary.selectedOpts ?? [];
    let optionQuestionSpoken = '';

    if (availableOpts.length > 0 && selectedOpts.length === 0) {
      optionQuestionSpoken = `추가 옵션으로 ${availableOpts
        .slice(0, 3)
        .map((o) => `${o.name} ${formatWon(o.priceDelta)}`)
        .join(', ')} 선택할 수 있어요. 추가할 옵션이 있나요, 아니면 그대로 ${summary.paymentOption.label}로 결제할까요?`;
    } else if (selectedOpts.length > 0) {
      const selectedNames = selectedOpts.map((o) => o.name).join(', ');
      optionQuestionSpoken = `${selectedNames} 옵션 포함입니다. 더 바꾸실 옵션이 있나요, 바로 ${summary.paymentOption.label}로 결제할까요?`;
    } else {
      optionQuestionSpoken = `추가 옵션은 없고, 바로 ${summary.paymentOption.label}로 결제할까요?`;
    }

    const spoken = `${leadPrefix ? `${leadPrefix} ` : ''}${
      summary.resolvedLines.length > 1
        ? `${summary.resolvedLines.length}종 총 ${formatWon(summary.finalTotal)}`
        : `${summary.qty}인분 총 ${formatWon(summary.finalTotal)}`
    }입니다. ${optionQuestionSpoken}`;

    setMessages((prev) => [
      ...prev,
      {
        id: `b-checkout-${Date.now() + 1}`,
        sender: 'bot',
        text: leadPrefix
          ? `${leadPrefix} 아래 내용으로 바로 결제할까요? (예: "네, 결제해줘", "배송방식", "결제 수단", "수량", "옵션", "메뉴 추가")`
          : '네! 아래 내용으로 바로 결제할까요? (예: "네, 결제해줘", "배송방식", "결제 수단", "수량", "옵션", "메뉴 추가")',
        spokenText: spoken,
        stagedMenuId: draft.menuId,
        checkoutDraftSnapshot: draft,
        aiSource: 'rule',
      },
    ]);
  };

  const executeVoiceOrder = (draft: VoiceCheckoutDraft) => {
    const summary = buildVoiceCheckoutSummary(draft);
    if (!summary) return;

    const qtyByMenuId = new Map<string, number>();
    for (const line of summary.resolvedLines) {
      qtyByMenuId.set(
        line.menuId,
        (qtyByMenuId.get(line.menuId) ?? 0) + line.quantity
      );
    }

    const hasStockProblem = Array.from(qtyByMenuId.entries()).some(
      ([mId, needed]) => {
        const m = menuMap.get(mId);
        return !m || m.isSoldOut || m.stock < needed;
      }
    );

    if (!summary.store.isOpen || hasStockProblem) {
      const msgText =
        '죄송하지만 선택한 메뉴가 방금 품절되었거나 영업이 중단되었어요. 다른 메뉴를 찾아드릴까요?';
      setVoiceCheckoutDraft(null);
      setMessages((prev) => [
        ...prev,
        {
          id: `b-soldout-${Date.now() + 1}`,
          sender: 'bot',
          text: msgText,
          spokenText: msgText,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    if (draft.paymentMethod === 'alle_pay' && walletBalance < summary.finalTotal) {
      const shortText = `Baro페이 잔액(${formatWon(walletBalance)})이 결제 금액(${formatWon(summary.finalTotal)})보다 부족합니다. 카카오페이나 토스페이 등 다른 결제 수단을 말씀하거나 눌러 주세요.`;
      setMessages((prev) => [
        ...prev,
        {
          id: `b-payerr-${Date.now() + 1}`,
          sender: 'bot',
          text: shortText,
          spokenText: shortText,
          checkoutDraftSnapshot: draft,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    if (!onCompleteVoiceOrder) {
      if (summary.resolvedLines.length > 1 && onProceedToConfirmWithItems) {
        onProceedToConfirmWithItems({
          storeId: summary.store.id,
          items: summary.resolvedLines.map((l) => ({
            menuId: l.menuId,
            quantity: l.quantity,
            selectedOptionIds: l.selectedOptionIds,
          })),
          couponCode: summary.bestCoupon?.code ?? 'NONE',
        });
      } else {
        onProceedToConfirm({
          menuId: summary.menu.id,
          servings: summary.qty,
          selectedOptionIds: summary.selectedOpts.map((o) => o.id),
          couponCode: summary.bestCoupon?.code ?? 'NONE',
        });
      }
      return;
    }

    keepSpeechOnUnmountRef.current = true;
    clearAutoListenTimer();
    stopVoiceRef.current?.();
    setIsListening(false);
    isListeningRef.current = false;

    const result = onCompleteVoiceOrder({
      menuId: summary.menu.id,
      servings: summary.totalQty,
      selectedOptionIds: summary.selectedOpts.map((o) => o.id),
      items: summary.resolvedLines,
      couponCode: summary.bestCoupon?.code ?? 'NONE',
      couponDiscount: summary.couponDiscount,
      deliveryMethod: summary.deliveryMethod,
      sharedDeliveryApplied: summary.deliveryMethod === 'auto_bundle',
      reservationSlot: null,
      customerAlias: '음성 주문 고객',
      addressAlias: activeLocation?.detailAddress ?? '문 앞 배달',
      customerNote: draft.customerNote || defaultNote || '',
      paymentMethod: draft.paymentMethod,
      paymentMethodLabel: summary.paymentOption.label,
      estimatedSavings: summary.savings.totalSaved,
    });

    if (result.ok) {
      setVoiceCheckoutCompleted(true);
      voiceCheckoutCompletedRef.current = true;
      setVoiceCheckoutDraft(null);
      if (voiceReplyEnabledRef.current) {
        speakKoreanText(
          `주문이 완료되었습니다! ${summary.store.name}에서 조리를 시작하면 약 ${summary.effectiveMinutes}분 뒤에 도착할 예정이에요.`
        );
      }
      return;
    }

    keepSpeechOnUnmountRef.current = false;
    const errText = result.error ?? '주문을 처리하지 못했어요. 다시 시도해 주세요.';
    setMessages((prev) => [
      ...prev,
      {
        id: `b-orderr-${Date.now() + 1}`,
        sender: 'bot',
        text: errText,
        spokenText: errText,
        checkoutDraftSnapshot: draft,
        aiSource: 'rule',
      },
    ]);
  };

  const switchSpotlightIndex = (
    nextIdx: number,
    spotlightOverride?: RecommendedSpotlightState | null
  ) => {
    const target = spotlightOverride ?? recommendedSpotlight;
    if (!target || target.menuIds.length === 0) return;
    const bounded =
      ((nextIdx % target.menuIds.length) + target.menuIds.length) %
      target.menuIds.length;
    const menuId = target.menuIds[bounded];
    const menu = menuMap.get(menuId);
    const store = menu ? storeMap.get(menu.storeId) : undefined;
    if (!menu || !store) return;

    const total =
      getEffectiveMenuPrice(menu) * target.servings + store.deliveryFee;
    const effectiveMin = menu.estimatedMinutes + (store.extraPrepMinutes ?? 0);
    const reasonText = menu.aiReason
      ? `${menu.aiReason.replace(/추천/g, '인기')} `
      : '';
    const explanation = `${bounded + 1}순위 ${store.name}의 ${menu.name}입니다. ${reasonText}배달비 포함 ${formatWon(total)}, 약 ${effectiveMin}분 안에 도착해요. 이 메뉴로 주문할까요?`;

    setStagedServings((prev) => ({
      ...prev,
      [menu.id]: Math.min(target.servings, Math.max(1, menu.stock)),
    }));
    setRecommendedSpotlight({
      ...target,
      activeIndex: bounded,
      explanation,
    });
    if (voiceReplyEnabledRef.current) {
      speakBotReply(explanation, !voiceCheckoutCompletedRef.current);
    }
  };

  const runChatQuery = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isAnalyzing || isAnalyzingRef.current) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
    };

    // 1. System / Voice UI shortcuts (always instant, no AI needed)
    if (/^(초기화|처음부터|새로\s*시작|새\s*대화)/.test(trimmed)) {
      const defaultParsed = parseConditionInput(
        '성인 2명, 얼큰한 국물, 총액 25,000원 이하, 30분 이내'
      );
      const defaultEval = evaluateRecommendations(
        defaultParsed,
        stores,
        menus,
        activeLocation
      );
      setVoiceCheckoutDraft(null);
      setVoiceCheckoutCompleted(false);
      voiceCheckoutCompletedRef.current = false;
      setActiveCondition(defaultParsed);
      setInput('');
      setMessages([
        {
          id: `welcome-${Date.now()}`,
          sender: 'bot',
          text: '어떤 음식을 찾아드릴까요? 아래 빠른 버튼을 누르거나 직접 말씀해 보세요.',
          spokenText: '새 대화를 시작할게요. 어떤 음식을 찾아드릴까요?',
          parsed: defaultParsed,
          matchedMenuIds: defaultEval.matches.slice(0, 3).map((m) => m.menu.id),
          servings: defaultParsed.servings,
        },
      ]);
      return;
    }

    setMessages((prev) => [...prev, userMsg]);
    setInput('');

    if (/(마이크\s*꺼|그만\s*들|조용히\s*해|음성\s*꺼)/.test(trimmed)) {
      shouldContinueListeningRef.current = false;
      clearAutoListenTimer();
      clearRestartListenTimer();
      stopVoiceRef.current?.();
      stopSpeaking();
      setIsSpeaking(false);
      isSpeakingRef.current = false;
      setIsListening(false);
      isListeningRef.current = false;
      setVoiceReplyEnabled(false);
      voiceReplyEnabledRef.current = false;
      try {
        window.localStorage.setItem('alle_voice_reply_enabled', 'false');
      } catch {
        // ignore
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `b-voiceoff-${Date.now() + 1}`,
          sender: 'bot',
          text: '음성 대화를 잠시 끌게요. 필요할 때 마이크 버튼이나 음성 대화 버튼을 눌러 다시 말씀해 주세요.',
          aiSource: 'rule',
        },
      ]);
      return;
    }

    if (/(다시\s*말|뭐라고|못\s*들었|다시\s*들려)/.test(trimmed)) {
      const prevBot = [...messages].reverse().find((m) => m.sender === 'bot');
      const repeatText =
        prevBot?.spokenText ?? prevBot?.text ?? '어떤 음식을 찾아드릴까요?';
      setMessages((prev) => [
        ...prev,
        {
          id: `b-repeat-${Date.now() + 1}`,
          sender: 'bot',
          text: prevBot?.text ?? repeatText,
          spokenText: repeatText,
          matchedMenuIds: prevBot?.matchedMenuIds,
          stagedMenuId: prevBot?.stagedMenuId,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    if (
      recommendedSpotlight &&
      /(팝업\s*닫|창\s*닫|추천\s*닫|목록\s*닫|화면\s*닫|닫아\s*줘|^닫아$)/.test(
        trimmed
      )
    ) {
      setRecommendedSpotlight(null);
      const closeReply =
        '추천 창을 닫았어요. 채팅에서 다른 메뉴를 보거나 이어서 말씀해 주세요.';
      setMessages((prev) => [
        ...prev,
        {
          id: `b-close-spot-${Date.now() + 1}`,
          sender: 'bot',
          text: closeReply,
          spokenText: closeReply,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    const parsedInline = parseConditionInput(trimmed);
    const spotlightActiveMenuId = recommendedSpotlight
      ? recommendedSpotlight.menuIds[recommendedSpotlight.activeIndex]
      : undefined;
    const focusedMenuId = spotlightActiveMenuId ?? latestStagedMenuId;
    const activeMenu = focusedMenuId
      ? menuMap.get(focusedMenuId)
      : undefined;
    const activeStore = activeMenu
      ? storeMap.get(activeMenu.storeId)
      : undefined;

    const replyWithCheckoutDraft = (
      draft: VoiceCheckoutDraft,
      text: string,
      spokenText: string,
      panel: CheckoutEditPanel = 'none',
      source: 'gemini' | 'rule' = 'rule'
    ) => {
      setVoiceCheckoutDraft(draft);
      setActiveCheckoutEditPanel(panel);
      setMessages((prev) => [
        ...prev,
        {
          id: `b-checkout-turn-${Date.now() + 1}`,
          sender: 'bot',
          text,
          spokenText,
          stagedMenuId: draft.menuId,
          checkoutDraftSnapshot: draft,
          aiSource: source,
        },
      ]);
    };

    const getOtherStoreMenusFor = (storeId: string, mainMenuId: string) =>
      (menusByStore.get(storeId) ?? []).filter(
        (m) => m.id !== mainMenuId && !m.isSoldOut && m.stock >= 1
      );

    const applyCheckoutMutations = (
      baseDraft: VoiceCheckoutDraft,
      aiTurn: ChatTurnUnderstanding,
      menu: MenuItem,
      storeOtherMenus: MenuItem[]
    ): VoiceCheckoutDraft => {
      let nextServings = baseDraft.servings;
      if (typeof aiTurn.servings === 'number' && aiTurn.servings >= 1) {
        nextServings = Math.min(
          Math.max(1, Math.round(aiTurn.servings)),
          Math.max(1, menu.stock)
        );
        setStagedServings((prev) => ({ ...prev, [menu.id]: nextServings }));
      }

      const validOptionIds = new Set(menu.options.map((o) => o.id));
      const removeOptSet = new Set(aiTurn.optionIdsToRemove ?? []);
      const addOptIds = (aiTurn.optionIdsToAdd ?? []).filter((id) =>
        validOptionIds.has(id)
      );
      const nextOptionIds = Array.from(
        new Set([
          ...(baseDraft.selectedOptionIds ?? []).filter(
            (id) => !removeOptSet.has(id)
          ),
          ...addOptIds,
        ])
      );
      if (addOptIds.length > 0 || removeOptSet.size > 0) {
        setStagedOptions((prev) => ({ ...prev, [menu.id]: nextOptionIds }));
      }

      const validExtraMap = new Map(storeOtherMenus.map((m) => [m.id, m]));
      const removeExtraSet = new Set(aiTurn.extraMenuIdsToRemove ?? []);
      let nextExtras = [...(baseDraft.extraItems ?? [])].filter(
        (it) => !removeExtraSet.has(it.menuId)
      );
      for (const extraId of aiTurn.extraMenuIdsToAdd ?? []) {
        const extraMenu = validExtraMap.get(extraId);
        if (!extraMenu) continue;
        const existingIdx = nextExtras.findIndex((it) => it.menuId === extraId);
        if (existingIdx === -1) {
          nextExtras.push({
            menuId: extraId,
            quantity: 1,
            selectedOptionIds: [],
          });
        } else {
          nextExtras = nextExtras.map((it, idx) =>
            idx === existingIdx
              ? {
                  ...it,
                  quantity: Math.min(extraMenu.stock, it.quantity + 1),
                }
              : it
          );
        }
      }

      return {
        ...baseDraft,
        servings: nextServings,
        selectedOptionIds: nextOptionIds,
        extraItems: nextExtras,
        deliveryMethod: aiTurn.deliveryMethod ?? baseDraft.deliveryMethod,
        paymentMethod: aiTurn.paymentMethod ?? baseDraft.paymentMethod,
        customerNote:
          typeof aiTurn.customerNote === 'string' && aiTurn.customerNote.trim()
            ? aiTurn.customerNote.trim()
            : baseDraft.customerNote,
      };
    };

    const sortMatchesByPivot = (
      matches: ReturnType<typeof evaluateRecommendations>['matches'],
      sortKind: 'cheaper' | 'faster' | 'top_rated' | 'low_fee'
    ) => {
      const sorted = [...matches];
      if (sortKind === 'cheaper') {
        sorted.sort((a, b) => a.estimatedTotal - b.estimatedTotal);
      } else if (sortKind === 'low_fee') {
        sorted.sort(
          (a, b) =>
            a.deliveryFee - b.deliveryFee || a.estimatedTotal - b.estimatedTotal
        );
      } else if (sortKind === 'faster') {
        sorted.sort((a, b) => a.effectiveMinutes - b.effectiveMinutes);
      } else {
        sorted.sort(
          (a, b) =>
            (b.store.rating ?? 4.8) - (a.store.rating ?? 4.8) ||
            (b.store.reviewCount ?? 0) - (a.store.reviewCount ?? 0)
        );
      }
      return sorted;
    };

    const handleSpecialRoute = (
      route:
        | 'events'
        | 'closing_sale'
        | 'errand'
        | 'b2b'
        | 'relay_coupon'
        | 'store_menus',
      customReply?: string,
      source: 'gemini' | 'rule' = 'rule'
    ): boolean => {
      if (route === 'store_menus' && activeStore) {
        const storeOtherMenus = (menusByStore.get(activeStore.id) ?? []).filter(
          (m) => !m.isSoldOut && m.stock > 0
        );
        if (storeOtherMenus.length > 0) {
          const previewText = storeOtherMenus
            .slice(0, 4)
            .map((m) => `${m.name}(${formatWon(getEffectiveMenuPrice(m))})`)
            .join(', ');
          const replyText =
            customReply ??
            `${activeStore.name}에는 총 ${storeOtherMenus.length}개 메뉴가 있어요: ${previewText}. 아래 카드나 '가게 메뉴' 버튼으로 함께 담아보세요!`;
          setMessages((prev) => [
            ...prev,
            {
              id: `b-storemenus-${Date.now() + 1}`,
              sender: 'bot',
              text: replyText,
              spokenText: replyText,
              matchedMenuIds: storeOtherMenus.slice(0, 4).map((m) => m.id),
              stagedMenuId: activeMenu?.id ?? storeOtherMenus[0].id,
              servings: 1,
              aiSource: source,
            },
          ]);
          return true;
        }
      }

      if (route === 'events') {
        const eventStoreIds = new Set([
          ...Array.from(activePromoByStore.keys()),
          ...Array.from(activeCouponByStore.keys()),
        ]);
        const candidateEventMenus = menus.filter((m) => {
          const st = storeMap.get(m.storeId);
          if (!st || !st.isOpen || m.isSoldOut || m.stock <= 0) return false;
          const hasOffer =
            eventStoreIds.has(st.id) || (m.closingDiscountPercent ?? 0) > 0;
          if (!hasOffer) return false;
          return (
            !hasDeliverableInArea ||
            isStoreDeliverableToLocation(st, activeLocation)
          );
        });
        const fallbackEventMenus =
          candidateEventMenus.length > 0
            ? candidateEventMenus
            : menus.filter((m) => {
                const st = storeMap.get(m.storeId);
                return (
                  Boolean(st?.isOpen) &&
                  !m.isSoldOut &&
                  m.stock > 0 &&
                  (eventStoreIds.has(m.storeId) ||
                    (m.closingDiscountPercent ?? 0) > 0)
                );
              });
        const topEventMenus = fallbackEventMenus.slice(0, 3);
        if (topEventMenus.length > 0) {
          const firstM = topEventMenus[0];
          const firstSt = storeMap.get(firstM.storeId);
          const evSpoken =
            customReply ??
            `${firstSt?.name ?? '인기 매장'} 등 가게 이벤트·쿠폰 혜택이 적용되는 메뉴 ${topEventMenus.length}곳을 찾았어요. 바로 주문할까요?`;
          setMessages((prev) => [
            ...prev,
            {
              id: `b-event-${Date.now() + 1}`,
              sender: 'bot',
              text:
                customReply ??
                `점주 자체 이벤트·쿠폰 또는 마감 할인이 진행 중인 가게 ${topEventMenus.length}곳을 찾았어요! 착한가격(매장 동일가)에 추가 혜택까지 받으실 수 있습니다.`,
              spokenText: evSpoken,
              matchedMenuIds: topEventMenus.map((m) => m.id),
              servings: 1,
              stagedMenuId: topEventMenus[0].id,
              aiSource: source,
            },
          ]);
          return true;
        }
      }

      if (route === 'closing_sale') {
        const closingMenus = menus
          .filter((m) => {
            const st = storeMap.get(m.storeId);
            return (
              Boolean(st?.isOpen) &&
              !m.isSoldOut &&
              m.stock > 0 &&
              (m.closingDiscountPercent ?? 0) > 0 &&
              (!hasDeliverableInArea ||
                (st ? isStoreDeliverableToLocation(st, activeLocation) : false))
            );
          })
          .slice(0, 3);

        const firstClosing = closingMenus[0];
        const firstClosingStore = firstClosing
          ? storeMap.get(firstClosing.storeId)
          : undefined;
        const closingSpoken =
          customReply ??
          (firstClosing && firstClosingStore
            ? `${activeLocation?.areaName ?? '동네'} 마감 특가 ${closingMenus.length}곳을 찾았어요. 1순위는 ${firstClosingStore.name} ${firstClosing.name} ${formatWon(getEffectiveMenuPrice(firstClosing))}입니다. 바로 결제할까요?`
            : '현재 지역 마감 특가가 잠시 소진되었어요. 다른 메뉴를 찾아드릴까요?');

        setMessages((prev) => [
          ...prev,
          {
            id: `b-closing-${Date.now() + 1}`,
            sender: 'bot',
            text:
              customReply ??
              (closingMenus.length > 0
                ? `지금 바로 배달 가능한 마감 특가(최대 30% 할인) 메뉴 ${closingMenus.length}곳을 찾았어요! 매장 동일가 기준에서 추가 할인되어 바로 결제하실 수 있어요.`
                : '현재 진행 중인 마감 특가 메뉴가 잠시 소진되었습니다. 대신 배달 가능한 일반 매장 동일가 인기 메뉴를 찾아드릴까요?'),
            spokenText: closingSpoken,
            matchedMenuIds: closingMenus.map((m) => m.id),
            servings: 1,
            stagedMenuId: closingMenus[0]?.id,
            aiSource: source,
          },
        ]);
        return true;
      }

      if (route === 'errand') {
        const errandText =
          customReply ??
          '동네 장보기·편의점 생필품·세탁소 수령 등 생활 심부름을 요청하시면 가까운 파트너와 바로 매칭해 드려요.';
        setMessages((prev) => [
          ...prev,
          {
            id: `b-errand-${Date.now() + 1}`,
            sender: 'bot',
            text: errandText,
            spokenText: errandText,
            actionLink: onOpenErrand
              ? {
                  label: '생활 심부름 요청하러 가기 →',
                  target: 'errand',
                }
              : undefined,
            aiSource: source,
          },
        ]);
        return true;
      }

      if (route === 'b2b') {
        const b2bText =
          customReply ??
          '오피스·회의 단체 주문은 원하는 시간 예약과 법인/개인카드·계좌이체 즉시 결제, 거래명세표 발급까지 한 번에 가능합니다.';
        setMessages((prev) => [
          ...prev,
          {
            id: `b-b2b-${Date.now() + 1}`,
            sender: 'bot',
            text: b2bText,
            spokenText: b2bText,
            actionLink: onOpenB2BMeal
              ? {
                  label: 'B2B 기업 단체 선주문 열기 →',
                  target: 'b2b',
                }
              : undefined,
            aiSource: source,
          },
        ]);
        return true;
      }

      if (route === 'relay_coupon') {
        const relayCandidate =
          menus.find((m) => {
            const st = storeMap.get(m.storeId);
            return (
              Boolean(st?.isOpen) &&
              !m.isSoldOut &&
              m.stock > 0 &&
              (st?.categoryGroup === '카페·디저트' ||
                st?.categoryGroup === '카페/디저트' ||
                st?.categoryGroup === '분식·야식' ||
                st?.categoryGroup === '분식/야식') &&
              (!hasDeliverableInArea ||
                (st ? isStoreDeliverableToLocation(st, activeLocation) : false))
            );
          }) ??
          menus.find((m) => {
            const st = storeMap.get(m.storeId);
            return (
              Boolean(st?.isOpen) &&
              !m.isSoldOut &&
              m.stock > 0 &&
              (!hasDeliverableInArea ||
                (st ? isStoreDeliverableToLocation(st, activeLocation) : false))
            );
          });

        const relayStore = relayCandidate
          ? storeMap.get(relayCandidate.storeId)
          : undefined;

        const relayText =
          customReply ??
          (relayCandidate && relayStore
            ? `배달 가능한 이웃 매장 '${relayStore.name}'에서 옆집 릴레이 1,000원 할인 쿠폰을 바로 쓰실 수 있어요!`
            : '인근 골목상권 릴레이 쿠폰 적용 가능한 매장을 확인해 보세요.');

        setMessages((prev) => [
          ...prev,
          {
            id: `b-relay-${Date.now() + 1}`,
            sender: 'bot',
            text: relayText,
            spokenText: relayText,
            matchedMenuIds: relayCandidate ? [relayCandidate.id] : [],
            servings: 1,
            stagedMenuId: relayCandidate?.id,
            actionLink:
              relayCandidate && onUseRelayCoupon
                ? {
                    label: `${relayStore?.name ?? '옆집 매장'} 릴레이 1,000원 할인 주문 →`,
                    relayMenuId: relayCandidate.id,
                  }
                : undefined,
            aiSource: source,
          },
        ]);
        return true;
      }

      return false;
    };

    // 2. Gemini-FIRST holistic sentence understanding
    const geminiAvailable =
      aiReady || hasGeminiApiKey() || (await checkServerGeminiAvailable());
    if (geminiAvailable && !aiReady) {
      setAiReady(true);
    }

    if (geminiAvailable && trimmed.length >= 1) {
      const recMenuIds =
        recommendedSpotlight?.menuIds ?? latestMatchedIds ?? [];
      const recommendedList = recMenuIds
        .slice(0, 3)
        .map((id, idx) => {
          const m = menuMap.get(id);
          const st = m ? storeMap.get(m.storeId) : undefined;
          if (!m || !st) return null;
          const qty = stagedServings[m.id] ?? activeCondition.servings ?? 1;
          return {
            index: idx,
            id: m.id,
            name: m.name,
            storeName: st.name,
            totalEstimate: getEffectiveMenuPrice(m) * qty + st.deliveryFee,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const focusedReviews = activeMenu
        ? reviews.filter((r) => r.menuId === activeMenu.id)
        : [];
      const activeStoreOtherMenus =
        activeMenu && activeStore
          ? getOtherStoreMenusFor(activeStore.id, activeMenu.id)
          : [];

      setAnalyzingStatus(
        buildAnalyzingStatus(trimmed, {
          inCheckout: Boolean(voiceCheckoutDraft),
          activeMenuName: activeMenu?.name,
          areaName: activeLocation?.areaName,
        })
      );
      setIsAnalyzing(true);
      isAnalyzingRef.current = true;
      let aiTurn: ChatTurnUnderstanding | null = null;
      try {
        aiTurn = await understandChatTurnWithAI({
          userInput: trimmed,
          recentMessages: messages.slice(-6).map((m) => ({
            sender: m.sender,
            text: m.text,
          })),
          activeAreaName: activeLocation?.areaName,
          inCheckoutConfirm: Boolean(voiceCheckoutDraft),
          currentDeliveryMethod:
            voiceCheckoutDraft?.deliveryMethod ?? 'partner_direct',
          currentPaymentMethod: voiceCheckoutDraft?.paymentMethod ?? 'kakaopay',
          activeEditPanel: activeCheckoutEditPanel,
          activeCondition,
          focusedMenu:
            activeMenu && activeStore
              ? {
                  id: activeMenu.id,
                  name: activeMenu.name,
                  storeName: activeStore.name,
                  pricePerPerson: getEffectiveMenuPrice(activeMenu),
                  deliveryFee: activeStore.deliveryFee,
                  estimatedMinutes:
                    activeMenu.estimatedMinutes +
                    (activeStore.extraPrepMinutes ?? 0),
                  servings:
                    voiceCheckoutDraft?.servings ??
                    stagedServings[activeMenu.id] ??
                    activeCondition.servings ??
                    1,
                  selectedOptionIds:
                    voiceCheckoutDraft?.selectedOptionIds ??
                    stagedOptions[activeMenu.id] ??
                    [],
                  options: activeMenu.options,
                  rating: activeStore.rating ?? 4.9,
                  reviewSnippet: focusedReviews[0]?.content.slice(0, 50),
                }
              : undefined,
          otherStoreMenus: activeStoreOtherMenus.map((m) => ({
            id: m.id,
            name: m.name,
            price: getEffectiveMenuPrice(m),
          })),
          recommendedList,
        });
      } finally {
        setIsAnalyzing(false);
        isAnalyzingRef.current = false;
      }

      if (aiTurn) {
        if (aiTurn.action === 'cancel_checkout') {
          setVoiceCheckoutDraft(null);
          setActiveCheckoutEditPanel('none');
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-cancel-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (aiTurn.action === 'confirm_checkout') {
          if (voiceCheckoutDraft) {
            const draftMenu = menuMap.get(voiceCheckoutDraft.menuId);
            const draftStore = draftMenu
              ? storeMap.get(draftMenu.storeId)
              : undefined;
            const otherMenus =
              draftMenu && draftStore
                ? getOtherStoreMenusFor(draftStore.id, draftMenu.id)
                : [];
            const updated = draftMenu
              ? applyCheckoutMutations(
                  voiceCheckoutDraft,
                  aiTurn,
                  draftMenu,
                  otherMenus
                )
              : {
                  ...voiceCheckoutDraft,
                  deliveryMethod:
                    aiTurn.deliveryMethod ?? voiceCheckoutDraft.deliveryMethod,
                  paymentMethod:
                    aiTurn.paymentMethod ?? voiceCheckoutDraft.paymentMethod,
                  servings:
                    aiTurn.servings && aiTurn.servings > 0
                      ? aiTurn.servings
                      : voiceCheckoutDraft.servings,
                  customerNote:
                    aiTurn.customerNote ?? voiceCheckoutDraft.customerNote,
                };
            executeVoiceOrder(updated);
            return;
          }
          if (activeMenu && activeStore) {
            const baseDraft: VoiceCheckoutDraft = {
              menuId: activeMenu.id,
              servings: Math.min(
                Math.max(
                  1,
                  stagedServings[activeMenu.id] ?? activeCondition.servings ?? 1
                ),
                Math.max(1, activeMenu.stock)
              ),
              selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
              paymentMethod: 'kakaopay',
              customerNote: defaultNote ?? '',
            };
            const updated = applyCheckoutMutations(
              baseDraft,
              aiTurn,
              activeMenu,
              activeStoreOtherMenus
            );
            openCheckoutDraftMessage(updated, aiTurn.replyText);
            return;
          }
        }

        if (aiTurn.action === 'order_current' && activeMenu && activeStore) {
          const baseDraft: VoiceCheckoutDraft = voiceCheckoutDraft ?? {
            menuId: activeMenu.id,
            servings: Math.min(
              Math.max(
                1,
                stagedServings[activeMenu.id] ?? activeCondition.servings ?? 1
              ),
              Math.max(1, activeMenu.stock)
            ),
            selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
            paymentMethod: 'kakaopay',
            customerNote: defaultNote ?? '',
          };
          const updated = applyCheckoutMutations(
            baseDraft,
            aiTurn,
            activeMenu,
            activeStoreOtherMenus
          );
          openCheckoutDraftMessage(updated, aiTurn.replyText);
          return;
        }

        if (
          (aiTurn.action === 'update_checkout' ||
            aiTurn.action === 'open_checkout_panel') &&
          (voiceCheckoutDraft || (activeMenu && activeStore))
        ) {
          const baseMenu =
            (voiceCheckoutDraft && menuMap.get(voiceCheckoutDraft.menuId)) ||
            activeMenu;
          const baseStore = baseMenu
            ? storeMap.get(baseMenu.storeId)
            : undefined;
          if (baseMenu && baseStore) {
            const baseDraft: VoiceCheckoutDraft = voiceCheckoutDraft ?? {
              menuId: baseMenu.id,
              servings: Math.min(
                Math.max(
                  1,
                  stagedServings[baseMenu.id] ?? activeCondition.servings ?? 1
                ),
                Math.max(1, baseMenu.stock)
              ),
              selectedOptionIds: stagedOptions[baseMenu.id] ?? [],
              paymentMethod: 'kakaopay',
              customerNote: defaultNote ?? '',
            };
            const otherMenus = getOtherStoreMenusFor(baseStore.id, baseMenu.id);
            const updated = applyCheckoutMutations(
              baseDraft,
              aiTurn,
              baseMenu,
              otherMenus
            );
            const nextSummary = buildVoiceCheckoutSummary(updated);
            const panel = aiTurn.editPanel ?? 'none';
            const spoken =
              aiTurn.action === 'open_checkout_panel' || !nextSummary
                ? aiTurn.replyText
                : `${aiTurn.replyText} 총 ${formatWon(nextSummary.finalTotal)} 바로 결제할까요?`;
            replyWithCheckoutDraft(
              updated,
              aiTurn.replyText,
              spoken,
              panel,
              'gemini'
            );
            return;
          }
        }

        if (aiTurn.action === 'toggle_option' && activeMenu && activeStore) {
          const baseDraft: VoiceCheckoutDraft = voiceCheckoutDraft ?? {
            menuId: activeMenu.id,
            servings: Math.min(
              Math.max(
                1,
                stagedServings[activeMenu.id] ?? activeCondition.servings ?? 1
              ),
              Math.max(1, activeMenu.stock)
            ),
            selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
            paymentMethod: 'kakaopay',
            customerNote: defaultNote ?? '',
          };
          const updated = applyCheckoutMutations(
            baseDraft,
            aiTurn,
            activeMenu,
            activeStoreOtherMenus
          );
          if (voiceCheckoutDraft) {
            openCheckoutDraftMessage(updated, aiTurn.replyText);
            return;
          }
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-opt-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              stagedMenuId: activeMenu.id,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (aiTurn.action === 'change_quantity' && activeMenu && activeStore) {
          const baseDraft: VoiceCheckoutDraft = voiceCheckoutDraft ?? {
            menuId: activeMenu.id,
            servings: Math.min(
              Math.max(
                1,
                stagedServings[activeMenu.id] ?? activeCondition.servings ?? 1
              ),
              Math.max(1, activeMenu.stock)
            ),
            selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
            paymentMethod: 'kakaopay',
            customerNote: defaultNote ?? '',
          };
          const updated = applyCheckoutMutations(
            baseDraft,
            aiTurn,
            activeMenu,
            activeStoreOtherMenus
          );
          if (voiceCheckoutDraft) {
            openCheckoutDraftMessage(updated, aiTurn.replyText);
            return;
          }
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-qty-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              stagedMenuId: activeMenu.id,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (
          aiTurn.action === 'pick_recommended' &&
          recommendedList.length > 0
        ) {
          const idx = Math.min(
            Math.max(0, aiTurn.pickedIndex ?? 0),
            recommendedList.length - 1
          );
          const picked = menuMap.get(recommendedList[idx].id);
          const pickedStore = picked ? storeMap.get(picked.storeId) : undefined;
          if (picked && pickedStore) {
            const baseDraft: VoiceCheckoutDraft = {
              menuId: picked.id,
              servings: Math.min(
                Math.max(
                  1,
                  stagedServings[picked.id] ?? activeCondition.servings ?? 1
                ),
                Math.max(1, picked.stock)
              ),
              selectedOptionIds: stagedOptions[picked.id] ?? [],
              paymentMethod: 'kakaopay',
              customerNote: defaultNote ?? '',
            };
            const otherMenus = getOtherStoreMenusFor(pickedStore.id, picked.id);
            const updated = applyCheckoutMutations(
              baseDraft,
              aiTurn,
              picked,
              otherMenus
            );
            openCheckoutDraftMessage(updated, aiTurn.replyText);
            return;
          }
        }

        if (aiTurn.action === 'switch_next') {
          if (recommendedSpotlight && recommendedSpotlight.menuIds.length > 1) {
            switchSpotlightIndex(recommendedSpotlight.activeIndex + 1);
            return;
          }
          const currentRecIdx = latestMatchedIds.findIndex(
            (id) => id === activeMenu?.id
          );
          const nextId =
            latestMatchedIds.length > 1
              ? latestMatchedIds[
                  (currentRecIdx + 1) % latestMatchedIds.length
                ]
              : undefined;
          const nextMenu = nextId ? menuMap.get(nextId) : undefined;
          if (nextMenu) {
            setMessages((prev) => [
              ...prev,
              {
                id: `b-ai-next-${Date.now() + 1}`,
                sender: 'bot',
                text: aiTurn.replyText,
                spokenText: aiTurn.replyText,
                stagedMenuId: nextMenu.id,
                aiSource: 'gemini',
              },
            ]);
            return;
          }
        }

        if (aiTurn.action === 'add_to_cart' && activeMenu) {
          const qty = Math.min(
            Math.max(1, aiTurn.servings ?? stagedServings[activeMenu.id] ?? 1),
            Math.max(1, activeMenu.stock)
          );
          const validOptionIds = new Set(activeMenu.options.map((o) => o.id));
          const removeSet = new Set(aiTurn.optionIdsToRemove ?? []);
          const addIds = (aiTurn.optionIdsToAdd ?? []).filter((id) =>
            validOptionIds.has(id)
          );
          const opts = Array.from(
            new Set([
              ...(stagedOptions[activeMenu.id] ?? []).filter(
                (id) => !removeSet.has(id)
              ),
              ...addIds,
            ])
          );
          onAddToCart?.(activeMenu.id, qty, opts);
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-cart-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              stagedMenuId: activeMenu.id,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (aiTurn.action === 'ask_menu_info' && activeMenu) {
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-info-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              stagedMenuId: activeMenu.id,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (aiTurn.action === 'special_route' && aiTurn.specialRoute) {
          const handled = handleSpecialRoute(
            aiTurn.specialRoute,
            aiTurn.replyText,
            'gemini'
          );
          if (handled) return;
        }

        if (aiTurn.action === 'chitchat') {
          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-chat-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: aiTurn.replyText,
              aiSource: 'gemini',
            },
          ]);
          return;
        }

        if (aiTurn.action === 'search_food' && aiTurn.searchCondition) {
          setVoiceCheckoutDraft(null);
          setActiveCheckoutEditPanel('none');
          const nextExcludes = aiTurn.searchCondition.excludeTags ?? [];
          const nextTags = (aiTurn.searchCondition.tags ?? []).filter(
            (t) => !nextExcludes.includes(t)
          );
          const nextCond: ParsedCondition = {
            rawInput: trimmed,
            servings: Math.max(
              1,
              aiTurn.searchCondition.servings ?? activeCondition.servings ?? 1
            ),
            tags: nextTags,
            excludeTags: nextExcludes,
            keywords: aiTurn.searchCondition.keywords ?? [],
            maxBudget:
              aiTurn.searchCondition.maxBudget !== undefined
                ? aiTurn.searchCondition.maxBudget
                : null,
            maxMinutes:
              aiTurn.searchCondition.maxMinutes !== undefined
                ? aiTurn.searchCondition.maxMinutes
                : null,
            unknownTokens: [],
            needsConfirmation: false,
          };
          setActiveCondition(nextCond);
          const evaluated = evaluateRecommendations(
            nextCond,
            stores,
            menus,
            activeLocation
          );
          const orderedMatches = aiTurn.pivotSort
            ? sortMatchesByPivot(evaluated.matches, aiTurn.pivotSort)
            : evaluated.matches;
          const topMatches = orderedMatches.slice(0, 3);
          const topIds = topMatches.map((m) => m.menu.id);

          if (topMatches[0]) {
            const firstMatch = topMatches[0];
            const firstQty = Math.min(
              nextCond.servings,
              Math.max(1, firstMatch.menu.stock)
            );
            setStagedServings((prev) => ({
              ...prev,
              [firstMatch.menu.id]: firstQty,
            }));

            if (aiTurn.autoOpenCheckout) {
              const otherMenus = getOtherStoreMenusFor(
                firstMatch.store.id,
                firstMatch.menu.id
              );
              const baseDraft: VoiceCheckoutDraft = {
                menuId: firstMatch.menu.id,
                servings: firstQty,
                selectedOptionIds: stagedOptions[firstMatch.menu.id] ?? [],
                deliveryMethod: aiTurn.deliveryMethod ?? 'partner_direct',
                paymentMethod: aiTurn.paymentMethod ?? 'kakaopay',
                customerNote: aiTurn.customerNote ?? defaultNote ?? '',
              };
              const updated = applyCheckoutMutations(
                baseDraft,
                aiTurn,
                firstMatch.menu,
                otherMenus
              );
              openCheckoutDraftMessage(
                updated,
                `${firstMatch.store.name} ${firstMatch.menu.name}을(를) 찾았어요.`
              );
              return;
            }
          }

          setMessages((prev) => [
            ...prev,
            {
              id: `b-ai-search-${Date.now() + 1}`,
              sender: 'bot',
              text: aiTurn.replyText,
              spokenText: topMatches[0]
                ? `${aiTurn.replyText} ${topMatches[0].store.name} ${topMatches[0].menu.name}, ${
                    (topMatches[0].packagingFee ?? 0) > 0
                      ? '배달·포장비 포함'
                      : '배달비 포함'
                  } ${formatWon(topMatches[0].estimatedTotal)}입니다. 이 메뉴로 주문할까요?`
                : aiTurn.replyText,
              parsed: nextCond,
              matchedMenuIds: topIds,
              servings: nextCond.servings,
              stagedMenuId: topIds[0],
              isEmptyRelaxPrompt: topMatches.length === 0,
              aiSource: 'gemini',
            },
          ]);
          return;
        }
      }
    }

    // 3. Offline / Rule-based fallback when Gemini is unavailable
    if (
      recommendedSpotlight &&
      recommendedSpotlight.menuIds.length > 1 &&
      /(다음\s*메뉴|다음\s*거|넘겨\s*줘|옆에\s*거)/.test(trimmed)
    ) {
      switchSpotlightIndex(recommendedSpotlight.activeIndex + 1);
      return;
    }

    const hasDishCategory = parsedInline.tags.some((t) =>
      DISH_CATEGORY_TAGS.has(t)
    );
    const hasFoodPreference =
      hasDishCategory ||
      parsedInline.tags.length > 0 ||
      (parsedInline.excludeTags?.length ?? 0) > 0;
    const matchesCurrentStagedDish =
      Boolean(activeMenu) &&
      parsedInline.tags.some(
        (t) =>
          DISH_CATEGORY_TAGS.has(t) &&
          (activeMenu!.tags.includes(t) ||
            activeMenu!.name.includes(t) ||
            (activeStore?.category ?? '').includes(t))
      );

    // Pivot intents (cheaper / faster / higher rating / lower delivery fee)
    const isCheaperPivot = /(더\s*싼|저렴|가성비|싸게|비싸|만원\s*이하)/.test(
      trimmed
    );
    const isFasterPivot = /(더\s*빠른|빨리\s*오|배달\s*빠른|급해)/.test(trimmed);
    const isTopRatedPivot = /(리뷰\s*좋은|평점\s*높은|인기\s*많은|별점)/.test(
      trimmed
    );
    const isLowFeePivot = /(배달비\s*싼|배달비\s*적은|배달비\s*무료|배달팁\s*싼)/.test(
      trimmed
    );

    if (
      (isCheaperPivot || isFasterPivot || isTopRatedPivot || isLowFeePivot) &&
      !hasDishCategory
    ) {
      setVoiceCheckoutDraft(null);
      const localEval = evaluateRecommendations(
        {
          rawInput: '',
          servings: Math.max(1, activeCondition.servings || 1),
          tags: [],
          excludeTags: activeCondition.excludeTags ?? [],
          maxBudget: /(만원\s*이하)/.test(trimmed) ? 10000 : null,
          maxMinutes: null,
          unknownTokens: [],
          needsConfirmation: false,
        },
        stores,
        menus,
        activeLocation
      );

      const pivotKind = isCheaperPivot
        ? 'cheaper'
        : isLowFeePivot
          ? 'low_fee'
          : isFasterPivot
            ? 'faster'
            : 'top_rated';
      const pivotLabel =
        pivotKind === 'cheaper'
          ? '가성비 좋은 부담 적은'
          : pivotKind === 'low_fee'
            ? '배달비가 가장 낮은'
            : pivotKind === 'faster'
              ? '가장 빨리 도착하는'
              : '리뷰와 평점이 가장 높은';
      const sorted = sortMatchesByPivot(localEval.matches, pivotKind);

      const topPicks = sorted.slice(0, 3);
      if (topPicks[0]) {
        setStagedServings((prev) => ({
          ...prev,
          [topPicks[0].menu.id]: Math.min(
            topPicks[0].servings,
            Math.max(1, topPicks[0].menu.stock)
          ),
        }));
      }
      const pivotSpoken = topPicks[0]
        ? `${activeLocation?.areaName ?? '내 주변'}에서 ${pivotLabel} 곳 1순위는 ${topPicks[0].store.name}의 ${topPicks[0].menu.name}, ${
            (topPicks[0].packagingFee ?? 0) > 0
              ? '배달·포장비 포함'
              : '배달비 포함'
          } ${formatWon(topPicks[0].estimatedTotal)}, 약 ${topPicks[0].effectiveMinutes}분입니다. 이 메뉴로 주문할까요, 다른 후보도 들어보실래요?`
        : '현재 배달 가능한 매장 중에서 다시 조건을 맞춰 찾아볼까요?';

      setMessages((prev) => [
        ...prev,
        {
          id: `b-pivot-${Date.now() + 1}`,
          sender: 'bot',
          text: topPicks[0]
            ? `${activeLocation?.areaName ?? '내 주변'} ${pivotLabel} 배달 가능 메뉴 ${topPicks.length}곳을 다시 골라드렸어요.`
            : '현재 지역 배달 가능 매장 중 조건에 맞는 메뉴가 부족해요.',
          spokenText: pivotSpoken,
          matchedMenuIds: topPicks.map((m) => m.menu.id),
          servings: topPicks[0]?.servings ?? 1,
          stagedMenuId: topPicks[0]?.menu.id,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    // Rule checkout confirmation & conversational field editing
    if (voiceCheckoutDraft) {
      const curSummary = buildVoiceCheckoutSummary(voiceCheckoutDraft);
      const isSearchIntent = /(추천|찾아|검색|보여\s*줘|다른\s*음식)/.test(
        trimmed
      );
      const isCancel =
        /(결제\s*취소|주문\s*취소|취소|그만|잠깐|안\s*할|다른\s*거|아니)/.test(
          trimmed
        );

      if (hasDishCategory && !matchesCurrentStagedDish) {
        setVoiceCheckoutDraft(null);
        setActiveCheckoutEditPanel('none');
      } else if (isCancel) {
        setVoiceCheckoutDraft(null);
        setActiveCheckoutEditPanel('none');
        setMessages((prev) => [
          ...prev,
          {
            id: `b-cancel-${Date.now() + 1}`,
            sender: 'bot',
            text: '네, 결제를 취소했어요. 다른 어떤 음식을 찾아드릴까요?',
            spokenText: '네, 결제를 취소했어요. 다른 어떤 음식을 찾아드릴까요?',
            aiSource: 'rule',
          },
        ]);
        return;
      } else if (curSummary) {
        const otherStoreMenus = getOtherStoreMenusFor(
          curSummary.store.id,
          curSummary.menu.id
        );
        const cleanInput = trimmed.replace(/\s+/g, '').toLowerCase();

        // A. Close active inline panel
        if (
          activeCheckoutEditPanel !== 'none' &&
          /^(완료|다\s*골랐|됐어|닫아|그만|확인)$/.test(trimmed)
        ) {
          const spoken = `네, 반영된 내용으로 총 ${formatWon(curSummary.finalTotal)} 바로 결제할까요?`;
          replyWithCheckoutDraft(
            voiceCheckoutDraft,
            `${spoken} (예: "네, 결제해줘", "결제 수단", "배송방식")`,
            spoken,
            'none'
          );
          return;
        }

        // B. Compound mutations (delivery, payment, extra item, servings, options, note)
        let updatedDraft: VoiceCheckoutDraft = { ...voiceCheckoutDraft };
        let mutated = false;
        const changeNotes: string[] = [];

        const directDelivery = detectDeliveryMethodFromSpeech(trimmed);
        const ordinalDeliveryIdx =
          activeCheckoutEditPanel === 'delivery'
            ? extractOrdinalIndex(trimmed, DELIVERY_METHOD_OPTIONS.length)
            : null;
        const chosenDelivery =
          directDelivery ??
          (ordinalDeliveryIdx !== null
            ? DELIVERY_METHOD_OPTIONS[ordinalDeliveryIdx].id
            : null);
        if (chosenDelivery) {
          updatedDraft = { ...updatedDraft, deliveryMethod: chosenDelivery };
          mutated = true;
          changeNotes.push(getDeliveryMethodMeta(chosenDelivery).label);
        }

        const directPayment = detectPaymentMethodFromSpeech(trimmed);
        const ordinalPaymentIdx =
          activeCheckoutEditPanel === 'payment'
            ? extractOrdinalIndex(trimmed, paymentOptions.length)
            : null;
        const chosenPayment =
          directPayment ??
          (ordinalPaymentIdx !== null
            ? paymentOptions[ordinalPaymentIdx].id
            : null);
        if (chosenPayment) {
          updatedDraft = { ...updatedDraft, paymentMethod: chosenPayment };
          mutated = true;
          const payOpt =
            paymentOptions.find((p) => p.id === chosenPayment) ??
            paymentOptions[0];
          changeNotes.push(payOpt.label);
        }

        const ordinalExtraIdx =
          activeCheckoutEditPanel === 'extras'
            ? extractOrdinalIndex(trimmed, Math.min(4, otherStoreMenus.length))
            : null;
        const namedExtra =
          ordinalExtraIdx !== null
            ? otherStoreMenus[ordinalExtraIdx]
            : otherStoreMenus.find((m) => {
                const cleanName = m.name.replace(/\s+/g, '').toLowerCase();
                return (
                  cleanInput.includes(cleanName) ||
                  (cleanInput.length >= 2 && cleanName.includes(cleanInput))
                );
              });
        if (namedExtra && !isSearchIntent) {
          const isRemove = /(빼|제외|취소|삭제)/.test(trimmed);
          const list = updatedDraft.extraItems ?? [];
          const existingIdx = list.findIndex(
            (it) => it.menuId === namedExtra.id
          );
          const nextExtras = isRemove
            ? existingIdx === -1
              ? list
              : list
                  .map((it, idx) =>
                    idx === existingIdx
                      ? { ...it, quantity: it.quantity - 1 }
                      : it
                  )
                  .filter((it) => it.quantity > 0)
            : existingIdx === -1
              ? [
                  ...list,
                  {
                    menuId: namedExtra.id,
                    quantity: 1,
                    selectedOptionIds: [],
                  },
                ]
              : list.map((it, idx) =>
                  idx === existingIdx
                    ? {
                        ...it,
                        quantity: Math.min(namedExtra.stock, it.quantity + 1),
                      }
                    : it
                );
          updatedDraft = { ...updatedDraft, extraItems: nextExtras };
          mutated = true;
          changeNotes.push(
            isRemove ? `${namedExtra.name} 제외` : `${namedExtra.name} 추가`
          );
        }

        if (!isSearchIntent) {
          const explicitQty = extractExplicitQuantity(trimmed);
          const bareQtyMatch =
            activeCheckoutEditPanel === 'options'
              ? trimmed.match(/^(\d{1,2})$/)
              : null;
          const isStepUp =
            /(수량\s*늘|수량\s*올|하나\s*더|한\s*개\s*더|1인분\s*더)/.test(
              trimmed
            ) ||
            (activeCheckoutEditPanel === 'options' &&
              /^(더|늘려|추가|\+)$/.test(trimmed));
          const isStepDown =
            /(수량\s*줄|수량\s*내|하나\s*빼|한\s*개\s*빼|하나\s*줄)/.test(
              trimmed
            ) ||
            (activeCheckoutEditPanel === 'options' &&
              /^(줄여|빼|-)$/.test(trimmed));

          const targetQty =
            explicitQty ??
            (bareQtyMatch ? parseInt(bareQtyMatch[1], 10) : null) ??
            (isStepUp
              ? updatedDraft.servings + 1
              : isStepDown
                ? updatedDraft.servings - 1
                : null);
          if (targetQty !== null && targetQty >= 1 && targetQty <= 20) {
            const clampedQty = Math.min(
              Math.max(1, targetQty),
              Math.max(1, curSummary.menu.stock)
            );
            setStagedServings((prev) => ({
              ...prev,
              [curSummary.menu.id]: clampedQty,
            }));
            updatedDraft = { ...updatedDraft, servings: clampedQty };
            mutated = true;
            changeNotes.push(`${clampedQty}인분`);
          }

          const clearOptions =
            /(옵션\s*빼|옵션\s*없|기본으로|옵션\s*초기화)/.test(trimmed);
          const ordinalOptionIdx =
            activeCheckoutEditPanel === 'options'
              ? extractOrdinalIndex(trimmed, curSummary.menu.options.length)
              : null;
          const matchedOptions = curSummary.menu.options.filter((opt, idx) => {
            if (ordinalOptionIdx === idx) return true;
            const cleanOpt = opt.name.replace(/\s+/g, '').toLowerCase();
            return (
              cleanInput.includes(cleanOpt) ||
              (cleanInput.length >= 2 && cleanOpt.includes(cleanInput))
            );
          });
          if (clearOptions || matchedOptions.length > 0) {
            const isRemoveOpt = /(빼|제외|취소)/.test(trimmed);
            let nextOptIds: string[];
            if (clearOptions) {
              nextOptIds = [];
              changeNotes.push('기본 옵션');
            } else if (isRemoveOpt) {
              const removeSet = new Set(matchedOptions.map((o) => o.id));
              nextOptIds = updatedDraft.selectedOptionIds.filter(
                (id) => !removeSet.has(id)
              );
              changeNotes.push(
                `${matchedOptions.map((o) => o.name).join(', ')} 제외`
              );
            } else {
              const set = new Set(updatedDraft.selectedOptionIds);
              for (const opt of matchedOptions) {
                if (ordinalOptionIdx !== null && set.has(opt.id)) {
                  set.delete(opt.id);
                } else {
                  set.add(opt.id);
                }
              }
              nextOptIds = Array.from(set);
              changeNotes.push(
                `${matchedOptions.map((o) => o.name).join(', ')} 반영`
              );
            }
            setStagedOptions((prev) => ({
              ...prev,
              [curSummary.menu.id]: nextOptIds,
            }));
            updatedDraft = { ...updatedDraft, selectedOptionIds: nextOptIds };
            mutated = true;
          }
        }

        const isNoteEdit = /(문\s*앞|벨|노크|조심히|전화|요청|적어)/.test(
          trimmed
        );
        if (isNoteEdit) {
          updatedDraft = { ...updatedDraft, customerNote: trimmed };
          mutated = true;
          changeNotes.push('요청사항');
        }

        const isConfirm =
          /^(네|예|응|어|좋아|오케이|ok|확인|진행|결제|결재|주문|그대로)/.test(
            trimmed.toLowerCase()
          ) ||
          /(결제\s*해|결재\s*해|주문\s*해|진행\s*해|바로\s*결제|그대로\s*결제|그렇게\s*해|해\s*줘|할게)/.test(
            trimmed
          );

        if (isConfirm && !isNoteEdit) {
          executeVoiceOrder(updatedDraft);
          return;
        }

        if (mutated) {
          const nextSummary = buildVoiceCheckoutSummary(updatedDraft);
          const totalText = nextSummary
            ? formatWon(nextSummary.finalTotal)
            : formatWon(curSummary.finalTotal);
          const spoken = `${changeNotes.join(', ')} 내용을 반영했어요. 총 ${totalText} 바로 결제할까요?`;
          replyWithCheckoutDraft(
            updatedDraft,
            `${spoken} (예: "네, 결제해줘", "결제 수단", "배송방식")`,
            spoken,
            'none'
          );
          return;
        }

        if (
          /(배송\s*방식|배달\s*방식|배송\s*바꿔|배송\s*변경|배달\s*바꿔|배송\s*선택)/.test(
            trimmed
          )
        ) {
          const text =
            '배송 방식을 열어드렸어요. 예: "동네 파트너", "자동 묶음배송", "한집 빠른배송" 또는 "2번"처럼 말씀해 보세요.';
          const spoken =
            '배송 방식을 열어드렸어요. 동네 파트너 배송, 자동 묶음배송, 한집 빠른배송 중 어떤 걸로 하실까요?';
          replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'delivery');
          return;
        }
        if (
          /(결제\s*수단|결제\s*방법|결제\s*방식|결제\s*바꿔|결제\s*변경)/.test(
            trimmed
          )
        ) {
          const text =
            '결제 수단을 열어드렸어요. 예: "토스페이", "네이버페이", "등록카드" 또는 "2번"처럼 말씀해 보세요.';
          const spoken =
            '결제 수단을 열어드렸어요. 카카오페이, 토스페이, 네이버페이, 등록카드 중에서 편한 걸 말씀해 주세요.';
          replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'payment');
          return;
        }
        if (
          /(메뉴\s*추가|다른\s*메뉴|추가\s*메뉴|사이드\s*추가|더\s*담)/.test(
            trimmed
          )
        ) {
          if (otherStoreMenus.length > 0) {
            const topNames = otherStoreMenus
              .slice(0, 3)
              .map((m) => m.name)
              .join(', ');
            const text = `${curSummary.store.name}의 추가 메뉴를 열어드렸어요. 예: "${otherStoreMenus[0].name}", "1번"처럼 말씀해 보세요.`;
            const spoken = `${curSummary.store.name}의 추가 메뉴를 열어드렸어요. ${topNames} 중에서 어떤 메뉴를 담을까요?`;
            replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'extras');
          } else {
            const spoken = `${curSummary.store.name}에 함께 추가할 다른 메뉴가 없어요. 이대로 바로 결제할까요?`;
            replyWithCheckoutDraft(
              voiceCheckoutDraft,
              `${spoken} (예: "네, 결제해줘", "배송방식")`,
              spoken,
              'none'
            );
          }
          return;
        }
        if (!isSearchIntent && /(수량|개수|인분\s*바꿔|인분\s*변경)/.test(trimmed)) {
          const text = `수량·옵션 창을 열어드렸어요. 현재 ${voiceCheckoutDraft.servings}인분이에요. 예: "2인분", "하나 더", "하나 빼줘"처럼 말씀해 보세요.`;
          const spoken = `수량·옵션 창을 열어드렸어요. 현재 ${voiceCheckoutDraft.servings}인분인데 몇 인분으로 바꿀까요?`;
          replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'options');
          return;
        }
        if (!isSearchIntent && /(옵션|토핑)/.test(trimmed)) {
          if (curSummary.menu.options.length > 0) {
            const optNames = curSummary.menu.options
              .map((o) => o.name)
              .join(', ');
            const text = `추가 옵션을 열어드렸어요. 예: "${curSummary.menu.options[0].name}", "옵션 빼줘", "1번"처럼 말씀해 보세요.`;
            const spoken = `추가 옵션을 열어드렸어요. ${optNames} 중에서 원하시는 옵션을 말씀해 주세요.`;
            replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'options');
          } else {
            const text =
              '이 메뉴는 별도 추가 옵션이 없어요. 예: "2인분", "네, 결제해줘"처럼 말씀해 보세요.';
            const spoken =
              '이 메뉴는 별도 추가 옵션이 없어요. 수량을 바꾸시겠어요, 아니면 바로 결제할까요?';
            replyWithCheckoutDraft(voiceCheckoutDraft, text, spoken, 'options');
          }
          return;
        }

        if (hasFoodPreference && !matchesCurrentStagedDish) {
          setVoiceCheckoutDraft(null);
          setActiveCheckoutEditPanel('none');
        } else {
          const rePrompt = `${curSummary.paymentOption.label}로 최종 ${formatWon(curSummary.finalTotal)} 결제할까요? 다른 음식을 원하시면 메뉴명을, 결제를 진행하려면 결제해줘라고 말씀해 주세요.`;
          setMessages((prev) => [
            ...prev,
            {
              id: `b-reask-${Date.now() + 1}`,
              sender: 'bot',
              text: rePrompt,
              spokenText: rePrompt,
              checkoutDraftSnapshot: voiceCheckoutDraft,
              aiSource: 'rule',
            },
          ]);
          return;
        }
      }
    } else if (
      activeMenu &&
      activeStore &&
      !hasFoodPreference &&
      !/(추천|찾아|검색|보여\s*줘)/.test(trimmed) &&
      /(배송\s*방식|배달\s*방식|결제\s*수단|결제\s*방법|메뉴\s*추가|수량|옵션)/.test(
        trimmed
      )
    ) {
      const targetPanel: CheckoutEditPanel = /(배송\s*방식|배달\s*방식)/.test(
        trimmed
      )
        ? 'delivery'
        : /(결제\s*수단|결제\s*방법)/.test(trimmed)
          ? 'payment'
          : /(메뉴\s*추가)/.test(trimmed)
            ? 'extras'
            : 'options';
      const qty = Math.min(
        Math.max(
          1,
          stagedServings[activeMenu.id] ?? activeCondition.servings ?? 1
        ),
        Math.max(1, activeMenu.stock)
      );
      const initialDraft: VoiceCheckoutDraft = {
        menuId: activeMenu.id,
        servings: qty,
        selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
        paymentMethod: 'kakaopay',
        customerNote: defaultNote ?? '',
      };
      const panelLabel =
        targetPanel === 'delivery'
          ? '배송 방식'
          : targetPanel === 'payment'
            ? '결제 수단'
            : targetPanel === 'extras'
              ? '메뉴 추가'
              : '수량 및 옵션';
      const panelExample =
        targetPanel === 'delivery'
          ? '예: "동네 파트너", "자동 묶음배송", "한집 빠른배송"'
          : targetPanel === 'payment'
            ? '예: "토스페이", "네이버페이", "등록카드"'
            : targetPanel === 'extras'
              ? '예: "1번", "공기밥 추가"'
              : '예: "2인분", "하나 더"';
      const text = `${activeMenu.name} 주문 확인과 함께 ${panelLabel} 선택을 열어드렸어요. (${panelExample})`;
      const spoken = `${activeMenu.name} 주문 확인과 함께 ${panelLabel} 선택을 열어드렸어요. 원하시는 내용을 말씀해 주세요.`;
      replyWithCheckoutDraft(initialDraft, text, spoken, targetPanel);
      return;
    }

    // 1-2. Ask about other menus inside the currently active store
    if (
      activeStore &&
      /(이\s*가게|여기|해당\s*가게|상점)\s*(?:의\s*)?(?:다른\s*메뉴|전체\s*메뉴|메뉴\s*(?:뭐|보여|알려)|사이드)/.test(
        trimmed
      )
    ) {
      if (handleSpecialRoute('store_menus')) return;
    }

    // 2. Ask about other recommended choices or reject current choice
    if (
      !hasDishCategory &&
      /(이거\s*말고|그거\s*말고|다른\s*거|딴\s*거|다른\s*음식|다른\s*메뉴|별로|싫어|나머지|2번\s*뭐|두\s*번째\s*뭐|3번\s*뭐|세\s*번째\s*뭐|다른\s*건\s*뭐)/.test(
        trimmed
      )
    ) {
      if (latestMatchedIds.length > 1) {
        const currentFocusId = recommendedSpotlight
          ? recommendedSpotlight.menuIds[recommendedSpotlight.activeIndex]
          : activeMenu?.id;
        const curIdx = currentFocusId
          ? latestMatchedIds.indexOf(currentFocusId)
          : 0;
        const nextIdx =
          /(세\s*번째|3번)/.test(trimmed) && latestMatchedIds.length > 2
            ? 2
            : (Math.max(0, curIdx) + 1) % latestMatchedIds.length;
        const nextMenu = menuMap.get(latestMatchedIds[nextIdx]);
        const nextStore = nextMenu ? storeMap.get(nextMenu.storeId) : undefined;

        if (nextMenu && nextStore) {
          const servings =
            recommendedSpotlight?.servings ??
            Math.max(1, activeCondition.servings || 1);
          const total =
            getEffectiveMenuPrice(nextMenu) * servings + nextStore.deliveryFee;
          const eta = nextMenu.estimatedMinutes + (nextStore.extraPrepMinutes ?? 0);
          const reasonPart = nextMenu.aiReason ? `${nextMenu.aiReason} ` : '';
          const replyText = `${nextIdx + 1}순위 추천 ${nextStore.name}의 ${nextMenu.name}은 어떠세요? ${reasonPart}배달비 포함 ${formatWon(total)}, 약 ${eta}분 도착입니다. 이 메뉴로 주문할까요?`;

          setStagedServings((prev) => ({
            ...prev,
            [nextMenu.id]: Math.min(servings, Math.max(1, nextMenu.stock)),
          }));
          if (recommendedSpotlight) {
            setRecommendedSpotlight({
              msgId: `b-next-${Date.now() + 1}`,
              menuIds: latestMatchedIds,
              activeIndex: nextIdx,
              explanation: replyText,
              servings,
            });
          }
          setMessages((prev) => [
            ...prev,
            {
              id: `b-next-${Date.now() + 1}`,
              sender: 'bot',
              text: replyText,
              spokenText: replyText,
              matchedMenuIds: latestMatchedIds,
              stagedMenuId: nextMenu.id,
              servings,
              aiSource: 'rule',
            },
          ]);
          return;
        }
      }

      // Fallback: find brand-new deliverable alternatives excluding current activeMenu
      const freshEval = evaluateRecommendations(
        {
          rawInput: '',
          servings: Math.max(1, activeCondition.servings || 1),
          tags: [],
          excludeTags: activeCondition.excludeTags ?? [],
          maxBudget: activeCondition.maxBudget,
          maxMinutes: activeCondition.maxMinutes,
          unknownTokens: [],
          needsConfirmation: false,
        },
        stores,
        menus,
        activeLocation
      );
      const freshPicks = freshEval.matches
        .filter((m) => m.menu.id !== activeMenu?.id)
        .slice(0, 3);
      if (freshPicks.length > 0) {
        const pick = freshPicks[0];
        const freshIds = freshPicks.map((p) => p.menu.id);
        const replyText = `그럼 다른 메뉴로 ${pick.store.name}의 ${pick.menu.name} 추천드릴게요. ${
          (pick.packagingFee ?? 0) > 0 ? '배달·포장비 포함' : '배달비 포함'
        } ${formatWon(pick.estimatedTotal)}, 약 ${pick.effectiveMinutes}분 도착입니다. 이건 어떠세요?`;
        setStagedServings((prev) => ({
          ...prev,
          [pick.menu.id]: Math.min(
            Math.max(1, activeCondition.servings || 1),
            Math.max(1, pick.menu.stock)
          ),
        }));
        setMessages((prev) => [
          ...prev,
          {
            id: `b-alt-${Date.now() + 1}`,
            sender: 'bot',
            text: replyText,
            spokenText: replyText,
            matchedMenuIds: freshIds,
            stagedMenuId: pick.menu.id,
            servings: Math.max(1, activeCondition.servings || 1),
            aiSource: 'rule',
          },
        ]);
        return;
      }
    }

    // 2-1. Direct Q&A about the currently focused/staged menu (ETA / price / reviews)
    if (activeMenu && activeStore && !hasDishCategory) {
      const qty =
        stagedServings[activeMenu.id] ??
        Math.max(1, activeCondition.servings || 1);
      const effectivePrice = getEffectiveMenuPrice(activeMenu);
      const total = effectivePrice * qty + activeStore.deliveryFee;
      const eta =
        activeMenu.estimatedMinutes + (activeStore.extraPrepMinutes ?? 0);

      if (/(몇\s*분|언제\s*와|오래\s*걸려|도착\s*시간|배달\s*시간)/.test(trimmed)) {
        const etaReply = `${activeStore.name} ${activeMenu.name}은 지금 주문하시면 약 ${eta}분 안에 도착 예정입니다. 바로 주문할까요?`;
        setMessages((prev) => [
          ...prev,
          {
            id: `b-eta-${Date.now() + 1}`,
            sender: 'bot',
            text: etaReply,
            spokenText: etaReply,
            stagedMenuId: activeMenu.id,
            aiSource: 'rule',
          },
        ]);
        return;
      }

      if (/(배달비\s*얼마|배달팁\s*얼마|얼마야|가격이?\s*어떻)/.test(trimmed)) {
        const feeText =
          activeStore.deliveryFee === 0
            ? '무료'
            : formatWon(activeStore.deliveryFee);
        const priceReply = `${activeMenu.name}은 1인분 ${formatWon(effectivePrice)}이고 배달비는 ${feeText}예요. ${qty}인분 합계 ${formatWon(total)}입니다. 주문 진행할까요?`;
        setMessages((prev) => [
          ...prev,
          {
            id: `b-price-${Date.now() + 1}`,
            sender: 'bot',
            text: priceReply,
            spokenText: priceReply,
            stagedMenuId: activeMenu.id,
            aiSource: 'rule',
          },
        ]);
        return;
      }

      if (/(리뷰\s*어때|후기\s*어때|평점\s*몇|맛있어|괜찮아)/.test(trimmed)) {
        const menuReviews = reviews.filter((r) => r.menuId === activeMenu.id);
        const topRev = menuReviews[0];
        const revSnippet = topRev
          ? ` 최근 후기에는 "${topRev.content.slice(0, 42)}"라고 적혀 있어요.`
          : '';
        const revReply = `${activeStore.name} 평점은 ${(activeStore.rating ?? 4.9).toFixed(1)}점이고 리뷰는 ${menuReviews.length}건입니다.${revSnippet} 이 메뉴로 주문할까요?`;
        setMessages((prev) => [
          ...prev,
          {
            id: `b-rev-${Date.now() + 1}`,
            sender: 'bot',
            text: revReply,
            spokenText: revReply,
            stagedMenuId: activeMenu.id,
            aiSource: 'rule',
          },
        ]);
        return;
      }
    }

    // 3. Pick by ordinal (1st / 2nd / 3rd) or menu/store name match
    let pickedMenu: MenuItem | undefined;
    if (latestMatchedIds.length > 0 && /(첫\s*번째|1번|1순위|맨\s*앞)/.test(trimmed)) {
      pickedMenu = menuMap.get(latestMatchedIds[0]);
    } else if (
      latestMatchedIds.length > 1 &&
      /(두\s*번째|2번|2순위)/.test(trimmed)
    ) {
      pickedMenu = menuMap.get(latestMatchedIds[1]);
    } else if (
      latestMatchedIds.length > 2 &&
      /(세\s*번째|3번|3순위)/.test(trimmed)
    ) {
      pickedMenu = menuMap.get(latestMatchedIds[2]);
    } else if (latestMatchedIds.length > 0 && !hasDishCategory) {
      const compactInput = trimmed.replace(/\s+/g, '').toLowerCase();
      for (const id of latestMatchedIds) {
        const candidate = menuMap.get(id);
        const st = candidate ? storeMap.get(candidate.storeId) : undefined;
        if (!candidate || !st) continue;
        const mKey = candidate.name.replace(/\s+/g, '').toLowerCase();
        const sKey = st.name.replace(/\s+/g, '').toLowerCase();
        if (
          (mKey.length >= 2 && compactInput.includes(mKey)) ||
          (sKey.length >= 2 && compactInput.includes(sKey))
        ) {
          pickedMenu = candidate;
          break;
        }
      }
    }

    if (pickedMenu) {
      const pickedStore = storeMap.get(pickedMenu.storeId);
      const qty = Math.min(
        Math.max(1, stagedServings[pickedMenu.id] ?? activeCondition.servings ?? 1),
        Math.max(1, pickedMenu.stock)
      );
      setStagedServings((prev) => ({ ...prev, [pickedMenu!.id]: qty }));
      const totalEst =
        getEffectiveMenuPrice(pickedMenu) * qty +
        (pickedStore?.deliveryFee ?? 0);
      const msg = `${pickedStore?.name ?? ''} ${pickedMenu.name} ${qty}인분, 배달비 포함 ${formatWon(totalEst)}으로 골랐어요. 수량이나 옵션을 바꿀까요, 바로 결제할까요?`;
      setMessages((prev) => [
        ...prev,
        {
          id: `b-choose-${Date.now() + 1}`,
          sender: 'bot',
          text: msg,
          spokenText: msg,
          stagedMenuId: pickedMenu!.id,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    // 4. Query or toggle options on the active staged menu
    if (activeMenu && activeStore && (!hasDishCategory || matchesCurrentStagedDish)) {
      if (/(옵션\s*뭐|추가\s*뭐|토핑\s*뭐)/.test(trimmed)) {
        const optReply =
          activeMenu.options.length > 0
            ? `${activeMenu.name} 선택 가능 옵션은 ${activeMenu.options
                .map((o) => `${o.name} ${formatWon(o.priceDelta)}`)
                .join(', ')}입니다. 추가할 옵션을 말씀해 주세요.`
            : `${activeMenu.name}에는 별도 추가 옵션이 없어요. 바로 결제할까요?`;
        setMessages((prev) => [
          ...prev,
          {
            id: `b-opts-${Date.now() + 1}`,
            sender: 'bot',
            text: optReply,
            spokenText: optReply,
            stagedMenuId: activeMenu.id,
            aiSource: 'rule',
          },
        ]);
        return;
      }

      const compactInput = trimmed.replace(/\s+/g, '').toLowerCase();
      const matchedOpt = activeMenu.options.find((opt) => {
        const optKey = opt.name.replace(/\s+/g, '').toLowerCase();
        return optKey.length >= 2 && compactInput.includes(optKey);
      });
      if (matchedOpt) {
        const curOpts = stagedOptions[activeMenu.id] ?? [];
        const isRemoving = /(빼|제외|취소)/.test(trimmed);
        const nextOpts = isRemoving
          ? curOpts.filter((id) => id !== matchedOpt.id)
          : curOpts.includes(matchedOpt.id)
            ? curOpts
            : [...curOpts, matchedOpt.id];
        setStagedOptions((prev) => ({ ...prev, [activeMenu.id]: nextOpts }));
        const qty = stagedServings[activeMenu.id] ?? 1;
        const optSum =
          activeMenu.options
            .filter((o) => nextOpts.includes(o.id))
            .reduce((s, o) => s + o.priceDelta, 0) * qty;
        const est =
          getEffectiveMenuPrice(activeMenu) * qty +
          optSum +
          activeStore.deliveryFee;
        const optText = isRemoving
          ? `${matchedOpt.name} 옵션을 뺐어요. 예상 금액은 ${formatWon(est)}입니다. 바로 결제할까요?`
          : `${matchedOpt.name} 옵션을 추가했어요. 배달비 포함 ${formatWon(est)}입니다. 바로 결제할까요?`;
        setMessages((prev) => [
          ...prev,
          {
            id: `b-optset-${Date.now() + 1}`,
            sender: 'bot',
            text: optText,
            spokenText: optText,
            stagedMenuId: activeMenu.id,
            aiSource: 'rule',
          },
        ]);
        return;
      }
    }

    // 5. Modify quantity on active staged menu without switching dish
    const spokenQtyOnly = extractExplicitQuantity(trimmed);
    const wantsCheckoutNow =
      /(결제|결재|주문|시켜|바로\s*주문|바로\s*할|이걸로|이거로|그걸로|그거로|이거\s*해|그거\s*해|이거\s*주|그거\s*주|할게|먹을래|배달\s*해)/.test(
        trimmed
      ) || Boolean(detectPaymentMethodFromSpeech(trimmed));

    if (
      spokenQtyOnly &&
      !hasDishCategory &&
      !wantsCheckoutNow &&
      activeMenu &&
      activeStore
    ) {
      const nextQty = Math.min(spokenQtyOnly, Math.max(1, activeMenu.stock));
      setStagedServings((prev) => ({ ...prev, [activeMenu.id]: nextQty }));
      const curOpts = stagedOptions[activeMenu.id] ?? [];
      const optSum =
        activeMenu.options
          .filter((o) => curOpts.includes(o.id))
          .reduce((s, o) => s + o.priceDelta, 0) * nextQty;
      const newEst =
        getEffectiveMenuPrice(activeMenu) * nextQty +
        optSum +
        activeStore.deliveryFee;
      const qtyReply = `${activeMenu.name} ${nextQty}인분으로 변경했어요. 배달비 포함 ${formatWon(newEst)}입니다. 바로 결제할까요?`;
      setMessages((prev) => [
        ...prev,
        {
          id: `b-qty-${Date.now() + 1}`,
          sender: 'bot',
          text: qtyReply,
          spokenText: qtyReply,
          stagedMenuId: activeMenu.id,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    // 6. Add to cart by voice
    if (/(장바구니|담아\s*줘|담아\s*둘)/.test(trimmed) && activeMenu && activeStore) {
      const qty = stagedServings[activeMenu.id] ?? 1;
      const opts = stagedOptions[activeMenu.id] ?? [];
      onAddToCart?.(activeMenu.id, qty, opts);
      const cartMsg = `${activeMenu.name} ${qty}인분을 장바구니에 담았어요! 다른 메뉴를 더 보실까요, 바로 결제할까요?`;
      setMessages((prev) => [
        ...prev,
        {
          id: `b-cart-${Date.now() + 1}`,
          sender: 'bot',
          text: cartMsg,
          spokenText: cartMsg,
          stagedMenuId: activeMenu.id,
          aiSource: 'rule',
        },
      ]);
      return;
    }

    // 7. Proceed to in-chat checkout confirmation for staged menu
    const lastBot = [...messages].reverse().find((m) => m.sender === 'bot');
    const canAffirmFromLastBot =
      Boolean(lastBot) &&
      lastBot!.id !== 'welcome' &&
      !lastBot!.id.startsWith('welcome-') &&
      !lastBot!.parsed?.needsConfirmation &&
      !lastBot!.isEmptyRelaxPrompt;

    const isProceedToCheckoutIntent =
      (!hasDishCategory || matchesCurrentStagedDish) &&
      !hasFoodPreference &&
      Boolean(activeMenu && activeStore) &&
      (wantsCheckoutNow ||
        (canAffirmFromLastBot &&
          /(?:^|\s)(네|예|응|어|좋아|좋아요|오케이|ok|그래|그래요|알겠어|부탁해|해\s*줘|주세요)(?:\s|$|[,.!])/.test(
            trimmed.toLowerCase()
          )));

    if (isProceedToCheckoutIntent && activeMenu && activeStore) {
      const baseQty =
        spokenQtyOnly ??
        stagedServings[activeMenu.id] ??
        Math.min(activeCondition.servings || 1, Math.max(1, activeMenu.stock));
      const qty = Math.min(Math.max(1, baseQty), Math.max(1, activeMenu.stock));
      const paymentMethod = detectPaymentMethodFromSpeech(trimmed) ?? 'kakaopay';
      openCheckoutDraftMessage({
        menuId: activeMenu.id,
        servings: qty,
        selectedOptionIds: stagedOptions[activeMenu.id] ?? [],
        paymentMethod,
        customerNote: defaultNote ?? '',
      });
      return;
    }

    // Greeting / open-ended handling
    if (
      /^(안녕|하이|헬로|뭐\s*먹|추천|배고파|도와줘)/.test(trimmed) &&
      trimmed.length <= 16
    ) {
      const openParsed: ParsedCondition = {
        ...activeCondition,
        tags: [],
        maxBudget: null,
        maxMinutes: null,
        unknownTokens: [],
        needsConfirmation: false,
      };
      const evaluated = evaluateRecommendations(openParsed, stores, menus, activeLocation);
      const topOpen = evaluated.matches.slice(0, 3);
      setActiveCondition(openParsed);
      if (topOpen[0]) {
        setStagedServings((prev) => ({
          ...prev,
          [topOpen[0].menu.id]: Math.min(openParsed.servings, Math.max(1, topOpen[0].menu.stock)),
        }));
      }
      const spokenOpen = topOpen[0]
        ? `반갑습니다! 지금 가장 빠른 추천 메뉴는 ${topOpen[0].store.name}의 ${topOpen[0].menu.name}, ${formatWon(topOpen[0].estimatedTotal)}입니다. 이 메뉴로 주문할까요, 다른 음식을 말씀해 주실래요?`
        : '반갑습니다! 어떤 음식을 드시고 싶으신가요?';
      setMessages((prev) => [
        ...prev,
        {
          id: `b-${Date.now() + 1}`,
          sender: 'bot',
          text: '반갑습니다! 지금 바로 주문할 수 있는 내 주변 인기 메뉴 3곳을 먼저 보여드릴게요. 치킨·마라탕·카페·야식처럼 원하시는 메뉴를 말씀해 주셔도 좋아요.',
          spokenText: spokenOpen,
          parsed: openParsed,
          matchedMenuIds: topOpen.map((m) => m.menu.id),
          servings: openParsed.servings,
          stagedMenuId: topOpen[0]?.menu.id,
        },
      ]);
      return;
    }

    // Event / coupon / closing-sale routing
    if (/(이벤트|행사|혜택|할인\s*맛집|할인되)/.test(trimmed)) {
      if (handleSpecialRoute('events')) return;
    }

    // Special local-commerce intent routing (마감특가 / 시장묶음 / 공동구매 / B2B / 릴레이쿠폰)
    if (/(마감|타임세일|떨이|잔여\s*특가)/.test(trimmed)) {
      if (handleSpecialRoute('closing_sale')) return;
    }

    if (/(심부름|장보기|세탁소|픽업\s*대행)/.test(trimmed)) {
      if (handleSpecialRoute('errand')) return;
    }

    if (/(단체|회의|오피스|법인|야근\s*식사)/.test(trimmed)) {
      if (handleSpecialRoute('b2b')) return;
    }

    if (/(릴레이|옆집|쿠폰)/.test(trimmed)) {
      if (handleSpecialRoute('relay_coupon')) return;
    }

    let merged = mergeConversationalCondition(activeCondition, trimmed);
    let aiSource: 'gemini' | 'rule' = 'rule';
    let aiConversationalReply: string | undefined;

    // On-device-first fast path: respond immediately (<5ms) when local parser understands clearly.
    // Escalate to cloud AI whenever the new utterance itself has no recognized local tags/constraints.
    const localUnderstoodNewInput =
      parsedInline.tags.length > 0 ||
      (parsedInline.excludeTags?.length ?? 0) > 0 ||
      parsedInline.maxBudget !== null ||
      parsedInline.maxMinutes !== null;
    const needsCloudFallback =
      merged.needsConfirmation ||
      (!localUnderstoodNewInput && trimmed.length >= 2);

    if (
      needsCloudFallback &&
      (aiReady || hasGeminiApiKey()) &&
      !/초기화|처음부터|새로/.test(trimmed)
    ) {
      setAnalyzingStatus(
        buildAnalyzingStatus(trimmed, {
          inCheckout: Boolean(voiceCheckoutDraft),
          activeMenuName: activeMenu?.name,
          areaName: activeLocation?.areaName,
        })
      );
      setIsAnalyzing(true);
      isAnalyzingRef.current = true;
      try {
        const aiResult = await parseConditionWithAI(trimmed, activeCondition);
        if (aiResult.source === 'gemini') {
          merged = aiResult.condition;
          aiSource = 'gemini';
          aiConversationalReply = aiResult.conversationalReply;
        }
      } finally {
        setIsAnalyzing(false);
        isAnalyzingRef.current = false;
      }
    }

    setActiveCondition(merged);
    const evaluated = evaluateRecommendations(merged, stores, menus, activeLocation);
    const topMatches = evaluated.matches.slice(0, 3);

    let botText = '';
    let spokenText: string | undefined;
    let isEmptyRelaxPrompt = false;

    if (merged.needsConfirmation && merged.unknownTokens.length > 0) {
      botText = `말씀하신 ‘${merged.unknownTokens.join(
        ', '
      )}’에 어울리는 맛을 아래에서 선택해 주시거나, 원하시는 메뉴 종류(국밥·치킨·돈까스 등)를 편하게 말씀해 주세요.`;
      spokenText = `${activeLocation?.areaName ?? '내 주변'}에서 찾으시는 음식 종류나 더 싼 거, 안 매운 거처럼 편하게 다시 말씀해 주세요.`;
    } else if (topMatches.length === 0) {
      isEmptyRelaxPrompt = true;
      botText = `${activeLocation?.areaName ?? '내 주변'} 배달 가능 매장 중 ${merged.servings}인${
        merged.maxBudget ? ` · ${formatWon(merged.maxBudget)} 이하` : ''
      }${
        merged.maxMinutes ? ` · ${merged.maxMinutes}분 이내` : ''
      } 조건을 모두 만족하는 메뉴를 찾지 못했어요. 조건을 조금 넓혀서 다시 찾아드릴까요?`;
      spokenText = `${activeLocation?.areaName ?? '내 주변'}에서 조건에 딱 맞는 메뉴를 못 찾았어요. 예산이나 시간을 조금 넓혀볼까요? 원하시는 다른 음식을 말씀하셔도 돼요.`;
    } else if (aiConversationalReply) {
      botText = aiConversationalReply;
      const top = topMatches[0];
      const feeLabel =
        (top.packagingFee ?? 0) > 0 ? '배달·포장비 포함' : '배달비 포함';
      spokenText = `${aiConversationalReply} ${top.store.name} ${top.menu.name}, ${feeLabel} ${formatWon(top.estimatedTotal)}입니다. 이 메뉴로 주문할까요?`;
    } else {
      const tagPart =
        merged.tags.length > 0 ? ` (${merged.tags.slice(0, 3).join('·')})` : '';
      botText = `${tagPart ? `${tagPart.trim()} ` : ''}조건에 맞는 ${activeLocation?.areaName ?? '내 주변'} 배달 가능 추천 메뉴 ${topMatches.length}곳을 찾았어요. 1순위 메뉴는 아래에서 바로 담거나 결제하실 수 있어요.`;
      const top = topMatches[0];
      const feeLabel =
        (top.packagingFee ?? 0) > 0 ? '배달·포장비 포함' : '배달비 포함';
      spokenText = `${top.store.name}의 ${top.menu.name} 외 ${Math.max(0, topMatches.length - 1)}곳을 찾았어요. 1순위는 ${feeLabel} ${formatWon(top.estimatedTotal)}, 약 ${top.effectiveMinutes}분 도착입니다. 이 메뉴로 주문할까요, 다른 메뉴도 들어보실래요?`;
    }

    const autoStaged =
      !merged.needsConfirmation && topMatches.length > 0
        ? topMatches[0].menu
        : undefined;

    // Anti-repeat guard: never repeat the exact same menu recommendation script twice in a row
    let finalStaged = autoStaged;
    let finalMatchedIds = topMatches.map((m) => m.menu.id);
    if (
      lastBot &&
      finalStaged &&
      lastBot.stagedMenuId === finalStaged.id &&
      spokenText &&
      lastBot.spokenText === spokenText
    ) {
      if (topMatches.length > 1) {
        const second = topMatches[1];
        const secondFeeLabel =
          (second.packagingFee ?? 0) > 0 ? '배달·포장비 포함' : '배달비 포함';
        finalStaged = second.menu;
        finalMatchedIds = [
          second.menu.id,
          ...topMatches.filter((m) => m.menu.id !== second.menu.id).map((m) => m.menu.id),
        ];
        botText = `조금 다른 후보로 ${second.store.name}의 ${second.menu.name}을 보여드릴게요. ${secondFeeLabel} ${formatWon(second.estimatedTotal)}, 약 ${second.effectiveMinutes}분 도착입니다.`;
        spokenText = `${second.store.name}의 ${second.menu.name}은 어떠세요? ${secondFeeLabel} ${formatWon(second.estimatedTotal)}입니다. 이 메뉴로 주문할까요?`;
      } else {
        botText = `말씀하신 "${trimmed}" 내용을 반영해 ${topMatches[0].store.name} ${topMatches[0].menu.name}을 준비해 두었어요. 바로 주문하거나 원하시는 다른 음식 종류를 말씀해 주세요.`;
        spokenText = `${topMatches[0].store.name} ${topMatches[0].menu.name}으로 바로 주문해 드릴까요, 아니면 다른 음식을 찾아드릴까요?`;
      }
    }

    if (finalStaged) {
      setStagedServings((prev) => ({
        ...prev,
        [finalStaged.id]: Math.min(merged.servings, Math.max(1, finalStaged.stock)),
      }));
    }

    const botMsg: ChatMessage = {
      id: `b-${Date.now() + 1}`,
      sender: 'bot',
      text: botText,
      spokenText,
      parsed: merged,
      matchedMenuIds: finalMatchedIds,
      servings: merged.servings,
      stagedMenuId: finalStaged?.id,
      isEmptyRelaxPrompt,
      aiSource,
    };

    setMessages((prev) => [...prev, botMsg]);
  };

  runChatQueryRef.current = (rawText: string) => {
    void runChatQuery(rawText);
  };

  const handleConfirmTagInChat = (baseParsed: ParsedCondition, tag: string) => {
    const nextTags = baseParsed.tags.includes(tag)
      ? baseParsed.tags
      : [...baseParsed.tags, tag];
    const confirmed: ParsedCondition = {
      ...baseParsed,
      tags: nextTags,
      unknownTokens: [],
      needsConfirmation: false,
    };
    setActiveCondition(confirmed);
    const evaluated = evaluateRecommendations(confirmed, stores, menus, activeLocation);

    setMessages((prev) => [
      ...prev,
      {
        id: `u-confirm-${Date.now()}`,
        sender: 'user',
        text: `${tag} 스타일로 찾아주세요.`,
      },
      {
        id: `b-confirm-${Date.now() + 1}`,
        sender: 'bot',
        text:
          evaluated.matches.length > 0
            ? `좋아요! '${tag}' 취향에 맞는 ${evaluated.matches.length}개 메뉴를 준비했습니다.`
            : '선택하신 조건에 딱 맞는 메뉴가 아직 없어요. 예산이나 시간을 조금 넓혀볼까요?',
        parsed: confirmed,
        matchedMenuIds: evaluated.matches.map((m) => m.menu.id),
        servings: confirmed.servings,
        isEmptyRelaxPrompt: evaluated.matches.length === 0,
      },
    ]);
  };

  const handleRelaxInChat = (
    baseParsed: ParsedCondition,
    mode: 'budget' | 'minutes' | 'all'
  ) => {
    const relaxed: ParsedCondition =
      mode === 'budget'
        ? {
            ...baseParsed,
            maxBudget: (baseParsed.maxBudget ?? 20000) + 10000,
          }
        : mode === 'minutes'
          ? {
              ...baseParsed,
              maxMinutes: (baseParsed.maxMinutes ?? 25) + 15,
            }
          : {
              ...baseParsed,
              tags: [],
              maxBudget: null,
              maxMinutes: null,
              unknownTokens: [],
              needsConfirmation: false,
            };

    setActiveCondition(relaxed);
    const evaluated = evaluateRecommendations(relaxed, stores, menus, activeLocation);
    const label =
      mode === 'budget'
        ? '예산 10,000원 늘려서 다시 찾아주세요'
        : mode === 'minutes'
          ? '배달 시간 15분 여유 두고 찾아주세요'
          : '지금 주문 가능한 인기 메뉴 전체 보여주세요';

    setMessages((prev) => [
      ...prev,
      {
        id: `u-relax-${Date.now()}`,
        sender: 'user',
        text: label,
      },
      {
        id: `b-relax-${Date.now() + 1}`,
        sender: 'bot',
        text:
          evaluated.matches.length > 0
            ? `네, 조건을 조정해 ${evaluated.matches.length}개 메뉴를 다시 찾았습니다.`
            : '해당 조건에서도 맞는 메뉴가 없어 전체 메뉴를 확인해 보세요.',
        parsed: relaxed,
        matchedMenuIds: evaluated.matches.slice(0, 6).map((m) => m.menu.id),
        servings: relaxed.servings,
      },
    ]);
  };

  const handleStageMenuInChat = (item: MenuItem, servings: number) => {
    const safeServings = Math.min(Math.max(1, servings), Math.max(1, item.stock));
    setStagedServings((prev) => ({ ...prev, [item.id]: safeServings }));
    setStagedOptions((prev) => ({ ...prev, [item.id]: prev[item.id] ?? [] }));

    setMessages((prev) => [
      ...prev,
      {
        id: `u-pick-${Date.now()}`,
        sender: 'user',
        text: `${item.name} 선택할게요.`,
      },
      {
        id: `b-stage-${Date.now() + 1}`,
        sender: 'bot',
        text: `${item.name}, 정말 맛있죠! ${safeServings}인분으로 수량과 추가 옵션을 확인하신 뒤 바로 주문 확인으로 넘어가실 수 있어요.`,
        spokenText: `${item.name} ${safeServings}인분으로 골랐어요. 수량이나 옵션을 바꾸거나 바로 결제할까요?`,
        stagedMenuId: item.id,
      },
    ]);
  };

  const handleToggleVoiceReply = () => {
    const next = !voiceReplyEnabled;
    setVoiceReplyEnabled(next);
    voiceReplyEnabledRef.current = next;
    try {
      window.localStorage.setItem('alle_voice_reply_enabled', String(next));
    } catch {
      // ignore storage errors
    }
    if (!next) {
      shouldContinueListeningRef.current = false;
      clearAutoListenTimer();
      clearRestartListenTimer();
      stopVoiceRef.current?.();
      stopSpeaking();
      setIsSpeaking(false);
      isSpeakingRef.current = false;
      setIsListening(false);
      isListeningRef.current = false;
      setInterimTranscript('');
      setVoiceAutoplayBlocked(false);
    } else {
      voiceDeniedRef.current = false;
      shouldContinueListeningRef.current = true;
      const lastBot = [...messages].reverse().find((m) => m.sender === 'bot');
      if (lastBot) {
        lastSpokenMsgIdRef.current = lastBot.id;
        speakBotReply(
          lastBot.id === 'welcome'
            ? '어떤 음식을 찾아드릴까요?'
            : lastBot.spokenText ?? lastBot.text,
          true
        );
      } else {
        startListening();
      }
    }
  };

  const handleUnlockVoiceGreeting = () => {
    setVoiceAutoplayBlocked(false);
    voiceDeniedRef.current = false;
    shouldContinueListeningRef.current = true;
    setVoiceReplyEnabled(true);
    voiceReplyEnabledRef.current = true;
    try {
      window.localStorage.setItem('alle_voice_reply_enabled', 'true');
    } catch {
      // ignore storage errors
    }
    const lastBot = [...messages].reverse().find((m) => m.sender === 'bot');
    const textToSpeak =
      lastBot && lastBot.id !== 'welcome'
        ? lastBot.spokenText ?? lastBot.text
        : '어떤 음식을 찾아드릴까요?';
    if (lastBot) {
      lastSpokenMsgIdRef.current = lastBot.id;
    }
    speakBotReply(textToSpeak, true);
  };

  const handleInterruptToListen = () => {
    voiceDeniedRef.current = false;
    shouldContinueListeningRef.current = true;
    isNearSpeechEndRef.current = false;
    pendingVoiceQueryRef.current = null;
    lastBotSpeechEndedAtRef.current = Date.now();
    clearAutoListenTimer();
    clearRestartListenTimer();
    stopSpeaking();
    setIsSpeaking(false);
    isSpeakingRef.current = false;
    // Brief 180ms decay prevents residual speaker audio from leaking into mic
    autoListenTimerRef.current = window.setTimeout(() => {
      startListeningRef.current();
    }, 180);
  };

  const handleMicToggle = () => {
    if (isListening) {
      shouldContinueListeningRef.current = false;
      clearAutoListenTimer();
      clearRestartListenTimer();
      stopVoiceRef.current?.();
      setIsListening(false);
      isListeningRef.current = false;
      setInterimTranscript('');
      return;
    }

    voiceDeniedRef.current = false;
    shouldContinueListeningRef.current = true;
    if (isSpeakingRef.current) {
      stopSpeaking();
      setIsSpeaking(false);
      isSpeakingRef.current = false;
    }
    startListening();
  };

  const renderPinnedVoiceTurnBar = () => {
    const isPopupOpen = Boolean(recommendedSpotlight || hasOverlayOpen);
    const positionClass = isPopupOpen
      ? 'top-2.5 sm:top-3'
      : 'top-[70px] sm:top-[76px]';

    let containerStyle =
      'bg-white/95 border-[#0F6B46]/50 text-[#111827] shadow-[0_10px_28px_-8px_rgba(15,23,42,0.18)]';
    let badgeText = '내 차례';
    let badgeClass = 'bg-[#EAF6F0] text-[#0B4F34]';
    let headline = '지금 말씀하셔도 돼요';
    let subline = '대답하거나 메뉴를 골라주세요';

    if (isListening) {
      containerStyle =
        'bg-[#FEF2F2]/95 border-[#DC2626] text-[#7F1D1D] shadow-[0_10px_28px_-8px_rgba(220,38,38,0.25)]';
      badgeText = '듣는 중';
      badgeClass = 'bg-[#DC2626] text-white';
      headline = '지금 말씀해 주세요';
      subline = interimTranscript
        ? `“${interimTranscript}”`
        : '원하시는 메뉴나 조건을 편하게 말씀하세요';
    } else if (isSpeaking) {
      containerStyle =
        'bg-[#EAF6F0]/95 border-[#0F6B46] text-[#0B4F34] shadow-[0_10px_28px_-8px_rgba(15,107,70,0.2)]';
      badgeText = '바로 설명 중';
      badgeClass = 'bg-[#0F6B46] text-white';
      headline = '바로가 말하고 있어요';
      subline = '끝나면 바로 말할 차례가 돼요';
    } else if (isAnalyzing) {
      containerStyle =
        'bg-[#FFFBEB]/95 border-[#D97706] text-[#92400E] shadow-[0_10px_28px_-8px_rgba(217,119,6,0.18)]';
      badgeText = '찾는 중';
      badgeClass = 'bg-[#FEF3C7] text-[#92400E]';
      headline = analyzingStatus.barHeadline;
      subline = analyzingStatus.barSubline;
    }

    return (
      <div
        role="status"
        aria-live="polite"
        className={`fixed ${positionClass} left-1/2 -translate-x-1/2 z-[80] w-[calc(100%-24px)] max-w-3xl transition-all`}
      >
        <div
          className={`backdrop-blur-md border-2 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 ${containerStyle}`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isListening
                  ? 'bg-[#DC2626] text-white baro-voice-pulse'
                  : isSpeaking
                    ? 'bg-[#0F6B46] text-white'
                    : isAnalyzing
                      ? 'bg-[#F59E0B] text-white'
                      : 'bg-[#EAF6F0] text-[#0F6B46]'
              }`}
            >
              {isListening ? (
                <Mic className="w-4.5 h-4.5" />
              ) : isSpeaking ? (
                <Volume2 className="w-4.5 h-4.5 animate-pulse" />
              ) : isAnalyzing ? (
                <Loader2 className="w-4.5 h-4.5 animate-spin" />
              ) : (
                <Mic className="w-4.5 h-4.5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold shrink-0 ${badgeClass}`}
                >
                  {badgeText}
                </span>
                <span className="text-[14.5px] sm:text-[15.5px] font-extrabold truncate">
                  {headline}
                </span>
              </div>
              <p
                className={`text-[12.5px] sm:text-[13px] font-medium opacity-90 mt-0.5 ${
                  isListening && interimTranscript
                    ? 'line-clamp-2 break-keep'
                    : 'truncate'
                }`}
              >
                {subline}
              </p>
            </div>
          </div>

          {isSpeaking ? (
            <button
              type="button"
              onClick={handleInterruptToListen}
              className="easy-compact min-h-[40px] px-3.5 py-1.5 rounded-xl bg-white hover:bg-[#F3FBF7] border border-[#0F6B46] text-[#0B4F34] text-[13.5px] font-extrabold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              끊고 말하기
            </button>
          ) : isListening ? (
            <div className="flex items-center gap-1.5 shrink-0">
              {interimTranscript.trim() && (
                <button
                  type="button"
                  onClick={() => stopVoiceRef.current?.({ flush: true })}
                  className="easy-compact min-h-[40px] px-3 py-1.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[13px] font-extrabold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  바로 전송
                </button>
              )}
              <button
                type="button"
                onClick={handleMicToggle}
                className="easy-compact min-h-[40px] px-3.5 py-1.5 rounded-xl bg-white hover:bg-red-50 border border-[#DC2626] text-[#B91C1C] text-[13.5px] font-extrabold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                마이크 끄기
              </button>
            </div>
          ) : !isAnalyzing ? (
            <button
              type="button"
              onClick={handleMicToggle}
              className="easy-compact min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#0F6B46] hover:bg-[#0B5638] text-white text-[13.5px] font-extrabold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              마이크 켜기
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      {renderPinnedVoiceTurnBar()}
      <div className="max-w-3xl mx-auto mt-[66px] sm:mt-[72px] os-card rounded-2xl overflow-hidden flex flex-col min-h-[72vh]">
      {/* Simple Easy AI Header */}
      <div className="px-3.5 sm:px-6 py-3 bg-white border-b border-[#E8ECE4] space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={onBackToHome}
              className="easy-compact min-w-[36px] min-h-[36px] rounded-xl hover:bg-[#F7F8F5] flex items-center justify-center text-[#1A1D1A] cursor-pointer transition-colors shrink-0"
              aria-label="홈으로 돌아가기"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="!text-[17px] sm:!text-[19px] !leading-tight font-bold text-[#1A1D1A] tracking-tight truncate">
              바로 대화 주문
            </h1>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenBrowse && (
              <button
                type="button"
                onClick={() => onOpenBrowse()}
                className="easy-compact min-h-[36px] px-2 sm:px-2.5 py-1 bg-[#F7F8F5] hover:bg-[#EAF1E2] border border-[#E8ECE4] text-[#3D5720] text-xs font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">카테고리 찾기</span>
              </button>
            )}
            {isSpeechSynthesisSupported() && (
              <button
                type="button"
                onClick={handleToggleVoiceReply}
                aria-pressed={voiceReplyEnabled}
                className={`easy-compact min-h-[36px] px-2 sm:px-2.5 py-1 text-xs font-bold rounded-xl inline-flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors border ${
                  voiceReplyEnabled
                    ? 'bg-[#4E6E2A] border-[#4E6E2A] text-white'
                    : 'bg-[#F7F8F5] border-[#E8ECE4] text-[#434B40] hover:bg-[#EAF1E2]'
                }`}
              >
                {voiceReplyEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{voiceReplyEnabled ? '음성 ON' : '음성 OFF'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => runChatQuery('초기화')}
              aria-label="새 대화 시작"
              className="easy-compact min-h-[36px] px-2 sm:px-2.5 py-1 bg-[#F7F8F5] hover:bg-[#EAF1E2] border border-[#E8ECE4] text-[#555E52] hover:text-[#3D5720] text-xs font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">새 대화</span>
            </button>
          </div>
        </div>

        <p className="pl-10 sm:pl-11 text-xs sm:text-sm text-[#687064] truncate">
          {activeLocation?.areaName ?? '전국'} · 착한가격 · 1개도 배달
        </p>
      </div>

      {/* Chat Stream */}
      <div className="flex-1 bg-[#F7F8F5] p-5 sm:p-7 space-y-6 overflow-y-auto">
        {messages.map((msg) => {
          if (msg.sender === 'user') {
            return (
              <div
                key={msg.id}
                ref={msg.id === lastUserMessageId ? latestTurnStartRef : undefined}
                className="flex justify-end scroll-mt-20"
              >
                <div className="max-w-[84%] px-4 py-3.5 bg-[#4E6E2A] text-white text-base sm:text-[17px] font-semibold rounded-2xl rounded-br-sm shadow-sm inline-flex items-start gap-2.5">
                  <AudioLines className="w-5 h-5 mt-0.5 text-[#EAF1E2] shrink-0" />
                  <span>{msg.text}</span>
                </div>
              </div>
            );
          }

          const matchedMenus = (msg.matchedMenuIds ?? [])
            .map((id) => menuMap.get(id))
            .filter((m): m is MenuItem => Boolean(m));

          return (
            <div key={msg.id} className="space-y-3">
              <div className="flex items-start gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-[#EAF6F0] border border-[#CBE3D7] p-1 shadow-2xs flex items-center justify-center shrink-0 overflow-hidden">
                  <AlleBotIllustration
                    size="sm"
                    variant={msg.id === 'welcome' ? 'wave' : 'main'}
                  />
                </div>
                <div className="max-w-[90%] bg-white border border-[#E8ECE4] rounded-2xl rounded-tl-xs px-4 py-3.5 text-base sm:text-[17px] text-[#1A1D1A] leading-relaxed shadow-sm space-y-2.5">
                  {msg.aiSource === 'gemini' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EAF1E2] text-[#3D5720] text-[10px] font-bold">
                      <Sparkles className="w-2.5 h-2.5" />
                      바로 추천
                    </span>
                  )}
                  <p>{msg.text}</p>

                  {msg.actionLink && (
                    <button
                      type="button"
                      onClick={() => {
                        if (msg.actionLink?.target === 'b2b' && onOpenB2BMeal) {
                          onOpenB2BMeal();
                        } else if (
                          msg.actionLink?.target === 'errand' &&
                          onOpenErrand
                        ) {
                          onOpenErrand();
                        } else if (
                          msg.actionLink?.relayMenuId &&
                          onUseRelayCoupon
                        ) {
                          onUseRelayCoupon(msg.actionLink.relayMenuId);
                        }
                      }}
                      className="min-h-[38px] px-3.5 py-2 bg-[#4E6E2A] hover:bg-[#3F5A21] text-white text-xs font-bold rounded-xl cursor-pointer transition-colors"
                    >
                      {msg.actionLink.label}
                    </button>
                  )}

                  {msg.parsed?.needsConfirmation &&
                    msg.parsed.unknownTokens.length > 0 && (
                      <div className="p-3 bg-[#FFFBEF] border border-[#E8D595] rounded-xl space-y-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>가장 가까운 맛을 선택해 주세요</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {['순한맛', '담백한', '국물', '바삭한', '얼큰한'].map(
                            (tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() =>
                                  handleConfirmTagInChat(msg.parsed!, tag)
                                }
                                className="min-h-[34px] px-3 py-1 bg-white border border-[#D4E1C5] hover:bg-[#EAF1E2] text-[#4E6E2A] text-xs font-bold rounded-lg cursor-pointer"
                              >
                                {tag}
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    )}

                  {msg.isEmptyRelaxPrompt && msg.parsed && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => handleRelaxInChat(msg.parsed!, 'budget')}
                        className="min-h-[34px] px-3 py-1 bg-[#EAF1E2] hover:bg-[#DCE7CF] text-[#3D5720] text-xs font-bold rounded-xl cursor-pointer"
                      >
                        예산 +10,000원
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRelaxInChat(msg.parsed!, 'minutes')}
                        className="min-h-[34px] px-3 py-1 bg-[#EAF1E2] hover:bg-[#DCE7CF] text-[#3D5720] text-xs font-bold rounded-xl cursor-pointer"
                      >
                        시간 +15분
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRelaxInChat(msg.parsed!, 'all')}
                        className="min-h-[34px] px-3 py-1 bg-[#4E6E2A] text-white text-xs font-bold rounded-xl cursor-pointer"
                      >
                        인기 메뉴 전체 보기
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {msg.id === 'welcome' && (
                <div className="flex flex-wrap gap-2 pl-12">
                  {COUNSELOR_QUICK_STARTERS.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => runChatQuery(chip.prompt)}
                      className="min-h-[36px] px-3.5 py-1.5 bg-white hover:bg-[#EAF1E2] border border-[#E8ECE4] text-[#1A1D1A] text-xs font-semibold rounded-xl cursor-pointer transition-colors"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Slim Conversational Recommendation List */}
              {matchedMenus.length > 0 && (() => {
                const isLatestList =
                  msg.id === latestMatchedMsgId && !voiceCheckoutDraft;
                const isExpanded =
                  isLatestList || Boolean(expandedOldListIds[msg.id]);

                if (!isExpanded) {
                  return (
                    <div className="pl-1 sm:pl-12">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedOldListIds((prev) => ({
                            ...prev,
                            [msg.id]: true,
                          }))
                        }
                        className="easy-compact px-4 py-2 rounded-full bg-white hover:bg-[#EAF1E2] border border-[#E8ECE4] text-sm font-semibold text-[#555E52] hover:text-[#3D5720] cursor-pointer transition-colors"
                      >
                        이전 추천 메뉴 {matchedMenus.length}곳 다시 보기
                      </button>
                    </div>
                  );
                }

                return (
                  <div className="pl-1 sm:pl-12 space-y-2.5 max-w-xl">
                    <div className="bg-white border border-[#E8ECE4] rounded-2xl divide-y divide-[#F0F3EC] overflow-hidden shadow-2xs">
                      {matchedMenus.slice(0, 4).map((item, idx) => {
                        const store = storeMap.get(item.storeId);
                        if (!store) return null;
                        const servings = msg.servings ?? 2;
                        const effectivePrice = getEffectiveMenuPrice(item);
                        const total = effectivePrice * servings + store.deliveryFee;
                        const hasClosingDiscount =
                          (item.closingDiscountPercent ?? 0) > 0;
                        const storePromo = activePromoByStore.get(store.id);
                        const storeCoupon = activeCouponByStore.get(store.id);
                        const eta = item.estimatedMinutes + (store.extraPrepMinutes ?? 0);

                        return (
                          <div
                            key={item.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => {
                              selectRecommendedMenuForMessage(msg.id, item, servings);
                              switchSpotlightIndex(idx, {
                                msgId: msg.id,
                                menuIds: matchedMenus.map((m) => m.id),
                                activeIndex: idx,
                                explanation: msg.spokenText ?? msg.text,
                                servings,
                              });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                selectRecommendedMenuForMessage(msg.id, item, servings);
                                switchSpotlightIndex(idx, {
                                  msgId: msg.id,
                                  menuIds: matchedMenus.map((m) => m.id),
                                  activeIndex: idx,
                                  explanation: msg.spokenText ?? msg.text,
                                  servings,
                                });
                              }
                            }}
                            className="px-4 py-3.5 flex items-start justify-between gap-3.5 hover:bg-[#FAFCF8] transition-colors cursor-pointer"
                          >
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="px-2 py-0.5 rounded-md bg-[#EAF1E2] text-[#3D5720] text-xs font-bold shrink-0">
                                  {idx + 1}위
                                </span>
                                <span className="text-sm sm:text-[15px] font-semibold text-[#4E6E2A] break-keep">
                                  {store.name}
                                </span>
                                <span className="text-sm text-[#687064] tabular-nums shrink-0">
                                  ★{(store.rating ?? 4.9).toFixed(1)}
                                </span>
                                {hasClosingDiscount && (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-600 text-white text-xs font-bold shrink-0">
                                    -{item.closingDiscountPercent}%
                                  </span>
                                )}
                                {!hasClosingDiscount && (storeCoupon || storePromo) && (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-xs font-bold shrink-0">
                                    쿠폰
                                  </span>
                                )}
                              </div>

                              <div className="text-base sm:text-[17px] font-bold text-[#1A1D1A] leading-snug break-keep">
                                {item.name}
                              </div>

                              <div className="text-sm sm:text-base tabular-nums pt-0.5">
                                <span className="text-base sm:text-[17px] font-bold text-[#3D5720]">
                                  {formatWon(total)}
                                </span>
                                <span className="text-[#687064] ml-1.5">
                                  · 약 {eta}분
                                </span>
                              </div>
                            </div>

                            <div className="shrink-0 flex flex-col items-stretch gap-2 w-[96px] sm:w-[104px]">
                              <div className="w-full h-[72px] sm:h-[78px] rounded-xl overflow-hidden border border-[#E8ECE4]">
                                <FoodImage
                                  src={item.image}
                                  alt={item.name}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMessages((prev) => [
                                    ...prev,
                                    {
                                      id: `u-quick-${Date.now()}`,
                                      sender: 'user',
                                      text: `${item.name} ${servings}인분 바로 주문할게요.`,
                                    },
                                  ]);
                                  openCheckoutDraftMessage({
                                    menuId: item.id,
                                    servings,
                                    selectedOptionIds: stagedOptions[item.id] ?? [],
                                    paymentMethod: 'kakaopay',
                                    customerNote: defaultNote ?? '',
                                  });
                                }}
                                className="w-full easy-compact min-h-[38px] px-2 py-1.5 rounded-xl bg-[#4E6E2A] hover:bg-[#3F5A21] text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                              >
                                <Zap className="w-3.5 h-3.5 shrink-0" />
                                <span>바로 주문</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {isLatestList && (
                      <div className="flex flex-wrap gap-2">
                        {[
                          { label: '더 빠른 메뉴', query: '더 빨리 오는 메뉴로 찾아줘' },
                          { label: '더 저렴한 메뉴', query: '더 저렴한 메뉴로 찾아줘' },
                          { label: '다른 메뉴 추천', query: '다른 메뉴 추천해줘' },
                        ].map((chip) => (
                          <button
                            key={chip.label}
                            type="button"
                            onClick={() => runChatQuery(chip.query)}
                            className="easy-compact min-h-[40px] px-3.5 py-1.5 rounded-full bg-white hover:bg-[#EAF1E2] border border-[#DCE7CF] text-sm font-semibold text-[#3D5720] cursor-pointer transition-colors"
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}



              {/* Conversational 3-Line Receipt Bubble & On-Demand Edit Chips */}
              {msg.checkoutDraftSnapshot && (() => {
                const isLiveCard =
                  Boolean(voiceCheckoutDraft) && msg.id === latestCheckoutMsgId;
                const activeDraft =
                  isLiveCard && voiceCheckoutDraft
                    ? voiceCheckoutDraft
                    : msg.checkoutDraftSnapshot;
                const summary = buildVoiceCheckoutSummary(activeDraft);
                if (!summary) return null;

                const otherStoreMenus = (
                  menusByStore.get(summary.store.id) ?? []
                ).filter(
                  (m) =>
                    m.id !== summary.menu.id &&
                    !m.isSoldOut &&
                    m.stock >= 1
                );

                return (
                  <div className="pl-1 sm:pl-12">
                    {isLiveCard ? (
                      <div className="max-w-lg space-y-2.5">
                        {/* 3-Line Receipt Bubble */}
                        <div className="bg-white border border-[#4E6E2A]/60 rounded-2xl px-4 py-3.5 shadow-xs space-y-2">
                          {/* Line 1: Menu + Store + Final Total */}
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 leading-snug">
                              <span className="text-base sm:text-[17px] font-bold text-[#1A1D1A] break-keep">
                                {summary.menu.name} {summary.qty}인분
                                {summary.resolvedLines.length > 1
                                  ? ` 외 ${summary.resolvedLines.length - 1}종`
                                  : ''}
                              </span>
                              <span className="font-medium text-sm text-[#687064] ml-1.5 break-keep">
                                · {summary.store.name}
                              </span>
                            </div>
                            <span className="font-mono tabular-nums text-lg sm:text-xl font-bold text-[#4E6E2A] shrink-0">
                              {formatWon(summary.finalTotal)}
                            </span>
                          </div>

                          {/* Line 2: Delivery + ETA + Fee + Coupon */}
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm sm:text-[15px] text-[#555E52]">
                            <span>
                              {activeLocation?.detailAddress ||
                                activeLocation?.areaName ||
                                '문 앞 배달'}
                            </span>
                            <span>·</span>
                            <span>
                              {getDeliveryMethodMeta(summary.deliveryMethod).shortLabel}
                            </span>
                            <span>· 약 {summary.effectiveMinutes}분</span>
                            <span>
                              ·{' '}
                              {summary.deliveryFee === 0
                                ? '배달비 무료'
                                : `배달비 +${formatWon(summary.deliveryFee)}`}
                            </span>
                            <span>
                              ·{' '}
                              {summary.packagingFee === 0
                                ? '포장비 무료'
                                : `포장 실비 +${formatWon(summary.packagingFee)}`}
                            </span>
                            {summary.couponDiscount > 0 && (
                              <span className="px-2 py-0.5 rounded-md bg-[#EAF1E2] text-[#3D5720] text-xs font-bold">
                                쿠폰 -{formatWon(summary.couponDiscount)}
                              </span>
                            )}
                          </div>
                          {summary.packagingFeeCalc.freePackagingLabel && (
                            <p className="text-xs font-semibold text-[#4E6E2A]">
                              💡 {summary.packagingFeeCalc.freePackagingLabel}
                            </p>
                          )}

                          {/* Line 3: Payment + Options + Note */}
                          <div className="text-sm sm:text-[15px] text-[#687064] break-keep leading-snug">
                            결제: {summary.paymentOption.shortLabel}
                            {summary.selectedOpts.length > 0 &&
                              ` · 옵션: ${summary.selectedOpts.map((o) => o.name).join(', ')}`}
                            {activeDraft.customerNote.trim() &&
                              ` · 요청: ${activeDraft.customerNote.trim()}`}
                          </div>
                        </div>

                        {/* Quick Reply Chips */}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => executeVoiceOrder(activeDraft)}
                            className="easy-compact min-h-[44px] px-4 py-2 rounded-xl bg-[#4E6E2A] hover:bg-[#3F5A21] text-white text-sm sm:text-base font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span>네, 바로 결제 ({formatWon(summary.finalTotal)})</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setActiveCheckoutEditPanel((prev) =>
                                prev === 'options' ? 'none' : 'options'
                              )
                            }
                            className={`easy-compact min-h-[42px] px-3.5 py-2 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                              activeCheckoutEditPanel === 'options'
                                ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                : 'bg-white border-[#E8ECE4] text-[#434B40] hover:bg-[#F7F8F5]'
                            }`}
                          >
                            수량 · 옵션
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setActiveCheckoutEditPanel((prev) =>
                                prev === 'payment' ? 'none' : 'payment'
                              )
                            }
                            className={`easy-compact min-h-[42px] px-3.5 py-2 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                              activeCheckoutEditPanel === 'payment'
                                ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                : 'bg-white border-[#E8ECE4] text-[#434B40] hover:bg-[#F7F8F5]'
                            }`}
                          >
                            결제수단 변경
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setActiveCheckoutEditPanel((prev) =>
                                prev === 'delivery' ? 'none' : 'delivery'
                              )
                            }
                            className={`easy-compact min-h-[42px] px-3.5 py-2 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                              activeCheckoutEditPanel === 'delivery'
                                ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                : 'bg-white border-[#E8ECE4] text-[#434B40] hover:bg-[#F7F8F5]'
                            }`}
                          >
                            배송방식
                          </button>

                          {otherStoreMenus.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setActiveCheckoutEditPanel((prev) =>
                                  prev === 'extras' ? 'none' : 'extras'
                                )
                              }
                              className={`easy-compact min-h-[42px] px-3.5 py-2 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                                activeCheckoutEditPanel === 'extras'
                                  ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                  : 'bg-white border-[#E8ECE4] text-[#434B40] hover:bg-[#F7F8F5]'
                              }`}
                            >
                              메뉴 추가
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setVoiceCheckoutDraft(null);
                              setActiveCheckoutEditPanel('none');
                              setMessages((prev) => [
                                ...prev,
                                {
                                  id: `u-cancelbtn-${Date.now()}`,
                                  sender: 'user',
                                  text: '취소할게요',
                                },
                                {
                                  id: `b-cancelbtn-${Date.now() + 1}`,
                                  sender: 'bot',
                                  text: '결제를 취소했어요. 다른 어떤 음식을 찾아드릴까요?',
                                  spokenText:
                                    '결제를 취소했어요. 다른 어떤 음식을 찾아드릴까요?',
                                  aiSource: 'rule',
                                },
                              ]);
                            }}
                            className="easy-compact min-h-[42px] px-3.5 py-2 rounded-xl border border-[#E8ECE4] bg-[#F7F8F5] hover:bg-[#E8ECE4] text-sm font-bold text-[#687064] cursor-pointer transition-colors"
                          >
                            취소
                          </button>
                        </div>

                        {/* On-Demand Inline Edit Chip Panel */}
                        {activeCheckoutEditPanel !== 'none' && (
                          <div
                            ref={checkoutEditPanelRef}
                            tabIndex={-1}
                            className="bg-white border border-[#4E6E2A] ring-2 ring-[#4E6E2A]/25 rounded-2xl p-3.5 space-y-3 shadow-sm focus:outline-none"
                          >
                            {activeCheckoutEditPanel === 'options' && (
                              <div className="space-y-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-sm sm:text-[15px] font-bold text-[#3D5720]">
                                    수량 및 추가 옵션
                                  </span>
                                  <div className="inline-flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setVoiceCheckoutDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                servings: Math.max(1, prev.servings - 1),
                                              }
                                            : prev
                                        )
                                      }
                                      aria-label="수량 감소"
                                      className="easy-compact w-9 h-9 rounded-lg border border-[#E8ECE4] bg-[#F7F8F5] hover:bg-[#EAF1E2] text-base font-bold cursor-pointer"
                                    >
                                      -
                                    </button>
                                    <span className="w-7 text-center font-mono text-base font-bold tabular-nums">
                                      {activeDraft.servings}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setVoiceCheckoutDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                servings: Math.min(
                                                  Math.max(1, summary.menu.stock),
                                                  prev.servings + 1
                                                ),
                                              }
                                            : prev
                                        )
                                      }
                                      aria-label="수량 증가"
                                      className="easy-compact w-9 h-9 rounded-lg border border-[#E8ECE4] bg-[#F7F8F5] hover:bg-[#EAF1E2] text-base font-bold cursor-pointer"
                                    >
                                      +
                                    </button>
                                  </div>
                                </div>

                                {summary.menu.options.length > 0 && (
                                  <div className="flex flex-wrap gap-2">
                                    {summary.menu.options.map((opt) => {
                                      const selected =
                                        activeDraft.selectedOptionIds.includes(opt.id);
                                      return (
                                        <button
                                          key={opt.id}
                                          type="button"
                                          onClick={() =>
                                            setVoiceCheckoutDraft((prev) => {
                                              if (!prev) return prev;
                                              const exists =
                                                prev.selectedOptionIds.includes(opt.id);
                                              return {
                                                ...prev,
                                                selectedOptionIds: exists
                                                  ? prev.selectedOptionIds.filter(
                                                      (id) => id !== opt.id
                                                    )
                                                  : [...prev.selectedOptionIds, opt.id],
                                              };
                                            })
                                          }
                                          className={`easy-compact min-h-[40px] px-3 py-1.5 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                                            selected
                                              ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                              : 'bg-[#F7F8F5] border-[#E8ECE4] text-[#434B40] hover:border-[#82B440]'
                                          }`}
                                        >
                                          {opt.name} +{formatWon(opt.priceDelta)}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                <p className="text-xs text-[#687064] bg-[#F7F8F5] rounded-lg px-2.5 py-1.5 break-keep">
                                  말로 대답 · 예: &ldquo;2인분&rdquo;, &ldquo;하나 더&rdquo;
                                  {summary.menu.options.length > 0
                                    ? `, “${summary.menu.options[0].name}”, “옵션 빼줘”`
                                    : ''}
                                </p>

                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => setActiveCheckoutEditPanel('none')}
                                    className="easy-compact px-3.5 py-1.5 rounded-lg bg-[#4E6E2A] text-white text-sm font-bold cursor-pointer"
                                  >
                                    완료
                                  </button>
                                </div>
                              </div>
                            )}

                            {activeCheckoutEditPanel === 'payment' && (
                              <div className="space-y-2.5">
                                <div className="text-sm sm:text-[15px] font-bold text-[#3D5720]">
                                  어떤 수단으로 결제할까요?
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {paymentOptions.map((opt) => {
                                    const active =
                                      activeDraft.paymentMethod === opt.id;
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => {
                                          setVoiceCheckoutDraft((prev) =>
                                            prev
                                              ? { ...prev, paymentMethod: opt.id }
                                              : prev
                                          );
                                          setActiveCheckoutEditPanel('none');
                                        }}
                                        className={`easy-compact min-h-[40px] px-3 py-1.5 rounded-xl border text-sm font-bold cursor-pointer transition-colors ${
                                          active
                                            ? 'bg-[#4E6E2A] border-[#4E6E2A] text-white'
                                            : 'bg-white border-[#E8ECE4] text-[#434B40] hover:bg-[#EAF1E2]'
                                        }`}
                                      >
                                        {opt.shortLabel}
                                      </button>
                                    );
                                  })}
                                </div>
                                <p className="text-xs text-[#687064] bg-[#F7F8F5] rounded-lg px-2.5 py-1.5 break-keep">
                                  말로 대답 · 예: &ldquo;토스페이&rdquo;, &ldquo;네이버페이&rdquo;, &ldquo;등록카드&rdquo;
                                </p>
                              </div>
                            )}

                            {activeCheckoutEditPanel === 'delivery' && (
                              <div className="space-y-2.5">
                                <div className="text-sm sm:text-[15px] font-bold text-[#3D5720]">
                                  배송 방식을 골라주세요
                                </div>
                                <div className="space-y-2">
                                  {DELIVERY_METHOD_OPTIONS.map((opt) => {
                                    const active =
                                      (activeDraft.deliveryMethod ?? 'partner_direct') ===
                                      opt.id;
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => {
                                          setVoiceCheckoutDraft((prev) =>
                                            prev
                                              ? { ...prev, deliveryMethod: opt.id }
                                              : prev
                                          );
                                          setActiveCheckoutEditPanel('none');
                                        }}
                                        className={`w-full easy-compact px-3.5 py-2.5 rounded-xl border text-left flex items-start justify-between gap-2.5 cursor-pointer transition-colors ${
                                          active
                                            ? 'bg-[#EAF1E2] border-[#4E6E2A] text-[#3D5720]'
                                            : 'bg-white border-[#E8ECE4] text-[#3F473D] hover:border-[#82B440]'
                                        }`}
                                      >
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-sm sm:text-[15px] font-bold break-keep">
                                              {opt.label}
                                            </span>
                                            <span
                                              className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                                active
                                                  ? 'bg-[#4E6E2A] text-white'
                                                  : 'bg-[#F0F3EC] text-[#4E6E2A]'
                                              }`}
                                            >
                                              {opt.badge}
                                            </span>
                                          </div>
                                          <p className="text-xs sm:text-sm text-[#555E52] break-keep leading-snug">
                                            {opt.description}
                                          </p>
                                        </div>
                                        {active && (
                                          <CheckCircle2 className="w-5 h-5 text-[#4E6E2A] shrink-0 mt-0.5" />
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                                {summary.deliveryFeeCalc.nextTierLabel && (
                                  <p className="text-xs font-semibold text-[#4E6E2A] bg-[#F7F8F5] px-3 py-1.5 rounded-lg">
                                    {summary.deliveryFeeCalc.nextTierLabel}
                                  </p>
                                )}
                                <p className="text-xs text-[#687064] bg-[#F7F8F5] rounded-lg px-2.5 py-1.5 break-keep">
                                  말로 대답 · 예: &ldquo;동네 파트너&rdquo;, &ldquo;자동 묶음배송&rdquo;, &ldquo;한집 빠른배송&rdquo;, &ldquo;2번&rdquo;
                                </p>
                              </div>
                            )}

                            {activeCheckoutEditPanel === 'extras' && (
                              <div className="space-y-2.5">
                                <div className="text-sm sm:text-[15px] font-bold text-[#3D5720]">
                                  {summary.store.name} 다른 메뉴 추가
                                </div>
                                <div className="space-y-2">
                                  {otherStoreMenus.slice(0, 4).map((extraM) => {
                                    const curExtras = activeDraft.extraItems ?? [];
                                    const exQty =
                                      curExtras.find((it) => it.menuId === extraM.id)
                                        ?.quantity ?? 0;
                                    const updateDraftExtra = (delta: number) => {
                                      setVoiceCheckoutDraft((prev) => {
                                        if (!prev) return prev;
                                        const list = prev.extraItems ?? [];
                                        const idx = list.findIndex(
                                          (it) => it.menuId === extraM.id
                                        );
                                        let nextList: CartLineItem[];
                                        if (idx === -1) {
                                          if (delta <= 0) return prev;
                                          nextList = [
                                            ...list,
                                            {
                                              menuId: extraM.id,
                                              quantity: 1,
                                              selectedOptionIds: [],
                                            },
                                          ];
                                        } else {
                                          const nq = list[idx].quantity + delta;
                                          nextList =
                                            nq <= 0
                                              ? list.filter((_, i) => i !== idx)
                                              : list.map((it, i) =>
                                                  i === idx
                                                    ? {
                                                        ...it,
                                                        quantity: Math.min(
                                                          extraM.stock,
                                                          nq
                                                        ),
                                                      }
                                                    : it
                                                );
                                        }
                                        return { ...prev, extraItems: nextList };
                                      });
                                    };
                                    return (
                                      <div
                                        key={extraM.id}
                                        className="flex items-center justify-between gap-2.5 bg-[#F7F8F5] px-3 py-2 rounded-xl border border-[#E8ECE4]"
                                      >
                                        <div className="min-w-0">
                                          <p className="text-sm font-semibold text-[#1A1D1A] break-keep">
                                            {extraM.name}
                                          </p>
                                          <p className="text-xs sm:text-sm font-mono text-[#4E6E2A]">
                                            {formatWon(getEffectiveMenuPrice(extraM))}
                                          </p>
                                        </div>
                                        {exQty === 0 ? (
                                          <button
                                            type="button"
                                            onClick={() => updateDraftExtra(1)}
                                            className="easy-compact min-h-[36px] px-3 py-1 rounded-lg bg-[#EAF1E2] text-[#3D5720] text-xs sm:text-sm font-bold shrink-0 cursor-pointer"
                                          >
                                            + 추가
                                          </button>
                                        ) : (
                                          <div className="inline-flex items-center gap-1.5 shrink-0">
                                            <button
                                              type="button"
                                              onClick={() => updateDraftExtra(-1)}
                                              aria-label={`${extraM.name} 수량 감소`}
                                              className="easy-compact w-7 h-7 rounded border border-[#D4E1C5] bg-white text-sm font-bold cursor-pointer"
                                            >
                                              -
                                            </button>
                                            <span className="w-5 text-center font-mono text-sm font-bold">
                                              {exQty}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => updateDraftExtra(1)}
                                              aria-label={`${extraM.name} 수량 증가`}
                                              className="easy-compact w-7 h-7 rounded bg-[#4E6E2A] text-white text-sm font-bold cursor-pointer"
                                            >
                                              +
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                                <p className="text-xs text-[#687064] bg-[#F7F8F5] rounded-lg px-2.5 py-1.5 break-keep">
                                  말로 대답 · 예: &ldquo;{otherStoreMenus[0]?.name ?? '메뉴명'}&rdquo;, &ldquo;1번&rdquo;, &ldquo;완료&rdquo;
                                </p>
                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => setActiveCheckoutEditPanel('none')}
                                    className="easy-compact px-3.5 py-1.5 rounded-lg bg-[#4E6E2A] text-white text-sm font-bold cursor-pointer"
                                  >
                                    완료
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="max-w-lg px-4 py-2.5 rounded-xl bg-white border border-[#E8ECE4] text-sm text-[#687064]">
                        {summary.store.name} · {summary.menu.name} {summary.qty}인분 (
                        {formatWon(summary.finalTotal)}) · 종료됨
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          );
        })}

        {voiceAutoplayBlocked && voiceReplyEnabled && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={handleUnlockVoiceGreeting}
              className="min-h-[42px] px-4 py-2 bg-[#4E6E2A] hover:bg-[#3F5A21] text-white text-xs sm:text-sm font-bold rounded-2xl shadow-md inline-flex items-center gap-2 cursor-pointer transition-colors"
            >
              <Volume2 className="w-4 h-4 shrink-0" />
              <span>터치해서 바로 음성 주문 시작하기 (&quot;어떤 음식을 찾아드릴까요?&quot;)</span>
            </button>
          </div>
        )}

        {showVoiceTips && (
          <div className="bg-white border border-[#D4E1C5] rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-[#1A1D1A]">
              <span>음성 입력 예시 문장을 눌러 바로 상담해보세요</span>
              <button
                type="button"
                onClick={() => setShowVoiceTips(false)}
                className="text-[#687064] cursor-pointer"
              >
                닫기
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {VOICE_TRANSCRIPT_SAMPLES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => {
                    setShowVoiceTips(false);
                    runChatQuery(s.text);
                  }}
                  className="px-3 py-1.5 bg-[#F7F8F5] hover:bg-[#EAF1E2] border border-[#E8ECE4] rounded-xl text-xs font-semibold text-[#1A1D1A] cursor-pointer"
                >
                  “{s.text}”
                </button>
              ))}
            </div>
          </div>
        )}

        {isAnalyzing && (
          <div className="flex items-start gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#EAF6F0] border border-[#CBE3D7] p-1 shadow-2xs flex items-center justify-center shrink-0 overflow-hidden">
              <AlleBotIllustration size="sm" variant="bowl" />
            </div>
            <div className="bg-white border border-[#D4E1C5] rounded-2xl rounded-tl-xs px-4 py-3 text-xs font-semibold text-[#3D5720] shadow-sm inline-flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#4E6E2A] animate-pulse shrink-0" />
              <span>{analyzingStatus.bubbleText}</span>
            </div>
          </div>
        )}

        <div ref={bottomAnchorRef} />
      </div>

      {/* Simple Easy-Mode Input Bar */}
      <div className="bg-white border-t border-[#E8ECE4] px-4 sm:px-6 py-3.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runChatQuery(input);
          }}
          className={`min-w-0 w-full p-1.5 rounded-2xl bg-[#F7F8F5] border transition-colors flex items-center gap-2 ${
            isListening
              ? 'border-red-400 ring-1 ring-red-400/30'
              : 'border-[#D4E1C5] focus-within:border-[#4E6E2A] focus-within:ring-1 focus-within:ring-[#4E6E2A]/20'
          }`}
        >
          <button
            type="button"
            onClick={handleMicToggle}
            aria-label={isListening ? '음성 중지' : '음성으로 말하기'}
            className={`easy-compact min-w-[48px] min-h-[48px] rounded-xl flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
              isListening
                ? 'bg-red-600 text-white'
                : 'bg-[#4E6E2A] hover:bg-[#3F5A21] text-white'
            }`}
          >
            {isListening ? (
              <MicOff className="w-5 h-5" />
            ) : (
              <Mic className="w-5 h-5" />
            )}
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="예: 따뜻한 국밥 1그릇, 바삭한 치킨 추천해줘"
            className="flex-1 min-w-0 w-full min-h-[48px] px-2 bg-transparent text-base text-[#1A1D1A] placeholder:text-[#687064] focus:outline-none"
          />

          <button
            type="submit"
            disabled={!input.trim()}
            aria-label="전송"
            className="easy-compact min-w-[48px] min-h-[48px] px-4 rounded-xl bg-[#1A1D1A] hover:bg-[#2F352F] disabled:bg-[#E8ECE4] disabled:text-[#919A8D] text-white font-bold flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>

      {/* AI Recommended Menu Spotlight Popup (shows menu while AI explains it) */}
      <AnimatePresence>
        {recommendedSpotlight &&
          (() => {
            const spotMenuId =
              recommendedSpotlight.menuIds[recommendedSpotlight.activeIndex];
            const spotMenu = spotMenuId ? menuMap.get(spotMenuId) : undefined;
            const spotStore = spotMenu
              ? storeMap.get(spotMenu.storeId)
              : undefined;
            if (!spotMenu || !spotStore) return null;

            const spotServings = Math.min(
              Math.max(1, recommendedSpotlight.servings),
              Math.max(1, spotMenu.stock)
            );
            const effectivePrice = getEffectiveMenuPrice(spotMenu);
            const spotMenuSubtotal = effectivePrice * spotServings;
            const spotPackagingFee = calculateStorePackagingFee(
              spotStore,
              spotMenuSubtotal
            ).finalPackagingFee;
            const totalWithFee =
              spotMenuSubtotal + spotStore.deliveryFee + spotPackagingFee;
            const effectiveMin =
              spotMenu.estimatedMinutes + (spotStore.extraPrepMinutes ?? 0);
            const isSameStore = spotMenu.storePrice === spotMenu.pricePerPerson;
            const hasClosingDiscount =
              (spotMenu.closingDiscountPercent ?? 0) > 0;
            const wished = wishlistIds.includes(spotMenu.id);
            const spotReviews = reviews.filter((r) => r.menuId === spotMenu.id);
            const reviewSummary = buildRuleReviewSummary(spotReviews);

            return (
              <motion.div
                key="ai-recommended-spotlight"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setRecommendedSpotlight(null)}
                role="dialog"
                aria-modal="true"
                aria-label={`${spotMenu.name} 바로 추천 설명`}
                className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center pt-16 sm:pt-20 px-0 sm:px-4 pb-0 sm:pb-4 overscroll-none touch-none"
              >
                <motion.div
                  initial={{ y: 28, opacity: 0, scale: 0.97 }}
                  animate={{ y: 0, opacity: 1, scale: 1 }}
                  exit={{ y: 20, opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.22, ease: 'easeOut' }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full sm:max-w-lg max-h-[78vh] bg-white rounded-t-3xl sm:rounded-3xl border border-[#DCE7CF] shadow-2xl overflow-hidden flex flex-col touch-pan-y"
                >
                  {/* Top Switcher Bar: Switch Between Top Recommendations */}
                  {recommendedSpotlight.menuIds.length > 1 && (
                    <div className="px-4 py-2.5 bg-[#FAFCF8] border-b border-[#E8ECE4] space-y-1.5 shrink-0">
                      <div className="flex items-center justify-between text-xs font-bold text-[#687064]">
                        <span>다른 추천 메뉴 바로 비교</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              switchSpotlightIndex(
                                recommendedSpotlight.activeIndex - 1
                              )
                            }
                            aria-label="이전 추천 메뉴"
                            className="w-7 h-7 rounded-lg border border-[#E8ECE4] bg-white hover:bg-[#F7F8F5] flex items-center justify-center cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              switchSpotlightIndex(
                                recommendedSpotlight.activeIndex + 1
                              )
                            }
                            aria-label="다음 추천 메뉴"
                            className="w-7 h-7 rounded-lg border border-[#E8ECE4] bg-white hover:bg-[#F7F8F5] flex items-center justify-center cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                        {recommendedSpotlight.menuIds.map((mId, idx) => {
                          const m = menuMap.get(mId);
                          if (!m) return null;
                          const isActive =
                            idx === recommendedSpotlight.activeIndex;
                          return (
                            <button
                              key={mId}
                              ref={(el) => {
                                spotlightPillRefs.current[idx] = el;
                              }}
                              type="button"
                              onClick={() => switchSpotlightIndex(idx)}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 cursor-pointer transition-colors ${
                                isActive
                                  ? 'bg-[#3D5720] text-white'
                                  : 'bg-[#F0F3EC] text-[#4A5048] hover:bg-[#EAF1E2]'
                              }`}
                            >
                              {idx + 1}순위 · {m.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Top Visual Image */}
                  <div className="relative h-44 sm:h-48 w-full shrink-0 overflow-hidden bg-[#F7F8F5]">
                    <FoodImage
                      src={spotMenu.image}
                      alt={spotMenu.name}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-black/25" />

                    {/* Top Badges */}
                    <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2.5 py-1 rounded-full bg-[#3D5720] text-white text-xs font-bold inline-flex items-center gap-1 shadow-sm">
                          <Sparkles className="w-3.5 h-3.5" />
                          바로 추천 {recommendedSpotlight.activeIndex + 1}순위
                        </span>
                        {isSpeaking && (
                          <span className="px-2.5 py-1 rounded-full bg-white/95 text-[#3D5720] text-xs font-bold inline-flex items-center gap-1 shadow-sm animate-pulse">
                            <AudioLines className="w-3.5 h-3.5 text-[#82B440]" />
                            바로 설명 중
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleWishlist(spotMenu.id)}
                          aria-label={`${spotMenu.name} 찜하기`}
                          className="w-9 h-9 rounded-full bg-white/90 hover:bg-white text-[#1A1D1A] flex items-center justify-center shadow-sm cursor-pointer"
                        >
                          <Heart
                            className={`w-4 h-4 ${
                              wished
                                ? 'fill-red-500 text-red-500'
                                : 'text-[#687064]'
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRecommendedSpotlight(null)}
                          aria-label="추천 메뉴 팝업 닫기"
                          className="w-9 h-9 rounded-full bg-white/90 hover:bg-white text-[#1A1D1A] flex items-center justify-center shadow-sm cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Bottom-Right Price/Discount Pills Only (keeps photo uncluttered) */}
                    {(isSameStore || hasClosingDiscount) && (
                      <div className="absolute bottom-3 right-3 flex items-center gap-1.5">
                        {isSameStore && (
                          <span className="px-2.5 py-0.5 rounded-md bg-white/95 text-[#3D5720] text-[11px] font-bold shadow-sm">
                            매장 동일가 ✓
                          </span>
                        )}
                        {hasClosingDiscount && (
                          <span className="px-2.5 py-0.5 rounded-md bg-amber-600 text-white text-[11px] font-bold shadow-sm">
                            마감 -{spotMenu.closingDiscountPercent}%
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Scrollable Body */}
                  <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto overscroll-contain touch-pan-y flex-1">
                    {/* Clear Store & Menu Title Below Image */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs text-[#687064] font-medium">
                        <span className="truncate font-semibold text-[#4E6E2A]">
                          {spotStore.name}
                        </span>
                        <span className="inline-flex items-center gap-1 font-bold text-[#1A1D1A] shrink-0">
                          <Star className="w-3.5 h-3.5 fill-[#82B440] text-[#82B440]" />
                          {(spotStore.rating ?? 4.9).toFixed(1)}
                        </span>
                      </div>
                      <h2 className="text-lg sm:text-xl font-bold text-[#1A1D1A] leading-snug">
                        {spotMenu.name}
                      </h2>
                    </div>

                    {/* Price & Delivery Conditions Card */}
                    <div className="p-3.5 rounded-2xl bg-[#F7F8F5] border border-[#E8ECE4] space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs text-[#687064]">
                            1인분 {formatWon(effectivePrice)} · 배달비{' '}
                            {spotStore.deliveryFee === 0
                              ? '무료'
                              : formatWon(spotStore.deliveryFee)}
                            {' · '}
                            {spotPackagingFee === 0
                              ? '포장비 무료'
                              : `포장 실비 ${formatWon(spotPackagingFee)}`}
                          </div>
                          <div className="text-base font-bold text-[#3D5720] tabular-nums mt-0.5">
                            {spotServings}인분 합계 {formatWon(totalWithFee)}
                          </div>
                        </div>
                        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#DCE7CF] text-xs font-bold text-[#1A1D1A] tabular-nums">
                          <Clock className="w-3.5 h-3.5 text-[#4E6E2A]" />
                          약 {effectiveMin}분 도착
                        </div>
                      </div>
                      {spotMenu.aiReason && (
                        <p className="text-xs text-[#3D5720] font-semibold pt-1.5 border-t border-[#E8ECE4]">
                          ✓ {spotMenu.aiReason}
                        </p>
                      )}
                      {(spotMenu.description || spotMenu.tags.length > 0) && (
                        <div className="space-y-1.5 pt-1">
                          {spotMenu.description && (
                            <p className="text-xs text-[#4A5048] leading-relaxed">
                              {spotMenu.description}
                            </p>
                          )}
                          {spotMenu.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {spotMenu.tags.slice(0, 5).map((tag) => (
                                <span
                                  key={tag}
                                  className="px-2 py-0.5 rounded-full bg-white border border-[#E8ECE4] text-[11px] font-medium text-[#687064]"
                                >
                                  #{tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Same-Store Other Menus Picker inside Spotlight */}
                    {(() => {
                      const spotOtherMenus = (
                        menusByStore.get(spotStore.id) ?? []
                      ).filter(
                        (m) =>
                          m.id !== spotMenu.id && !m.isSoldOut && m.stock >= 1
                      );
                      if (spotOtherMenus.length === 0) return null;
                      const spotExtras = (
                        extraItemsByStore[spotStore.id] ?? []
                      ).filter((it) => it.menuId !== spotMenu.id);
                      return (
                        <div className="p-3.5 rounded-2xl bg-[#FAFCF8] border border-[#DCE7CF] space-y-2.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-[#1A1D1A] inline-flex items-center gap-1.5">
                              <StoreIcon className="w-3.5 h-3.5 text-[#4E6E2A]" />
                              {spotStore.name} 다른 메뉴 함께 추가 (
                              {spotOtherMenus.length}개)
                            </span>
                            {onOpenStoreMenu && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRecommendedSpotlight(null);
                                  onOpenStoreMenu(spotStore.id, {
                                    highlightMenuId: spotMenu.id,
                                    initialServings: spotServings,
                                    initialOptionIds:
                                      stagedOptions[spotMenu.id] ?? [],
                                    preselectHighlight: true,
                                  });
                                }}
                                className="easy-compact text-[11px] font-bold text-[#4E6E2A] hover:underline shrink-0 cursor-pointer"
                              >
                                가게 전체 메뉴 보기 →
                              </button>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            {spotOtherMenus.slice(0, 4).map((other) => {
                              const exQty =
                                spotExtras.find((it) => it.menuId === other.id)
                                  ?.quantity ?? 0;
                              return (
                                <div
                                  key={other.id}
                                  className={`p-2 rounded-xl border flex items-center justify-between gap-2.5 ${
                                    exQty > 0
                                      ? 'bg-[#EAF1E2]/70 border-[#82B440]'
                                      : 'bg-white border-[#E8ECE4]'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-10 h-10 rounded-lg overflow-hidden border border-[#E8ECE4] shrink-0">
                                      <FoodImage
                                        src={other.image}
                                        alt={other.name}
                                        className="w-full h-full object-cover"
                                      />
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-xs font-bold text-[#1A1D1A] truncate">
                                        {other.name}
                                      </p>
                                      <p className="text-[11px] font-mono font-semibold text-[#4E6E2A] tabular-nums">
                                        {formatWon(getEffectiveMenuPrice(other))}
                                      </p>
                                    </div>
                                  </div>
                                  {exQty === 0 ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        adjustStoreExtraItem(
                                          spotStore.id,
                                          other,
                                          1
                                        )
                                      }
                                      className="easy-compact px-2.5 py-1.5 rounded-lg bg-[#EAF1E2] hover:bg-[#DCE7CF] text-[#3D5720] text-[11px] font-bold shrink-0 cursor-pointer"
                                    >
                                      + 추가
                                    </button>
                                  ) : (
                                    <div className="inline-flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          adjustStoreExtraItem(
                                            spotStore.id,
                                            other,
                                            -1
                                          )
                                        }
                                        aria-label={`${other.name} 수량 감소`}
                                        className="easy-compact w-7 h-7 rounded-lg bg-white border border-[#D4E1C5] text-xs font-bold cursor-pointer"
                                      >
                                        -
                                      </button>
                                      <span className="w-4 text-center font-mono text-xs font-bold text-[#3D5720]">
                                        {exQty}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          adjustStoreExtraItem(
                                            spotStore.id,
                                            other,
                                            1
                                          )
                                        }
                                        aria-label={`${other.name} 수량 증가`}
                                        className="easy-compact w-7 h-7 rounded-lg bg-[#4E6E2A] text-white text-xs font-bold cursor-pointer"
                                      >
                                        +
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Real Customer Reviews (Prominent & Readable) */}
                    <div className="p-3.5 rounded-2xl bg-[#FAFCF8] border border-[#DCE7CF] space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-[#1A1D1A] inline-flex items-center gap-1.5">
                          <MessageSquare className="w-3.5 h-3.5 text-[#4E6E2A]" />
                          실제 고객 리뷰 ({spotReviews.length}건)
                        </span>
                        {spotReviews.length > 0 && (
                          <span className="font-bold text-[#3D5720]">
                            ★{' '}
                            {(
                              spotReviews.reduce((sum, r) => sum + r.rating, 0) /
                              spotReviews.length
                            ).toFixed(1)}
                          </span>
                        )}
                      </div>
                      {spotReviews.length === 0 ? (
                        <p className="text-xs text-[#687064]">
                          아직 등록된 상세 리뷰가 없습니다.
                        </p>
                      ) : (
                        <>
                          <p className="text-xs text-[#4E6E2A] font-semibold">
                            {reviewSummary.headline}
                          </p>
                          <div className="space-y-2">
                            {spotReviews.slice(0, 3).map((rev) => (
                              <div
                                key={rev.id}
                                className="p-2.5 rounded-xl bg-white border border-[#E8ECE4] space-y-1 text-xs"
                              >
                                <div className="flex items-center justify-between text-[#687064]">
                                  <span className="font-bold text-[#1A1D1A]">
                                    {rev.author}
                                  </span>
                                  <span className="font-mono font-semibold text-[#4E6E2A]">
                                    ★ {rev.rating.toFixed(1)} · {rev.date}
                                  </span>
                                </div>
                                <p className="text-[#1A1D1A] leading-relaxed">
                                  {rev.content}
                                </p>
                                {rev.photos && rev.photos.length > 0 && (
                                  <div className="flex flex-wrap gap-2 pt-1">
                                    {rev.photos.map((photo, pIdx) => (
                                      <img
                                        key={`${photo.name}-${pIdx}`}
                                        src={photo.dataUrl}
                                        alt={photo.name}
                                        className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl object-cover border border-[#E8ECE4]"
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Sticky Bottom Actions + Always-Visible Mic Status */}
                  <div className="p-4 bg-[#FAFCF8] border-t border-[#E8ECE4] space-y-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={isSpeaking ? handleInterruptToListen : handleMicToggle}
                      className={`w-full px-3 py-1.5 rounded-xl text-[11px] font-bold flex items-center justify-between gap-2 cursor-pointer transition-colors border ${
                        isSpeaking
                          ? 'bg-[#EAF1E2] border-[#82B440] text-[#3D5720]'
                          : isListening
                            ? 'bg-red-50 border-red-200 text-red-700'
                            : 'bg-[#F0F3EC] border-[#E8ECE4] text-[#687064] hover:bg-[#EAF1E2]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        {isSpeaking ? (
                          <>
                            <Volume2 className="w-3.5 h-3.5 animate-pulse shrink-0" />
                            <span className="truncate">
                              바로 설명 중 (마이크 꺼짐) · 다 말하면 자동 켜짐
                            </span>
                          </>
                        ) : isListening ? (
                          <>
                            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
                            <Mic className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {interimTranscript
                                ? `마이크 켜짐 · “${interimTranscript}”`
                                : '마이크 켜짐 · “이거로 주문해”, “다음 메뉴”, “닫아”'}
                            </span>
                          </>
                        ) : (
                          <>
                            <MicOff className="w-3.5 h-3.5 shrink-0" />
                            <span>마이크 꺼짐 · 눌러서 켜기</span>
                          </>
                        )}
                      </span>
                      <span className="shrink-0 text-[10px] underline">
                        {isSpeaking
                          ? '정지하고 말하기'
                          : isListening
                            ? '끄기'
                            : '켜기'}
                      </span>
                    </button>
                    {(() => {
                      const spotExtras = (
                        extraItemsByStore[spotStore.id] ?? []
                      ).filter((it) => it.menuId !== spotMenu.id);
                      const spotExtrasSubtotal = spotExtras.reduce(
                        (sum, it) => {
                          const m = menuMap.get(it.menuId);
                          return m
                            ? sum + getEffectiveMenuPrice(m) * it.quantity
                            : sum;
                        },
                        0
                      );
                      const combinedSpotTotal = totalWithFee + spotExtrasSubtotal;
                      const combinedSpotItems: CartLineItem[] = [
                        {
                          menuId: spotMenu.id,
                          quantity: spotServings,
                          selectedOptionIds: stagedOptions[spotMenu.id] ?? [],
                        },
                        ...spotExtras,
                      ];

                      return (
                        <div className="space-y-2">
                          {spotExtras.length > 0 && (
                            <div className="flex items-center justify-between text-xs px-1">
                              <span className="font-semibold text-[#3D5720]">
                                기본 + 추가 메뉴 ({combinedSpotItems.length}종)
                              </span>
                              <span className="font-mono font-bold text-[#3D5720] tabular-nums">
                                합계 {formatWon(combinedSpotTotal)}
                              </span>
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  spotExtras.length > 0 &&
                                  onAddMultipleToCart
                                ) {
                                  onAddMultipleToCart(
                                    spotStore.id,
                                    combinedSpotItems
                                  );
                                } else if (onAddToCart) {
                                  onAddToCart(spotMenu.id, spotServings, []);
                                } else {
                                  handleStageMenuInChat(spotMenu, spotServings);
                                }
                                setRecommendedSpotlight(null);
                              }}
                              className="min-h-[44px] px-3 py-2.5 rounded-xl border border-[#DCE7CF] bg-[#EAF1E2] hover:bg-[#DCE7CF] text-[#3D5720] text-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <ShoppingBag className="w-4 h-4" />
                              <span>
                                {spotExtras.length > 0
                                  ? `장바구니 (${combinedSpotItems.length}종)`
                                  : '장바구니 담기'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRecommendedSpotlight(null);
                                openCheckoutDraftMessage({
                                  menuId: spotMenu.id,
                                  servings: spotServings,
                                  selectedOptionIds:
                                    stagedOptions[spotMenu.id] ?? [],
                                  extraItems: spotExtras,
                                  paymentMethod: 'kakaopay',
                                  customerNote: defaultNote ?? '',
                                });
                              }}
                              className="min-h-[44px] px-3 py-2.5 rounded-xl bg-[#3D5720] hover:bg-[#2F4418] text-white text-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <Zap className="w-4 h-4" />
                              <span>
                                {spotExtras.length > 0
                                  ? `${formatWon(combinedSpotTotal)} 바로 주문`
                                  : '이 메뉴 바로 주문'}
                              </span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </motion.div>
              </motion.div>
            );
          })()}
      </AnimatePresence>
    </div>
    </>
  );
}
