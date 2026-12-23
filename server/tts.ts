import { GoogleGenAI } from '@google/genai';
import type { Language } from '../src/types.ts';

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
const MAX_AUDIO_CACHE = 50;
const RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
const audioCache = new Map<string, string>();
const inFlightTts = new Map<string, Promise<TtsResult>>();
let rateLimitedUntilMs = 0;

export type TtsResult =
  | { ok: true; audioBase64: string; voice: TtsVoice }
  | { ok: false; rateLimited: boolean };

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

export async function synthesizeStoryAudio(input: {
  storyId: string;
  headline: string;
  summary: string;
  lang: Language;
  voice?: TtsVoice;
}): Promise<TtsResult> {
  const voice = input.voice ?? DEFAULT_VOICE_BY_LANG[input.lang];
  const cacheKey = `${input.storyId}:${input.lang}:${voice}`;

  const cached = audioCache.get(cacheKey);
  if (cached) return { ok: true, audioBase64: cached, voice };

  if (Date.now() < rateLimitedUntilMs) {
    return { ok: false, rateLimited: true };
  }

  const existing = inFlightTts.get(cacheKey);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<TtsResult> => {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      console.warn('[tts] GEMINI_API_KEY is not configured.');
      return { ok: false, rateLimited: false };
    }

    const script = buildSpokenScript(input.headline, input.summary, input.lang).slice(0, 900);
    if (!script) return { ok: false, rateLimited: false };

    const stylePrompt =
      input.lang === 'hi'
        ? 'Warm, natural, relaxed human speaker reading everyday Hindi clearly and smoothly. Conversational pace, soft natural pauses between sentences, gentle intonation. Simple and pleasant to listen to, never stiff or robotic.'
        : 'Warm, natural, relaxed human speaker reading simple English news clearly and smoothly. Friendly conversational pace, soft natural pauses between sentences, gentle intonation. Easy and pleasant to listen to, never stiff or robotic.';

    try {
      const interaction = await audioAi.interactions.create(
        {
          model: 'gemini-3.8-flash-lite-tts',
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
      if (!base64Data) {
        console.warn('[tts] Empty audio response returned.');
        return { ok: false, rateLimited: false };
      }

      cacheAudio(cacheKey, base64Data);
      return { ok: true, audioBase64: base64Data, voice };
    } catch (error) {
      const status = (error as { status?: number })?.status;
      const msg = error instanceof Error ? error.message : String(error);
      const isRateLimited = status === 429 || /429|rate limit|too_many_requests/i.test(msg);
      if (isRateLimited) {
        rateLimitedUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      }
      console.warn('[tts] Synthesis failed:', msg);
      return { ok: false, rateLimited: isRateLimited };
    }
  })().finally(() => {
    inFlightTts.delete(cacheKey);
  });

  inFlightTts.set(cacheKey, task);
  return task;
}
