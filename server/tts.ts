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

export const ALLOWED_VOICES = ['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'] as const;
export type TtsVoice = (typeof ALLOWED_VOICES)[number];

export const DEFAULT_VOICE_BY_LANG: Record<Language, TtsVoice> = {
  en: 'Zephyr',
  hi: 'Kore',
};

const VOICE_SET = new Set<string>(ALLOWED_VOICES);
const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const;
const MAX_AUDIO_CACHE = 80;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const audioCache = new Map<string, string>();
const inFlightTts = new Map<string, Promise<TtsResult>>();
const modelCooldownUntil = new Map<string, number>();

export type TtsResult =
  | { ok: true; audioBase64: string; mimeType: 'audio/wav' | 'audio/mpeg'; voice: TtsVoice }
  | { ok: false; rateLimited: boolean };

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

export function resolveVoice(raw: unknown, lang: Language): TtsVoice {
  if (typeof raw === 'string' && VOICE_SET.has(raw)) {
    return raw as TtsVoice;
  }
  return DEFAULT_VOICE_BY_LANG[lang];
}

function cacheAudio(key: string, base64Wav: string) {
  if (audioCache.size >= MAX_AUDIO_CACHE) {
    const oldest = audioCache.keys().next().value;
    if (oldest) audioCache.delete(oldest);
  }
  audioCache.set(key, base64Wav);
  writeTtsCache(key, base64Wav);
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\[\]{}<>*_`#|~]+/g, ' ')
    .replace(/\s*[-–—|:]\s*(WATCH|LIVE|VIDEO|PHOTOS?|UPDATE|BREAKING)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSpokenScript(headline: string, summary: string, lang: Language): string {
  const cleanHeadline = cleanForSpeech(headline);
  const cleanSummary = cleanForSpeech(summary);
  if (!cleanSummary || cleanSummary.toLowerCase() === cleanHeadline.toLowerCase()) {
    return cleanHeadline;
  }
  const endsWithPunct = /[.!?।]$/.test(cleanHeadline);
  const separator = lang === 'hi' ? '। ' : '. ';
  return endsWithPunct
    ? `${cleanHeadline} ${cleanSummary}`
    : `${cleanHeadline}${separator}${cleanSummary}`;
}

function splitForTtsChunks(text: string, maxLen = 170): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const sentences = cleaned.match(/[^.!?।]+[.!?।]*/g) ?? [cleaned];
  const chunks: string[] = [];
  let current = '';

  for (const raw of sentences) {
    const part = raw.trim();
    if (!part) continue;
    const candidate = current ? `${current} ${part}` : part;
    if (candidate.length <= maxLen) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (part.length <= maxLen) {
      current = part;
    } else {
      const words = part.split(' ');
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (next.length > maxLen && current) {
          chunks.push(current);
          current = word.slice(0, maxLen);
        } else {
          current = next;
        }
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 6);
}

async function synthesizeGoogleTtsMp3(script: string, lang: Language): Promise<string | null> {
  const chunks = splitForTtsChunks(script, 170);
  if (chunks.length === 0) return null;
  const tl = lang === 'hi' ? 'hi' : 'en-IN';
  const buffers: Buffer[] = [];

  for (const chunk of chunks) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const params = new URLSearchParams({
        ie: 'UTF-8',
        client: 'tw-ob',
        tl,
        q: chunk,
      });
      const res = await fetch(`https://translate.googleapis.com/translate_tts?${params.toString()}`, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.8',
        },
      });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      if (arr.byteLength === 0) return null;
      buffers.push(Buffer.from(arr));
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  return Buffer.concat(buffers).toString('base64');
}

