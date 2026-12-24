import dns from 'node:dns/promises';
import net from 'node:net';
import { normalizePublisherImageUrl } from './feeds.ts';

export interface ArticleDetails {
  paragraphs: string[];
  readTimeMinutes: number;
  extracted: boolean;
  imageUrl?: string;
}

interface CacheEntry {
  data: ArticleDetails;
  expiresAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;
const MAX_RESPONSE_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 7500;
const MAX_REDIRECTS = 4;
const MAX_PARAGRAPHS = 30;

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

export async function assertSafePublicUrl(rawUrl: string): Promise<URL | null> {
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

function splitIntoParagraphs(rawText: string): string[] {
  const normalized = decodeHtmlEntities(rawText)
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, '\n\n')
    .trim();
  if (!normalized) return [];

  let chunks = normalized
    .split(/\n{2,}|\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => !isBoilerplateParagraph(line));

  // If the publisher packed the whole article into one huge string, chunk cleanly on sentence boundaries.
  if (chunks.length === 1 && chunks[0].length > 520) {
    const sentences = chunks[0].match(/[^.!?।]+[.!?।]+/g) ?? [chunks[0]];
    const grouped: string[] = [];
    let current = '';
    for (const s of sentences) {
      const next = current ? `${current} ${s.trim()}` : s.trim();
      if (next.length > 420 && current) {
        grouped.push(current);
        current = s.trim();
      } else {
        current = next;
      }
    }
    if (current) grouped.push(current);
    chunks = grouped;
  }

  return chunks.slice(0, MAX_PARAGRAPHS).map((p) => p.slice(0, 1000));
}

function findArticleBodyInJsonLd(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findArticleBodyInJsonLd(item);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.articleBody === 'string' && obj.articleBody.trim().length > 180) {
    return obj.articleBody.trim();
  }
  if (Array.isArray(obj['@graph'])) {
    const found = findArticleBodyInJsonLd(obj['@graph']);
    if (found) return found;
  }
  if (obj.mainEntity && typeof obj.mainEntity === 'object') {
    const found = findArticleBodyInJsonLd(obj.mainEntity);
    if (found) return found;
  }
  return null;
}

function extractJsonLdArticleParagraphs(html: string): string[] {
  const scripts = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const tag of scripts) {
    const innerMatch = tag.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
    if (!innerMatch?.[1]) continue;
    try {
      const parsed = JSON.parse(innerMatch[1].trim()) as unknown;
      const body = findArticleBodyInJsonLd(parsed);
      if (body) {
        const paras = splitIntoParagraphs(body);
        if (paras.length >= 2) return paras;
      }
    } catch {
      // Ignore malformed JSON-LD blocks on publisher pages.
    }
  }
  return [];
}

function extractMetaDescription(html: string): string {
  const patterns = [
    /<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:description["'][^>]*>/i,
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i,
  ];
  for (const pat of patterns) {
    const match = html.match(pat);
    if (match?.[1]) {
      const decoded = decodeHtmlEntities(match[1]).replace(/\s+/g, ' ').trim();
      if (decoded.length >= 60) return decoded.slice(0, 600);
    }
  }
  return '';
}

function sanitizeResolvedImageUrl(raw: string, baseUrl: URL): string | undefined {
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded || decoded.startsWith('data:')) return undefined;
  try {
    const resolved = new URL(decoded, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    const normalized = normalizePublisherImageUrl(resolved.toString());
    return normalized ?? undefined;
  } catch {
    return undefined;
  }
}

function findImageInJsonLd(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findImageInJsonLd(item);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const img = obj.image;
  if (typeof img === 'string' && img.trim()) return img.trim();
  if (Array.isArray(img)) {
    for (const entry of img) {
      if (typeof entry === 'string' && entry.trim()) return entry.trim();
      if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).url === 'string') {
        return String((entry as Record<string, unknown>).url).trim();
      }
    }
  } else if (img && typeof img === 'object' && typeof (img as Record<string, unknown>).url === 'string') {
    return String((img as Record<string, unknown>).url).trim();
  }
  if (Array.isArray(obj['@graph'])) {
    return findImageInJsonLd(obj['@graph']);
  }
  return null;
}

