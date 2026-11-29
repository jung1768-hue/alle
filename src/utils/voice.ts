interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
  isFinal: boolean;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous?: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export type StopVoiceFn = (options?: { flush?: boolean }) => void;

export function mergeTranscriptParts(base: string, next: string): string {
  const cleanBase = base.trim().replace(/\s+/g, ' ');
  const cleanNext = next.trim().replace(/\s+/g, ' ');
  if (!cleanBase) return cleanNext;
  if (!cleanNext) return cleanBase;
  if (cleanNext === cleanBase) return cleanBase;

  const compactBase = cleanBase.replace(/\s+/g, '');
  const compactNext = cleanNext.replace(/\s+/g, '');
  if (compactNext === compactBase) {
    return cleanNext.length >= cleanBase.length ? cleanNext : cleanBase;
  }
  if (compactNext.startsWith(compactBase)) {
    return cleanNext;
  }
  if (compactBase.startsWith(compactNext) || compactBase.endsWith(compactNext)) {
    return cleanBase;
  }

  const baseTokens = cleanBase.split(' ');
  const nextTokens = cleanNext.split(' ');
  const maxOverlap = Math.min(baseTokens.length, nextTokens.length);
  for (let k = maxOverlap; k >= 1; k -= 1) {
    if (baseTokens.slice(-k).join(' ') === nextTokens.slice(0, k).join(' ')) {
      return [...baseTokens, ...nextTokens.slice(k)].join(' ');
    }
  }

  const maxCharOverlap = Math.min(compactBase.length, compactNext.length);
  for (let c = maxCharOverlap; c >= 2; c -= 1) {
    if (compactBase.slice(-c) === compactNext.slice(0, c)) {
      let seen = 0;
      let cutPos = 0;
      while (cutPos < cleanNext.length && seen < c) {
        if (!/\s/.test(cleanNext[cutPos])) {
          seen += 1;
        }
        cutPos += 1;
      }
      const remainder = cleanNext.slice(cutPos);
      return remainder ? `${cleanBase}${remainder}` : cleanBase;
    }
  }

  return `${cleanBase} ${cleanNext}`;
}

