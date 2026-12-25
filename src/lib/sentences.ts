import type { Language } from '../types.ts';

export const DEVANAGARI_RE = /\p{Script=Devanagari}/u;

export interface SpeechItem {
  id: string;
  text: string;
  lang: Language;
  storyId?: string;
  headline?: string;
}

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'no',
  'rs',
  'fig',
  'gen',
  'col',
  'lt',
  'rep',
  'sen',
  'gov',
  'pres',
  'inc',
  'ltd',
  'co',
  'corp',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);

export function normalizeSpeechText(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function detectSpeechLang(text: string, fallback: Language = 'en'): Language {
  return DEVANAGARI_RE.test(text) ? 'hi' : fallback;
}

/**
 * Splits a block of English or Hindi text into individual readable sentences
 * without altering, translating, or rewriting the words.
 */
export function splitIntoSentences(rawText: string): string[] {
  const text = normalizeSpeechText(rawText);
  if (!text) return [];

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isTerminator = ch === '.' || ch === '!' || ch === '?' || ch === '।' || ch === '॥';
    if (!isTerminator) continue;

    // Handle multi-character terminators like "...", "?!", "॥"
    let end = i;
    while (
      end + 1 < text.length &&
      (text[end + 1] === '.' ||
        text[end + 1] === '!' ||
        text[end + 1] === '?' ||
        text[end + 1] === '।' ||
        text[end + 1] === '॥')
    ) {
      end += 1;
    }

    // Include closing quotes/parentheses right after sentence punctuation.
    while (
      end + 1 < text.length &&
      (text[end + 1] === '"' ||
        text[end + 1] === "'" ||
        text[end + 1] === '”' ||
        text[end + 1] === '’' ||
        text[end + 1] === ')')
    ) {
      end += 1;
    }

    const nextChar = text[end + 1];
    // Wait for whitespace or end of string after punctuation (keeps decimals like 3.5 and URLs intact).
    if (nextChar && !/\s/.test(nextChar)) {
      i = end;
      continue;
    }

    // For ASCII period, avoid splitting on abbreviations or single initials (e.g. "Dr.", "U.S.", "A.").
    if (ch === '.' && end === i) {
      const before = text.slice(start, i);
      const tokenMatch = before.match(/([A-Za-z]+)$/);
      if (tokenMatch) {
        const token = tokenMatch[1];
        const lower = token.toLowerCase();
        // Single capital letter initial (e.g. "A. P. J.") or known abbreviation.
        if (token.length === 1 && token === token.toUpperCase()) {
          continue;
        }
        if (ABBREVIATIONS.has(lower)) {
          continue;
        }
        // Multi-part dotted abbreviation such as "U.S" or "a.m".
        if (/[A-Za-z]\.$/.test(before.slice(0, before.length - token.length))) {
          continue;
        }
      }
    }

    const piece = text.slice(start, end + 1).trim();
    if (piece) {
      sentences.push(piece);
    }
    start = end + 1;
    while (start < text.length && /\s/.test(text[start])) {
      start += 1;
    }
    i = Math.max(i, start - 1);
  }

  const tail = text.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }

  return sentences.length > 0 ? sentences : [text];
}

export function buildStorySpeechItems(
  story: { id: string; headline: string; summary: string },
  fallbackLang: Language,
): SpeechItem[] {
  const items: SpeechItem[] = [];
  const headline = normalizeSpeechText(story.headline);
  const summary = normalizeSpeechText(story.summary);

  if (headline) {
    items.push({
      id: `${story.id}:h`,
      text: headline,
      lang: detectSpeechLang(headline, fallbackLang),
      storyId: story.id,
      headline,
    });
  }

  if (summary && summary.toLowerCase() !== headline.toLowerCase()) {
    const summarySentences = splitIntoSentences(summary);
    summarySentences.forEach((sentence, idx) => {
      items.push({
        id: `${story.id}:s:${idx}`,
        text: sentence,
        lang: detectSpeechLang(sentence, fallbackLang),
        storyId: story.id,
        headline: headline || sentence,
      });
    });
  }

  return items;
}