function extractLeadImage(html: string, baseUrl: URL): string | undefined {
  const metaPatterns = [
    /<meta\b[^>]*property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["'][^>]*>/i,
    /<meta\b[^>]*name=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']twitter:image(?::src)?["'][^>]*>/i,
    /<link\b[^>]*rel=["']image_src["'][^>]*href=["']([^"']+)["'][^>]*>/i,
    /<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']image_src["'][^>]*>/i,
  ];
  for (const pat of metaPatterns) {
    const match = html.match(pat);
    if (match?.[1]) {
      const valid = sanitizeResolvedImageUrl(match[1], baseUrl);
      if (valid) return valid;
    }
  }

  const scripts = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const tag of scripts) {
    const innerMatch = tag.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
    if (!innerMatch?.[1]) continue;
    try {
      const parsed = JSON.parse(innerMatch[1].trim()) as unknown;
      const found = findImageInJsonLd(parsed);
      if (found) {
        const valid = sanitizeResolvedImageUrl(found, baseUrl);
        if (valid) return valid;
      }
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  return undefined;
}

function extractReadableParagraphs(html: string): string[] {
  const ldParagraphs = extractJsonLdArticleParagraphs(html);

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
  const htmlParagraphs: string[] = [];

  for (const raw of rawParagraphs) {
    const textOnly = decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (isBoilerplateParagraph(textOnly)) continue;
    const dedupeKey = textOnly.slice(0, 80).toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    htmlParagraphs.push(textOnly.slice(0, 1000));
    if (htmlParagraphs.length >= MAX_PARAGRAPHS) break;
  }

  const ldChars = ldParagraphs.join(' ').length;
  const htmlChars = htmlParagraphs.join(' ').length;
  if (ldParagraphs.length >= 2 && ldChars >= htmlChars * 0.85) {
    return ldParagraphs;
  }
  if (htmlParagraphs.length >= 2) {
    return htmlParagraphs;
  }
  if (ldParagraphs.length > 0) {
    return ldParagraphs;
  }
  const metaDesc = extractMetaDescription(html);
  return metaDesc ? [metaDesc] : [];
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
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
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
    const imageUrl = extractLeadImage(html, currentUrl);
    if (paragraphs.length === 0) {
      return { ...fallback, ...(imageUrl ? { imageUrl } : {}) };
    }

    const extracted = paragraphs.length >= 2 || paragraphs[0].length >= 160;
    const data: ArticleDetails = {
      paragraphs,
      readTimeMinutes: estimateReadMinutes(paragraphs),
      extracted,
      ...(imageUrl ? { imageUrl } : {}),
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

const LEAD_IMAGE_MAX_BYTES = 750_000;
const LEAD_IMAGE_TIMEOUT_MS = 4500;

export async function fetchArticleLeadImage(storyId: string, url: string): Promise<string | undefined> {
  const cached = articleCache.get(storyId);
  if (cached && Date.now() < cached.expiresAt && cached.data.imageUrl) {
    return cached.data.imageUrl;
  }

  let currentUrl = await assertSafePublicUrl(url);
  if (!currentUrl) return undefined;

  // Skip Google News opaque redirect URLs that don't expose publisher og:image directly.
  if (currentUrl.hostname.toLowerCase() === 'news.google.com') {
    return undefined;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LEAD_IMAGE_TIMEOUT_MS);

  try {
    let response: Response | null = null;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
      const res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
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

    if (!response || !response.ok) return undefined;
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return undefined;
    }

    const reader = response.body?.getReader();
    if (!reader) return undefined;

    const decoder = new TextDecoder('utf-8', { fatal: false });
    let htmlSoFar = '';
    let totalBytes = 0;
    try {
      while (totalBytes < LEAD_IMAGE_MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        htmlSoFar += decoder.decode(value, { stream: true });
        if (totalBytes >= 8_192) {
          const found = extractLeadImage(htmlSoFar, currentUrl);
          if (found) return found;
        }
        if (/<\/head>/i.test(htmlSoFar) && totalBytes >= 32_768) {
          const found = extractLeadImage(htmlSoFar, currentUrl);
          if (found) return found;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }

    return extractLeadImage(htmlSoFar, currentUrl);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}