export function startKoreanVoiceInput(callbacks: {
  onTranscript: (text: string) => void;
  onInterim?: (text: string) => void;
  onErrorCode?: (error: string) => void;
  onUnavailableOrError: () => void;
  onEnd: () => void;
  continuous?: boolean;
  singleUtterance?: boolean;
  utterancePauseMs?: number;
}): StopVoiceFn {
  const Ctor = getSpeechRecognitionConstructor();
  if (!Ctor) {
    callbacks.onErrorCode?.('not-supported');
    callbacks.onUnavailableOrError();
    callbacks.onEnd();
    return () => {};
  }

  const useBufferedCapture = Boolean(callbacks.continuous || callbacks.singleUtterance);
  let stopped = false;
  let endNotified = false;
  let deliveredFinal = false;
  let processedFinalCount = 0;
  let lastSeenResultLength = 0;
  let bufferedFinal = '';
  let latestInterim = '';
  let flushTimer: number | null = null;
  let lastContinuousFinal = '';
  let lastFlushedCompact = '';
  let lastContinuousFinalAt = 0;

  const notifyEndOnce = () => {
    if (endNotified) return;
    endNotified = true;
    callbacks.onEnd();
  };

  const clearFlushTimer = () => {
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  try {
    const recognition = new Ctor();
    recognition.lang = 'ko-KR';
    recognition.continuous = useBufferedCapture;
    recognition.interimResults = Boolean(callbacks.onInterim || useBufferedCapture);
    recognition.maxAlternatives = 1;

    const flushBufferedUtterance = () => {
      clearFlushTimer();
      const candidate = mergeTranscriptParts(bufferedFinal, latestInterim).trim();
      processedFinalCount = Math.max(processedFinalCount, lastSeenResultLength);
      bufferedFinal = '';
      latestInterim = '';
      if (!candidate) return;

      const isShortAffirm = /^(네|예|응|어)$/.test(candidate);
      if (candidate.length < 2 && !isShortAffirm) {
        return;
      }

      const compactCandidate = candidate.replace(/\s+/g, '');
      const nowTs = Date.now();
      if (
        nowTs - lastContinuousFinalAt < 2500 &&
        (candidate === lastContinuousFinal ||
          (lastFlushedCompact &&
            (compactCandidate === lastFlushedCompact ||
              lastFlushedCompact.startsWith(compactCandidate))))
      ) {
        return;
      }

      lastContinuousFinal = candidate;
      lastFlushedCompact = compactCandidate;
      lastContinuousFinalAt = nowTs;
      callbacks.onInterim?.('');

      if (callbacks.singleUtterance) {
        stopped = true;
        try {
          recognition.stop();
        } catch {
          // ignore stop errors
        }
        callbacks.onTranscript(candidate);
        notifyEndOnce();
        return;
      }

      callbacks.onTranscript(candidate);
    };

    recognition.onresult = (event) => {
      if (stopped) return;

      if (useBufferedCapture) {
        lastSeenResultLength = event.results.length;
        if (event.results.length < processedFinalCount) {
          processedFinalCount = 0;
        }
        let startIdx =
          typeof event.resultIndex === 'number'
            ? event.resultIndex
            : processedFinalCount;
        if (startIdx < processedFinalCount) {
          startIdx = processedFinalCount;
        }

        let currentInterim = '';
        for (let i = startIdx; i < event.results.length; i += 1) {
          const res = event.results[i];
          const alt = res?.[0];
          const part = alt?.transcript?.trim() ?? '';
          if (!part) continue;
          if (res.isFinal) {
            processedFinalCount = i + 1;
            const compactPart = part.replace(/\s+/g, '');
            if (
              Date.now() - lastContinuousFinalAt < 2500 &&
              lastFlushedCompact &&
              (compactPart === lastFlushedCompact ||
                lastFlushedCompact.startsWith(compactPart))
            ) {
              continue;
            }
            bufferedFinal = mergeTranscriptParts(bufferedFinal, part);
          } else {
            currentInterim = mergeTranscriptParts(currentInterim, part);
          }
        }

        latestInterim = currentInterim;
        const combinedPreview = mergeTranscriptParts(bufferedFinal, latestInterim);
        callbacks.onInterim?.(combinedPreview);

        clearFlushTimer();
        if (combinedPreview) {
          const pauseMs = callbacks.utterancePauseMs ?? 1750;
          const isQuickCommand =
            !latestInterim &&
            /^(네|예|응|어|아니|아니요|취소|그만|닫아|다음\s*메뉴|결제해\s*줘|마이크\s*꺼)$/.test(
              bufferedFinal
            );
          const delayMs = latestInterim
            ? Math.max(pauseMs + 950, 2600)
            : isQuickCommand
              ? 800
              : pauseMs;
          flushTimer = window.setTimeout(() => {
            if (!stopped) {
              flushBufferedUtterance();
            }
          }, delayMs);
        }
        return;
      }

      if (deliveredFinal) return;

      if (!callbacks.onInterim) {
        let merged = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const part = event.results[i]?.[0]?.transcript?.trim() ?? '';
          if (part) merged = mergeTranscriptParts(merged, part);
        }
        if (merged) {
          deliveredFinal = true;
          callbacks.onTranscript(merged);
        } else {
          callbacks.onUnavailableOrError();
        }
        return;
      }

      let finalText = '';
      let interimText = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        const part = res?.[0]?.transcript ?? '';
        if (!part) continue;
        if (res.isFinal) {
          finalText = mergeTranscriptParts(finalText, part);
        } else {
          interimText = mergeTranscriptParts(interimText, part);
        }
      }

      const trimmedFinal = finalText.trim();
      if (trimmedFinal) {
        deliveredFinal = true;
        callbacks.onTranscript(trimmedFinal);
        return;
      }

      const trimmedInterim = interimText.trim();
      if (trimmedInterim) {
        callbacks.onInterim(trimmedInterim);
      }
    };

    recognition.onerror = (event) => {
      if (stopped) return;
      callbacks.onErrorCode?.(event?.error || 'unknown');
      callbacks.onUnavailableOrError();
    };

    recognition.onend = () => {
      clearFlushTimer();
      if (!stopped && useBufferedCapture && (bufferedFinal || latestInterim)) {
        flushBufferedUtterance();
      }
      if (!stopped) {
        notifyEndOnce();
      }
    };

    recognition.start();

    return (options?: { flush?: boolean }) => {
      if (stopped) return;
      clearFlushTimer();
      if (options?.flush && (bufferedFinal || latestInterim)) {
        flushBufferedUtterance();
      }
      if (!stopped) {
        stopped = true;
        bufferedFinal = '';
        latestInterim = '';
        try {
          recognition.stop();
        } catch {
          // ignore stop errors
        }
        notifyEndOnce();
      }
    };
  } catch {
    callbacks.onErrorCode?.('start-failed');
    callbacks.onUnavailableOrError();
    notifyEndOnce();
    return () => {};
  }
}

export function isSpeechSynthesisSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    ('speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined') ||
    typeof Audio !== 'undefined'
  );
}

