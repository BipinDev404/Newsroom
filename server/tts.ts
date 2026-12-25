import { GoogleGenAI } from '@google/genai';
import type { Language } from '../src/types.ts';
import { readTtsCache, writeTtsCache } from './cache.ts';

// Module-scope client required for Gemini 3.8 TTS on v1beta.
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const TTS_MODEL = 'gemini-3.8-flash-tts' as const;
export const TTS_VOICE = 'Kore' as const;

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;
const MAX_TEXT_LENGTH = 1200;
const MAX_AUDIO_CACHE = 160;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
const MAX_COOLDOWN_MS = 10 * 60 * 1000;

const ENGLISH_STYLE_PROMPT =
  'Read aloud exactly as written without translating or rewriting. Loud, clear, confident, and warm Indian English news anchor with crisp diction and natural broadcast pacing.';

const HINDI_STYLE_PROMPT =
  'Read aloud exactly as written without translating or rewriting. Loud, clear, confident, and natural Hindi news anchor with crisp pronunciation and smooth broadcast pacing.';

const audioCache = new Map<string, string>();
const inFlightTts = new Map<string, Promise<TtsResult>>();
let rateLimitCooldownUntil = 0;

export type TtsFailureCode = 'invalid' | 'missing_key' | 'rate_limited' | 'auth' | 'unavailable';

export type TtsResult =
  | {
      ok: true;
      audioBase64: string;
      mimeType: 'audio/wav';
      voice: typeof TTS_VOICE;
      lang: Language;
      cached: boolean;
    }
  | {
      ok: false;
      code: TtsFailureCode;
      message: string;
    };

