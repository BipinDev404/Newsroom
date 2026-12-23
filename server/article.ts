import dns from 'node:dns/promises';
import net from 'node:net';

export interface ArticleDetails {
  paragraphs: string[];
  readTimeMinutes: number;
  extracted: boolean;
}

interface CacheEntry {
  data: ArticleDetails;
  expiresAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;
const MAX_RESPONSE_BYTES = 1_500_000;
const FETCH_TIMEOUT_MS = 6500;
const MAX_REDIRECTS = 3;
const MAX_PARAGRAPHS = 28;

const articleCache = new Map<string, CacheEntry>();

function isPrivateOrBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd')) return true;
    if (norm.startsWith('fe8') || norm.startsWith('fe9') || norm.startsWith('fea') || norm.startsWith('feb')) return true;
    if (norm.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(norm.slice(7));
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return null;
  }
  if (net.isIP(hostname)) {
    return isPrivateOrBlockedIp(hostname) ? null : parsed;
  }
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0) return null;
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) return null;
    }
  } catch {
    return null;
  }
  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;/gi, '\u2019')
    .replace(/&lsquo;/gi, '\u2018')
    .replace(/&rdquo;/gi, '\u201D')
    .replace(/&ldquo;/gi, '\u201C')
    .replace(/&ndash;/gi, '\u2013')
    .replace(/&mdash;/gi, '\u2014')
    .replace(/&hellip;/gi, '\u2026');
}

function isBoilerplateParagraph(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.length < 45) return true;
  if (/^(subscribe|sign up|follow us|share this|read more|advertisement|cookie|copyright|all rights reserved|terms of|privacy policy)/i.test(lower)) {
    return true;
  }
  if (/(accept all cookies|manage preferences|sign in to continue|already a subscriber|newsletter|terms and conditions)/i.test(lower)) {
    return true;
  }
  return false;
}

function extractReadableParagraphs(html: string): string[] {
  // Strip non-content sections before extracting paragraph tags.
  let cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // Prefer <article> or <main> container when substantial.
  const articleMatch = cleaned.match(/<article\b[\s\S]*?<\/article>/i);
  const mainMatch = cleaned.match(/<main\b[\s\S]*?<\/main>/i);
  const preferred = articleMatch?.[0] ?? mainMatch?.[0];
  if (preferred && preferred.length > 600) {
    cleaned = preferred;
  }

  const rawParagraphs = cleaned.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) ?? [];
  const seen = new Set<string>();
  const paragraphs: string[] = [];

  for (const raw of rawParagraphs) {
    const textOnly = decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (isBoilerplateParagraph(textOnly)) continue;
    const dedupeKey = textOnly.slice(0, 80).toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    paragraphs.push(textOnly.slice(0, 1000));
    if (paragraphs.length >= MAX_PARAGRAPHS) break;
  }

  return paragraphs;
}

function estimateReadMinutes(paragraphs: string[]): number {
  const words = paragraphs.join(' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 210));
}

async function readBoundedText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) break;
        chunks.push(value);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const combined = new Uint8Array(total > MAX_RESPONSE_BYTES ? MAX_RESPONSE_BYTES : total);
  let offset = 0;
  for (const chunk of chunks) {
    const copyLen = Math.min(chunk.byteLength, combined.byteLength - offset);
    if (copyLen <= 0) break;
    combined.set(chunk.subarray(0, copyLen), offset);
    offset += copyLen;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export async function fetchArticleDetails(storyId: string, url: string, fallbackSummary: string): Promise<ArticleDetails> {
  const cached = articleCache.get(storyId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const fallback: ArticleDetails = {
    paragraphs: fallbackSummary.trim() ? [fallbackSummary.trim()] : [],
    readTimeMinutes: 1,
    extracted: false,
  };

  let currentUrl = await assertSafePublicUrl(url);
  if (!currentUrl) return fallback;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    let response: Response | null = null;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
      const res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NewsroomReader/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) break;
        const resolved = new URL(location, currentUrl).toString();
        const safeNext = await assertSafePublicUrl(resolved);
        if (!safeNext) break;
        currentUrl = safeNext;
        continue;
      }

      response = res;
      break;
    }

    if (!response || !response.ok) return fallback;
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return fallback;
    }

    const html = await readBoundedText(response);
    if (!html) return fallback;

    const paragraphs = extractReadableParagraphs(html);
    if (paragraphs.length < 2) {
      return fallback;
    }

    const data: ArticleDetails = {
      paragraphs,
      readTimeMinutes: estimateReadMinutes(paragraphs),
      extracted: true,
    };

    if (articleCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = articleCache.keys().next().value;
      if (oldest) articleCache.delete(oldest);
    }
    articleCache.set(storyId, { data, expiresAt: Date.now() + CACHE_TTL_MS });
    return data;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}