let speechGeneration = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeFetchController: AbortController | null = null;
let serverTtsDisabled = false;
const ttsBlobUrlCache = new Map<string, string>();

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', () => {
      window.speechSynthesis.getVoices();
    });
  } catch {
    // ignore voice preload errors
  }
}

export function stopSpeaking(): void {
  speechGeneration += 1;

  if (activeFetchController) {
    try {
      activeFetchController.abort();
    } catch {
      // ignore abort errors
    }
    activeFetchController = null;
  }

  if (activeAudio) {
    try {
      activeAudio.onplay = null;
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // ignore audio pause errors
    }
    activeAudio = null;
  }

  if (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window
  ) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore speech synthesis cancellation errors
    }
  }
}

function formatKoreanForSpeech(rawText: string): string {
  return rawText
    .replace(/[✨🔥🧺🎁⚡→·💬☕☔✓🎙️🔊]/g, ', ')
    .replace(/(\d+),(\d{3})/g, '$1$2')
    .replace(/1순위/g, '첫 번째 추천')
    .replace(/2순위/g, '두 번째 추천')
    .replace(/3순위/g, '세 번째 추천')
    .replace(/%/g, '퍼센트')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitIntoNaturalSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [text];
}

function scoreKoreanVoice(v: SpeechSynthesisVoice): number {
  const lang = v.lang.toLowerCase();
  if (!lang.startsWith('ko')) return -999;

  const name = v.name.toLowerCase();
  let score = 10;

  if (name.includes('natural') || name.includes('neural')) score += 120;
  if (name.includes('online')) score += 60;
  if (name.includes('sunhi') || name.includes('hyunsu') || name.includes('injoon')) {
    score += 50;
  }
  if (name.includes('google') && (name.includes('한국') || name.includes('korean'))) {
    score += 95;
  }
  if (name.includes('yuna') || name.includes('sora') || name.includes('minsu')) {
    score += 90;
  }
  if (name.includes('samsung')) score += 55;
  if (!v.localService) score += 25;
  if (name.includes('heami')) score -= 80;

  return score;
}

function pickBestKoreanVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }
  const voices = window.speechSynthesis.getVoices();
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const s = scoreKoreanVoice(v);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return bestScore > 0 ? best : null;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function buildAudioObjectUrl(audioBase64: string, mimeType: string): string {
  const rawBytes = base64ToUint8Array(audioBase64);
  const lowerMime = mimeType.toLowerCase();

  if (lowerMime.includes('l16') || lowerMime.includes('pcm')) {
    const rateMatch = lowerMime.match(/rate=(\d+)/);
    const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;

    const wavBuffer = new ArrayBuffer(44 + rawBytes.length);
    const view = new DataView(wavBuffer);

    const writeAscii = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i += 1) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + rawBytes.length, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(36, 'data');
    view.setUint32(40, rawBytes.length, true);

    new Uint8Array(wavBuffer, 44).set(rawBytes);
    const blob = new Blob([wavBuffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  const blobBytes = new Uint8Array(rawBytes.length);
  blobBytes.set(rawBytes);
  const blob = new Blob([blobBytes], { type: mimeType || 'audio/mpeg' });
  return URL.createObjectURL(blob);
}

function speakWithBrowserSynthesis(
  cleaned: string,
  myGen: number,
  options?: {
    onStart?: () => void;
    onNearEnd?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): void {
  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    if (myGen === speechGeneration) options?.onError?.();
    return;
  }

  const sentences = splitIntoNaturalSentences(cleaned);
  let settled = false;
  let safetyTimer: number | null = null;
  let startedNotified = false;
  let nearEndNotified = false;

  const finish = (kind: 'end' | 'error') => {
    if (settled) return;
    settled = true;
    if (safetyTimer !== null) {
      window.clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    if (myGen !== speechGeneration) return;
    if (kind === 'end') {
      options?.onEnd?.();
    } else {
      options?.onError?.();
    }
  };

  try {
    window.speechSynthesis.cancel();
    const bestVoice = pickBestKoreanVoice();
    const maxWaitMs = Math.max(6000, cleaned.length * 185 + 3000);
    safetyTimer = window.setTimeout(() => finish('end'), maxWaitMs);

    const speakChunk = (idx: number) => {
      if (settled || myGen !== speechGeneration) return;
      if (idx >= sentences.length) {
        finish('end');
        return;
      }

      const utterance = new SpeechSynthesisUtterance(sentences[idx]);
      utterance.lang = 'ko-KR';
      utterance.rate = 0.96;
      utterance.pitch = 1.05;
      if (bestVoice) {
        utterance.voice = bestVoice;
      }

      utterance.onstart = () => {
        if (myGen === speechGeneration && !startedNotified) {
          startedNotified = true;
          options?.onStart?.();
        }
        if (
          myGen === speechGeneration &&
          !nearEndNotified &&
          idx === sentences.length - 1
        ) {
          nearEndNotified = true;
          options?.onNearEnd?.();
        }
      };

      utterance.onend = () => {
        if (settled || myGen !== speechGeneration) return;
        if (idx + 1 < sentences.length) {
          window.setTimeout(() => speakChunk(idx + 1), 95);
        } else {
          finish('end');
        }
      };

      utterance.onerror = () => finish('error');
      window.speechSynthesis.speak(utterance);
    };

    speakChunk(0);
  } catch {
    finish('error');
  }
}

export function speakKoreanText(
  rawText: string,
  options?: {
    onStart?: () => void;
    onNearEnd?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): void {
  stopSpeaking();
  const myGen = speechGeneration;

  if (!isSpeechSynthesisSupported()) {
    options?.onError?.();
    return;
  }

  const cleaned = formatKoreanForSpeech(rawText);
  if (!cleaned) {
    options?.onEnd?.();
    return;
  }

  const playAudioUrl = (objectUrl: string): Promise<boolean> =>
    new Promise((resolve) => {
      if (myGen !== speechGeneration || typeof Audio === 'undefined') {
        resolve(false);
        return;
      }
      const audio = new Audio(objectUrl);
      activeAudio = audio;
      let started = false;
      let nearEndNotified = false;

      audio.onplay = () => {
        if (myGen === speechGeneration && !started) {
          started = true;
          options?.onStart?.();
        }
      };
      audio.ontimeupdate = () => {
        if (
          myGen === speechGeneration &&
          !nearEndNotified &&
          Number.isFinite(audio.duration) &&
          audio.duration > 0 &&
          audio.duration - audio.currentTime <= 1.2
        ) {
          nearEndNotified = true;
          options?.onNearEnd?.();
        }
      };
      audio.onended = () => {
        if (activeAudio === audio) activeAudio = null;
        if (myGen === speechGeneration) {
          options?.onEnd?.();
        }
        resolve(true);
      };
      audio.onerror = () => {
        if (activeAudio === audio) activeAudio = null;
        resolve(false);
      };

      audio.play().catch((err: unknown) => {
        if (activeAudio === audio) activeAudio = null;
        const name =
          err && typeof err === 'object' && 'name' in err
            ? String((err as { name: string }).name)
            : '';
        if (name === 'NotAllowedError') {
          if (myGen === speechGeneration) options?.onError?.();
          resolve(true);
          return;
        }
        resolve(false);
      });
    });

  void (async () => {
    const cachedUrl = ttsBlobUrlCache.get(cleaned);
    if (cachedUrl) {
      const ok = await playAudioUrl(cachedUrl);
      if (ok || myGen !== speechGeneration) return;
    }

    if (
      !serverTtsDisabled &&
      typeof fetch !== 'undefined' &&
      typeof AbortController !== 'undefined'
    ) {
      const controller = new AbortController();
      activeFetchController = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), 3800);

      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: cleaned,
            voiceName: 'ko-KR-Neural2-A',
          }),
          signal: controller.signal,
        });
        window.clearTimeout(timeoutId);
        if (activeFetchController === controller) {
          activeFetchController = null;
        }
        if (myGen !== speechGeneration) return;

        if (res.ok) {
          const payload = (await res.json()) as {
            audioBase64?: string;
            mimeType?: string;
          };
          if (payload.audioBase64 && myGen === speechGeneration) {
            const url = buildAudioObjectUrl(
              payload.audioBase64,
              payload.mimeType ?? 'audio/mpeg'
            );
            if (ttsBlobUrlCache.size < 40) {
              ttsBlobUrlCache.set(cleaned, url);
            }
            const ok = await playAudioUrl(url);
            if (ok || myGen !== speechGeneration) return;
          }
        } else if (
          res.status === 400 ||
          res.status === 403 ||
          res.status === 404 ||
          res.status === 429 ||
          res.status === 503
        ) {
          // Disable server TTS for this session when key/quota/cap is reached
          serverTtsDisabled = true;
        }
      } catch {
        window.clearTimeout(timeoutId);
        if (activeFetchController === controller) {
          activeFetchController = null;
        }
        if (myGen !== speechGeneration) return;
      }
    }

    if (myGen === speechGeneration) {
      speakWithBrowserSynthesis(cleaned, myGen, options);
    }
  })();
}