function normalizeText(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function detectLanguage(text: string, fallback: Language): Language {
  return DEVANAGARI_RE.test(text) ? 'hi' : fallback;
}

function parseRetryDelayMs(message: string): number {
  const match = message.match(/retry in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match || (!match[1] && !match[2] && !match[3])) {
    return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  }
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.ceil((hours * 3600 + minutes * 60 + seconds) * 1000);
  if (!Number.isFinite(totalMs) || totalMs <= 0) {
    return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  }
  return Math.min(totalMs, MAX_COOLDOWN_MS);
}

function setMemoryCache(key: string, base64Wav: string): void {
  if (audioCache.has(key)) {
    audioCache.delete(key);
  } else if (audioCache.size >= MAX_AUDIO_CACHE) {
    const oldest = audioCache.keys().next().value;
    if (oldest) audioCache.delete(oldest);
  }
  audioCache.set(key, base64Wav);
}

function friendlyMessage(code: TtsFailureCode, lang: Language): string {
  if (lang === 'hi') {
    switch (code) {
      case 'invalid':
        return 'पढ़ने के लिए कोई वैध वाक्य नहीं मिला।';
      case 'missing_key':
        return 'ऑडियो सेवा अभी कॉन्फ़िगर नहीं है। सर्वर पर GEMINI_API_KEY जोड़ें।';
      case 'rate_limited':
        return 'ऑडियो अनुरोध सीमा पूरी हो गई है। कृपया थोड़ी देर बाद फिर प्रयास करें।';
      case 'auth':
        return 'ऑडियो सेवा प्रमाणीकरण विफल रहा। सर्वर की API कुंजी जांचें।';
      default:
        return 'अभी ऑडियो तैयार नहीं हो सका। कृपया फिर से प्ले दबाएं।';
    }
  }
  switch (code) {
    case 'invalid':
      return 'No readable sentence was provided.';
    case 'missing_key':
      return 'Audio service is not configured yet. Add GEMINI_API_KEY on the server.';
    case 'rate_limited':
      return 'Audio limit reached. Please wait a moment and try again.';
    case 'auth':
      return 'Audio authentication failed. Please check the server API key.';
    default:
      return 'Could not generate audio right now. Please tap play to retry.';
  }
}

export async function synthesizeSpeechAudio(input: {
  text: string;
  lang: Language;
}): Promise<TtsResult> {
  const cleanText = normalizeText(input.text);
  const detectedLang = detectLanguage(cleanText, input.lang);

  if (!cleanText) {
    return {
      ok: false,
      code: 'invalid',
      message: friendlyMessage('invalid', detectedLang),
    };
  }

  if (cleanText.length > MAX_TEXT_LENGTH) {
    return {
      ok: false,
      code: 'invalid',
      message:
        detectedLang === 'hi'
          ? 'यह वाक्य बहुत लंबा है। कृपया छोटा वाक्य सुनें।'
          : 'This sentence is too long to read at once.',
    };
  }

  // Cache strictly by detected language, voice, model, and verbatim normalized text.
  const cacheKey = `${detectedLang}:${TTS_VOICE}:${TTS_MODEL}:${cleanText}`;

  const memCached = audioCache.get(cacheKey);
  if (memCached) {
    setMemoryCache(cacheKey, memCached);
    return {
      ok: true,
      audioBase64: memCached,
      mimeType: 'audio/wav',
      voice: TTS_VOICE,
      lang: detectedLang,
      cached: true,
    };
  }

  const diskCached = readTtsCache(cacheKey);
  if (diskCached) {
    setMemoryCache(cacheKey, diskCached);
    return {
      ok: true,
      audioBase64: diskCached,
      mimeType: 'audio/wav',
      voice: TTS_VOICE,
      lang: detectedLang,
      cached: true,
    };
  }

  const existing = inFlightTts.get(cacheKey);
  if (existing) {
    return existing;
  }

  if (!process.env.GEMINI_API_KEY?.trim()) {
    return {
      ok: false,
      code: 'missing_key',
      message: friendlyMessage('missing_key', detectedLang),
    };
  }

  if (Date.now() < rateLimitCooldownUntil) {
    return {
      ok: false,
      code: 'rate_limited',
      message: friendlyMessage('rate_limited', detectedLang),
    };
  }

  const isHindi = detectedLang === 'hi';
  const stylePrompt = isHindi ? HINDI_STYLE_PROMPT : ENGLISH_STYLE_PROMPT;

  const task = (async (): Promise<TtsResult> => {
    try {
      const interaction = await audioAi.interactions.create(
        {
          model: TTS_MODEL,
          input: [
            {
              type: 'text',
              text: cleanText,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: stylePrompt,
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [
              {
                language: isHindi ? 'hi-IN' : 'en-IN',
                voice: TTS_VOICE,
              },
            ],
          },
          store: false,
        },
        { maxRetries: 0, timeout: 20000 },
      );

      const base64Data = interaction.output_audio?.data;
      if (!base64Data) {
        return {
          ok: false,
          code: 'unavailable',
          message: friendlyMessage('unavailable', detectedLang),
        };
      }

      setMemoryCache(cacheKey, base64Data);
      writeTtsCache(cacheKey, base64Data);

      return {
        ok: true,
        audioBase64: base64Data,
        mimeType: 'audio/wav',
        voice: TTS_VOICE,
        lang: detectedLang,
        cached: false,
      };
    } catch (error) {
      const status = (error as { status?: number })?.status;
      const msg = error instanceof Error ? error.message : String(error);
      if (status === 429 || /429|rate limit|quota|too_many_requests/i.test(msg)) {
        rateLimitCooldownUntil = Date.now() + parseRetryDelayMs(msg);
        return {
          ok: false,
          code: 'rate_limited',
          message: friendlyMessage('rate_limited', detectedLang),
        };
      }
      if (status === 401 || status === 403 || /api key|unauthorized|permission/i.test(msg)) {
        console.warn('[tts] auth error:', msg);
        return {
          ok: false,
          code: 'auth',
          message: friendlyMessage('auth', detectedLang),
        };
      }
      console.warn(`[tts] ${TTS_MODEL} failed:`, msg);
      return {
        ok: false,
        code: 'unavailable',
        message: friendlyMessage('unavailable', detectedLang),
      };
    }
  })().finally(() => {
    inFlightTts.delete(cacheKey);
  });

  inFlightTts.set(cacheKey, task);
  return task;
}