export async function synthesizeStoryAudio(input: {
  storyId: string;
  headline: string;
  summary: string;
  lang: Language;
  voice?: TtsVoice;
}): Promise<TtsResult> {
  const voice = input.voice ?? DEFAULT_VOICE_BY_LANG[input.lang];
  const cacheKey = `${input.storyId}:${input.lang}:${voice}`;
  const fallbackCacheKey = `${input.storyId}:${input.lang}:gt-mp3`;

  const cached = audioCache.get(cacheKey);
  if (cached) return { ok: true, audioBase64: cached, mimeType: 'audio/wav', voice };

  const diskCached = readTtsCache(cacheKey);
  if (diskCached) {
    if (audioCache.size >= MAX_AUDIO_CACHE) {
      const oldest = audioCache.keys().next().value;
      if (oldest) audioCache.delete(oldest);
    }
    audioCache.set(cacheKey, diskCached);
    return { ok: true, audioBase64: diskCached, mimeType: 'audio/wav', voice };
  }

  const existing = inFlightTts.get(cacheKey);
  if (existing) {
    return existing;
  }

  const script = buildSpokenScript(input.headline, input.summary, input.lang).slice(0, 900);
  if (!script) return { ok: false, rateLimited: false };

  const tryGoogleFallback = async (): Promise<TtsResult | null> => {
    const cachedFb = audioCache.get(fallbackCacheKey) ?? readTtsCache(fallbackCacheKey);
    if (cachedFb) {
      return { ok: true, audioBase64: cachedFb, mimeType: 'audio/mpeg', voice };
    }
    const mp3Base64 = await synthesizeGoogleTtsMp3(script, input.lang);
    if (!mp3Base64) return null;
    cacheAudio(fallbackCacheKey, mp3Base64);
    return { ok: true, audioBase64: mp3Base64, mimeType: 'audio/mpeg', voice };
  };

  const now = Date.now();
  const availableModels = TTS_MODELS.filter(
    (model) => now >= (modelCooldownUntil.get(model) ?? 0),
  );

  const task = (async (): Promise<TtsResult> => {
    let sawRateLimit = availableModels.length === 0;

    if (process.env.GEMINI_API_KEY?.trim() && availableModels.length > 0) {
      const stylePrompt =
        input.lang === 'hi'
          ? 'Warm, natural, relaxed human speaker reading everyday Hindi clearly and smoothly. Conversational pace, soft natural pauses between sentences, gentle intonation. Simple and pleasant to listen to, never stiff or robotic.'
          : 'Warm, natural, relaxed human speaker reading simple English news clearly and smoothly. Friendly conversational pace, soft natural pauses between sentences, gentle intonation. Easy and pleasant to listen to, never stiff or robotic.';

      for (const model of availableModels) {
        try {
          const interaction = await audioAi.interactions.create(
            {
              model,
              input: [
                {
                  type: 'text',
                  text: script,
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
                    language: input.lang === 'hi' ? 'hi-IN' : 'en-US',
                    voice,
                  },
                ],
              },
              store: false,
            },
            { maxRetries: 0, timeout: 15000 },
          );

          const base64Data = interaction.output_audio?.data;
          if (base64Data) {
            cacheAudio(cacheKey, base64Data);
            return { ok: true, audioBase64: base64Data, mimeType: 'audio/wav', voice };
          }
        } catch (error) {
          const status = (error as { status?: number })?.status;
          const msg = error instanceof Error ? error.message : String(error);
          const isRateLimited = status === 429 || /429|rate limit|too_many_requests/i.test(msg);
          if (isRateLimited) {
            sawRateLimit = true;
            modelCooldownUntil.set(model, Date.now() + parseRetryDelayMs(msg));
            continue;
          }
          console.warn(`[tts] ${model} failed:`, msg);
        }
      }
    }

    // Reliable MP3 audio fallback whenever Gemini TTS is unavailable or rate-limited.
    const fallbackResult = await tryGoogleFallback();
    if (fallbackResult) return fallbackResult;

    return { ok: false, rateLimited: sawRateLimit };
  })().finally(() => {
    inFlightTts.delete(cacheKey);
  });

  inFlightTts.set(cacheKey, task);
  return task;
}
