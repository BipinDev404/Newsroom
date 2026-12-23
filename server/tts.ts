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

const MAX_AUDIO_CACHE = 40;
const audioCache = new Map<string, string>();
const inFlightTts = new Map<string, Promise<string | null>>();

function cacheAudio(key: string, base64Wav: string) {
  if (audioCache.size >= MAX_AUDIO_CACHE) {
    const oldest = audioCache.keys().next().value;
    if (oldest) audioCache.delete(oldest);
  }
  audioCache.set(key, base64Wav);
}

function buildSpokenScript(headline: string, summary: string, lang: Language): string {
  const cleanHeadline = headline.replace(/\s+/g, ' ').trim();
  const cleanSummary = summary.replace(/\s+/g, ' ').trim();
  if (!cleanSummary) return cleanHeadline;
  const separator = lang === 'hi' ? '। ' : '. ';
  const endsWithPunct = /[.!?।]$/.test(cleanHeadline);
  return endsWithPunct ? `${cleanHeadline} ${cleanSummary}` : `${cleanHeadline}${separator}${cleanSummary}`;
}

export async function synthesizeStoryAudio(input: {
  cacheKey: string;
  headline: string;
  summary: string;
  lang: Language;
}): Promise<string | null> {
  const cached = audioCache.get(input.cacheKey);
  if (cached) return cached;

  const existing = inFlightTts.get(input.cacheKey);
  if (existing) return existing;

  const task = (async () => {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      console.warn('[tts] GEMINI_API_KEY is not configured.');
      return null;
    }

    const script = buildSpokenScript(input.headline, input.summary, input.lang).slice(0, 900);
    if (!script) return null;

    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: script,
            annotations: [
              {
                type: 'speech_metadata',
                style:
                  input.lang === 'hi'
                    ? 'Clear, calm, natural Hindi news anchor'
                    : 'Clear, calm, professional news anchor',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: input.lang === 'hi' ? 'hi-IN' : 'en-US',
              voice: 'Kore',
            },
          ],
        },
        store: false,
      });

      const base64Data = interaction.output_audio?.data;
      if (!base64Data) {
        console.warn('[tts] Empty audio response returned.');
        return null;
      }

      cacheAudio(input.cacheKey, base64Data);
      return base64Data;
    } catch (error) {
      console.warn('[tts] Synthesis failed:', error instanceof Error ? error.message : String(error));
      return null;
    }
  })().finally(() => {
    inFlightTts.delete(input.cacheKey);
  });

  inFlightTts.set(input.cacheKey, task);
  return task;
}
