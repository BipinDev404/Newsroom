import { XMLParser } from 'fast-xml-parser';
import type { Category } from '../src/types.ts';

export interface FeedSource {
  name: string;
  url: string;
  categoryHint: Category;
  type: 'rss' | 'atom' | 'google' | 'youtube' | 'rdf';
}

export interface RawFeedItem {
  id: string;
  title: string;
  description: string;
  source: string;
  url: string;
  publishedAt: string;
  publishedMs: number;
  categoryHint: Category;
  imageUrl?: string;
}

const MAX_ITEMS_PER_FEED = 20;
const FEED_TIMEOUT_MS = 7000;
const FETCH_CONCURRENCY = 12;

export const FEED_SOURCES: FeedSource[] = [
  // World (8)
  { name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', categoryHint: 'World', type: 'rss' },
  { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', categoryHint: 'World', type: 'rss' },
  { name: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml', categoryHint: 'World', type: 'rss' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/world/rss', categoryHint: 'World', type: 'rss' },
  { name: 'Deutsche Welle', url: 'https://rss.dw.com/rdf/rss-en-world', categoryHint: 'World', type: 'rdf' },
  { name: 'Google News', url: 'https://news.google.com/rss/search?q=geopolitics&hl=en-IN&gl=IN&ceid=IN:en', categoryHint: 'World', type: 'google' },
  { name: 'BBC News (YouTube)', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC16niRr50-MSBwiO3YDb3RA', categoryHint: 'World', type: 'youtube' },
  { name: 'Al Jazeera (YouTube)', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCNye-wNBqNL5ZzHSJj3l8Bg', categoryHint: 'World', type: 'youtube' },

  // India (7)
  { name: 'BBC News India', url: 'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml', categoryHint: 'India', type: 'rss' },
  { name: 'The Hindu', url: 'https://www.thehindu.com/news/national/feeder/default.rss', categoryHint: 'India', type: 'rss' },
  { name: 'Times of India', url: 'https://timesofindia.indiatimes.com/rssfeedstopstories.cms', categoryHint: 'India', type: 'rss' },
  { name: 'NDTV', url: 'https://feeds.feedburner.com/ndtvnews-india-news', categoryHint: 'India', type: 'rss' },
  { name: 'Indian Express', url: 'https://indianexpress.com/section/india/feed/', categoryHint: 'India', type: 'rss' },
  { name: 'Hindustan Times', url: 'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml', categoryHint: 'India', type: 'rss' },
  { name: 'Google News', url: 'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en', categoryHint: 'India', type: 'google' },

  // Tech (8)
  { name: 'TechCrunch', url: 'https://techcrunch.com/feed/', categoryHint: 'Tech', type: 'rss' },
  { name: 'The Verge', url: 'https://www.theverge.com/rss/index.xml', categoryHint: 'Tech', type: 'atom' },
  { name: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index', categoryHint: 'Tech', type: 'rss' },
  { name: 'Wired', url: 'https://www.wired.com/feed/rss', categoryHint: 'Tech', type: 'rss' },
  { name: 'Hacker News', url: 'https://hnrss.org/frontpage', categoryHint: 'Tech', type: 'rss' },
  { name: 'Google News', url: 'https://news.google.com/rss/search?q=technology&hl=en-IN&gl=IN&ceid=IN:en', categoryHint: 'Tech', type: 'google' },
  { name: 'TechCrunch (YouTube)', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCCjyq_K1Xwfg8Lndy7lKMpA', categoryHint: 'Tech', type: 'youtube' },
  { name: 'The Verge (YouTube)', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCddiUEpeqJcYeBxX1IVBKvQ', categoryHint: 'Tech', type: 'youtube' },

  // Business (6)
  { name: 'BBC Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml', categoryHint: 'Business', type: 'rss' },
  { name: 'Economic Times', url: 'https://economictimes.indiatimes.com/rssfeedstopstories.cms', categoryHint: 'Business', type: 'rss' },
  { name: 'CNBC', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', categoryHint: 'Business', type: 'rss' },
  { name: 'Mint', url: 'https://www.livemint.com/rss/news', categoryHint: 'Business', type: 'rss' },
  { name: 'The Guardian Business', url: 'https://www.theguardian.com/uk/business/rss', categoryHint: 'Business', type: 'rss' },
  { name: 'Google News', url: 'https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx6TVdZU0FtVnVHZ0pKVGlnQVAB?hl=en-IN&gl=IN&ceid=IN:en', categoryHint: 'Business', type: 'google' },

  // Science (5)
  { name: 'BBC Science', url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml', categoryHint: 'Science', type: 'rss' },
  { name: 'NASA', url: 'https://www.nasa.gov/rss/dyn/breaking_news.rss', categoryHint: 'Science', type: 'rss' },
  { name: 'ScienceDaily', url: 'https://www.sciencedaily.com/rss/all.xml', categoryHint: 'Science', type: 'rss' },
  { name: 'Phys.org', url: 'https://phys.org/rss-feed/', categoryHint: 'Science', type: 'rss' },
  { name: 'The Guardian Science', url: 'https://www.theguardian.com/science/rss', categoryHint: 'Science', type: 'rss' },

  // Sports (5)
  { name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/rss.xml', categoryHint: 'Sports', type: 'rss' },
  { name: 'ESPN', url: 'https://www.espn.com/espn/rss/news', categoryHint: 'Sports', type: 'rss' },
  { name: 'The Guardian Sport', url: 'https://www.theguardian.com/uk/sport/rss', categoryHint: 'Sports', type: 'rss' },
  { name: 'Times of India Sports', url: 'https://timesofindia.indiatimes.com/rssfeeds/4719148.cms', categoryHint: 'Sports', type: 'rss' },
  { name: 'NDTV Sports', url: 'https://feeds.feedburner.com/ndtvsports-latest', categoryHint: 'Sports', type: 'rss' },

  // Entertainment (5)
  { name: 'BBC Entertainment', url: 'https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml', categoryHint: 'Entertainment', type: 'rss' },
  { name: 'Variety', url: 'https://variety.com/feed/', categoryHint: 'Entertainment', type: 'rss' },
  { name: 'Hollywood Reporter', url: 'https://www.hollywoodreporter.com/feed/', categoryHint: 'Entertainment', type: 'rss' },
  { name: 'The Guardian Culture', url: 'https://www.theguardian.com/uk/culture/rss', categoryHint: 'Entertainment', type: 'rss' },
  { name: 'Times of India Ent.', url: 'https://timesofindia.indiatimes.com/rssfeeds/1081479906.cms', categoryHint: 'Entertainment', type: 'rss' },

  // Health (4)
  { name: 'BBC Health', url: 'https://feeds.bbci.co.uk/news/health/rss.xml', categoryHint: 'Health', type: 'rss' },
  { name: 'NPR Health', url: 'https://feeds.npr.org/1128/rss.xml', categoryHint: 'Health', type: 'rss' },
  { name: 'WHO', url: 'https://www.who.int/rss-feeds/news-english.xml', categoryHint: 'Health', type: 'rss' },
  { name: 'Google News', url: 'https://news.google.com/rss/topics/CAAqIQgKIhtDQkFTRGdvSUwyMHZNR3QwTlRFU0FtVnVLQUFQAQ?hl=en-IN&gl=IN&ceid=IN:en', categoryHint: 'Health', type: 'google' },
];

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '#cdata',
  parseTagValue: false,
  trimValues: true,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function extractText(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('#cdata' in obj) return extractText(obj['#cdata']);
    if ('#text' in obj) return extractText(obj['#text']);
  }
  return '';
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function cleanPlainText(raw: string, maxLen = 500): string {
  if (!raw) return '';
  const withoutTags = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(withoutTags)
    .replace(/\s+/g, ' ')
    .trim();
  if (decoded.length <= maxLen) return decoded;
  return decoded.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
}

export function sanitizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const href = parsed.toString();
    return href.length <= 1000 ? href : null;
  } catch {
    return null;
  }
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.includes('youtube.com')) {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
      const match = parsed.pathname.match(/\/(?:v|embed|shorts)\/([a-zA-Z0-9_-]{11})/);
      if (match?.[1]) return match[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizePublisherImageUrl(raw: string): string | null {
  const trimmed = decodeHtmlEntities(raw).trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;
  const safe = sanitizeHttpUrl(trimmed);
  if (!safe) return null;

  const lower = safe.toLowerCase();

  // Convert legacy YouTube Flash/embed URLs into real JPEG thumbnails.
  if (lower.includes('youtube.com/v/') || lower.includes('youtube.com/embed/')) {
    const ytId = extractYouTubeVideoId(safe);
    return ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : null;
  }

  // Upgrade Phys.org 90px RSS thumbnails to full high-res images.
  if (/^https?:\/\/scx1\.b-cdn\.net\/csz\/news\/tmb\//i.test(safe)) {
    return safe.replace(/^https?:\/\/scx1\.b-cdn\.net\/csz\/news\/tmb\//i, 'https://scx2.b-cdn.net/gfx/news/hires/');
  }

  // Upgrade small BBC 240/320/480 thumbnails to crisp 800px images.
  if (/^https?:\/\/ichef\.bbci\.co\.uk\/(?:ace\/standard|news)\/(?:240|320|400|480)\//i.test(safe)) {
    return safe.replace(/\/(?:240|320|400|480)\//, '/800/');
  }

  if (
    lower.includes('news.google.com') ||
    lower.includes('googleusercontent.com/news') ||
    /(?:^|\/)(?:favicon|sprite|pixel|spacer|1x1|blank|logo-small|badge)\b/i.test(lower) ||
    /\.(?:svg|ico|swf)(?:$|\?)/i.test(lower)
  ) {
    return null;
  }

  return safe;
}

export function sanitizeImageUrl(raw: string): string | null {
  return normalizePublisherImageUrl(raw);
}

function isLikelyImageNode(obj: Record<string, unknown>): boolean {
  const type = String(obj['@_type'] ?? '').toLowerCase();
  const medium = String(obj['@_medium'] ?? '').toLowerCase();
  const url = String(obj['@_url'] ?? obj['@_href'] ?? '').toLowerCase();
  if (
    type.startsWith('video/') ||
    type.startsWith('audio/') ||
    type.includes('shockwave-flash') ||
    type.includes('html') ||
    medium === 'video' ||
    medium === 'audio' ||
    url.includes('youtube.com/v/') ||
    url.includes('youtube.com/embed/')
  ) {
    return false;
  }
  if (type.startsWith('image/') || medium === 'image') {
    return true;
  }
  return /\.(?:jpe?g|png|webp|avif|gif)(?:$|\?)/i.test(url);
}

function isTinyDimension(obj: Record<string, unknown>): boolean {
  const rawUrl = String(obj['@_url'] ?? obj['@_href'] ?? '').toLowerCase();
  // Phys.org provides 90x90 thumbnails that map 1:1 to high-resolution photos on scx2.b-cdn.net.
  if (rawUrl.includes('scx1.b-cdn.net/csz/news/tmb/')) {
    return false;
  }
  const w = Number.parseInt(String(obj['@_width'] ?? ''), 10);
  const h = Number.parseInt(String(obj['@_height'] ?? ''), 10);
  if (Number.isFinite(w) && w > 0 && w < 120) return true;
  if (Number.isFinite(h) && h > 0 && h < 80) return true;
  return false;
}

function pickBestMediaUrl(node: unknown): string | null {
  const entries = asArray(node);
  let bestUrl: string | null = null;
  let bestWidth = -1;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (isTinyDimension(obj)) continue;
    const rawUrl = String(obj['@_url'] ?? obj['@_href'] ?? '');
    if (!rawUrl) continue;
    if (!isLikelyImageNode(obj)) continue;
    const valid = sanitizeImageUrl(rawUrl);
    if (!valid) continue;
    const width = Number.parseInt(String(obj['@_width'] ?? '0'), 10) || 0;
    if (width > bestWidth) {
      bestWidth = width;
      bestUrl = valid;
    }
  }
  return bestUrl;
}

function extractImageFromHtml(rawHtml: string): string | null {
  if (!rawHtml) return null;
  const imgTags = rawHtml.match(/<img\b[^>]*>/gi) ?? [];
  for (const tag of imgTags) {
    const widthMatch = tag.match(/\bwidth=["']?(\d+)/i);
    const heightMatch = tag.match(/\bheight=["']?(\d+)/i);
    if (widthMatch && Number.parseInt(widthMatch[1], 10) < 120) continue;
    if (heightMatch && Number.parseInt(heightMatch[1], 10) < 80) continue;
    const srcMatch =
      tag.match(/\bsrc=["']([^"']+)["']/i) ??
      tag.match(/\bdata-src=["']([^"']+)["']/i);
    if (!srcMatch?.[1]) continue;
    const valid = sanitizeImageUrl(srcMatch[1]);
    if (valid) return valid;
  }
  return null;
}

function extractItemImageUrl(
  item: Record<string, unknown>,
  rawHtmlFallback: string,
  itemUrl?: string,
): string | undefined {
  const mediaGroup = item['media:group'] as Record<string, unknown> | undefined;
  if (mediaGroup && typeof mediaGroup === 'object') {
    // Prefer media:thumbnail first in media:group (YouTube puts Flash video in media:content).
    const fromGroupThumb = pickBestMediaUrl(mediaGroup['media:thumbnail']);
    if (fromGroupThumb) return fromGroupThumb;
    const fromGroupContent = pickBestMediaUrl(mediaGroup['media:content']);
    if (fromGroupContent) return fromGroupContent;
  }

  const fromContent = pickBestMediaUrl(item['media:content']);
  if (fromContent) return fromContent;

  const fromThumb = pickBestMediaUrl(item['media:thumbnail']);
  if (fromThumb) return fromThumb;

  const fromEnclosure = pickBestMediaUrl(item.enclosure);
  if (fromEnclosure) return fromEnclosure;

  const atomLinks = asArray(item.link);
  for (const link of atomLinks) {
    if (link && typeof link === 'object') {
      const obj = link as Record<string, unknown>;
      const type = String(obj['@_type'] ?? '').toLowerCase();
      const rel = String(obj['@_rel'] ?? '').toLowerCase();
      if (type.startsWith('image/') || (rel === 'enclosure' && isLikelyImageNode(obj))) {
        const valid = sanitizeImageUrl(String(obj['@_href'] ?? ''));
        if (valid) return valid;
      }
    }
  }

  const fromImage = item.image;
  if (typeof fromImage === 'string') {
    const valid = sanitizeImageUrl(fromImage);
    if (valid) return valid;
  } else if (fromImage && typeof fromImage === 'object') {
    const obj = fromImage as Record<string, unknown>;
    const valid = sanitizeImageUrl(extractText(obj.url) || String(obj['@_href'] ?? ''));
    if (valid) return valid;
  }

  const fromHtml = extractImageFromHtml(rawHtmlFallback);
  if (fromHtml) return fromHtml;

  // Guaranteed YouTube thumbnail fallback from videoId or watch/shorts URL.
  const ytVideoId = extractText(item['yt:videoId']) || (itemUrl ? extractYouTubeVideoId(itemUrl) ?? '' : '');
  if (ytVideoId && /^[a-zA-Z0-9_-]{11}$/.test(ytVideoId)) {
    return `https://i.ytimg.com/vi/${ytVideoId}/hqdefault.jpg`;
  }

  return undefined;
}

function parseTimestamp(raw: string): { iso: string; ms: number } {
  if (!raw) return { iso: new Date().toISOString(), ms: Date.now() };
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return { iso: new Date().toISOString(), ms: Date.now() };
  return { iso: new Date(parsed).toISOString(), ms: parsed };
}

function extractAtomLink(linkNode: unknown): string {
  const links = asArray(linkNode);
  for (const link of links) {
    if (typeof link === 'string') {
      const valid = sanitizeHttpUrl(link);
      if (valid) return valid;
    } else if (link && typeof link === 'object') {
      const obj = link as Record<string, unknown>;
      const rel = String(obj['@_rel'] ?? 'alternate');
      const href = String(obj['@_href'] ?? '');
      if (rel === 'alternate' || !obj['@_rel']) {
        const valid = sanitizeHttpUrl(href);
        if (valid) return valid;
      }
    }
  }
  for (const link of links) {
    if (link && typeof link === 'object') {
      const href = String((link as Record<string, unknown>)['@_href'] ?? '');
      const valid = sanitizeHttpUrl(href);
      if (valid) return valid;
    }
  }
  return '';
}

function stripTrailingSource(title: string, sourceName: string): string {
  if (!sourceName) return title;
  const suffix = ` - ${sourceName}`;
  if (title.endsWith(suffix) && title.length > suffix.length + 10) {
    return title.slice(0, -suffix.length).trim();
  }
  return title;
}

function parseRssItems(
  items: Record<string, unknown>[],
  feed: FeedSource,
): Omit<RawFeedItem, 'id'>[] {
  const results: Omit<RawFeedItem, 'id'>[] = [];
  for (const item of items) {
    const rawTitle = cleanPlainText(extractText(item.title), 380);
    const rawLink = extractText(item.link) || String(item['@_rdf:about'] ?? '');
    const url = sanitizeHttpUrl(rawLink);
    if (!rawTitle || !url) continue;

    let sourceName = feed.name;
    if (feed.type === 'google') {
      const itemSource = cleanPlainText(extractText(item.source), 100);
      if (itemSource) sourceName = itemSource;
    }

    const title = feed.type === 'google' ? stripTrailingSource(rawTitle, sourceName) : rawTitle;
    const rawDesc = extractText(item.description) || extractText(item['content:encoded']) || '';
    let description = cleanPlainText(rawDesc, 450);

    if (feed.type === 'google' && description.toLowerCase().includes(title.toLowerCase().slice(0, 30))) {
      description = '';
    }
    if (feed.name === 'Hacker News' && description.startsWith('Article URL:')) {
      description = '';
    }

    const pubRaw =
      extractText(item.pubDate) ||
      extractText(item['dc:date']) ||
      extractText(item.published) ||
      extractText(item.updated);
    const { iso, ms } = parseTimestamp(pubRaw);
    const imageUrl = extractItemImageUrl(
      item,
      `${extractText(item['content:encoded'])}\n${extractText(item.description)}`,
      url,
    );

    results.push({
      title,
      description,
      source: sourceName.slice(0, 120),
      url,
      publishedAt: iso,
      publishedMs: ms,
      categoryHint: feed.categoryHint,
      ...(imageUrl ? { imageUrl } : {}),
    });
  }
  return results;
}

function parseFeedXml(xml: string, feed: FeedSource): Omit<RawFeedItem, 'id'>[] {
  const parsed = xmlParser.parse(xml) as Record<string, unknown>;
  let results: Omit<RawFeedItem, 'id'>[] = [];

  if (parsed.rss && typeof parsed.rss === 'object') {
    const channel = (parsed.rss as Record<string, unknown>).channel as Record<string, unknown> | undefined;
    const items = asArray(channel?.item as Record<string, unknown> | Record<string, unknown>[]);
    results = parseRssItems(items, feed);
  } else if (parsed['rdf:RDF'] && typeof parsed['rdf:RDF'] === 'object') {
    const rdf = parsed['rdf:RDF'] as Record<string, unknown>;
    const items = asArray(rdf.item as Record<string, unknown> | Record<string, unknown>[]);
    results = parseRssItems(items, feed);
  } else if (parsed.feed && typeof parsed.feed === 'object') {
    const entries = asArray(
      (parsed.feed as Record<string, unknown>).entry as Record<string, unknown> | Record<string, unknown>[],
    );
    for (const entry of entries) {
      const title = cleanPlainText(extractText(entry.title), 380);
      const url = extractAtomLink(entry.link);
      if (!title || !url) continue;

      let rawDesc = '';
      if (feed.type === 'youtube') {
        const mediaGroup = entry['media:group'] as Record<string, unknown> | undefined;
        rawDesc = extractText(mediaGroup?.['media:description']);
      } else {
        rawDesc = extractText(entry.summary) || extractText(entry.content);
      }
      const description = cleanPlainText(rawDesc, 450);

      const pubRaw = extractText(entry.published) || extractText(entry.updated);
      const { iso, ms } = parseTimestamp(pubRaw);
      const imageUrl = extractItemImageUrl(entry, rawDesc, url);

      results.push({
        title,
        description,
        source: feed.name.slice(0, 120),
        url,
        publishedAt: iso,
        publishedMs: ms,
        categoryHint: feed.categoryHint,
        ...(imageUrl ? { imageUrl } : {}),
      });
    }
  }

  return results
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .slice(0, MAX_ITEMS_PER_FEED);
}

interface FeedHealth {
  consecutiveFailures: number;
  cooldownUntilMs: number;
  lastLatencyMs: number;
  lastSuccessMs: number;
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30 * 60 * 1000;
const feedHealthMap = new Map<string, FeedHealth>();

async function fetchSingleFeed(feed: FeedSource): Promise<Omit<RawFeedItem, 'id'>[]> {
  const response = await fetch(feed.url, {
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    headers: {
      'User-Agent': 'NewsroomRSS/1.0 (+https://newsroom.local)',
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const xml = await response.text();
  if (!xml.trim()) {
    throw new Error('Empty response');
  }
  return parseFeedXml(xml, feed);
}

export async function fetchAllFeeds(): Promise<{
  items: RawFeedItem[];
  succeededFeeds: number;
}> {
  const items: RawFeedItem[] = [];
  let succeededFeeds = 0;
  const now = Date.now();

  // Filter out feeds currently in circuit-breaker cooldown; always try again once cooldown expires.
  const activeFeeds = FEED_SOURCES.filter((feed) => {
    const health = feedHealthMap.get(feed.url);
    return !health || now >= health.cooldownUntilMs;
  });

  // Safety net: if somehow every feed is cooling down, probe all feeds anyway.
  const targetFeeds = activeFeeds.length > 0 ? activeFeeds : FEED_SOURCES;

  for (let start = 0; start < targetFeeds.length; start += FETCH_CONCURRENCY) {
    const batch = targetFeeds.slice(start, start + FETCH_CONCURRENCY);
    const batchStartedAt = Date.now();
    const settled = await Promise.allSettled(batch.map((feed) => fetchSingleFeed(feed)));
    const elapsedMs = Date.now() - batchStartedAt;

    settled.forEach((result, offset) => {
      const feed = batch[offset];
      const prev = feedHealthMap.get(feed.url) ?? {
        consecutiveFailures: 0,
        cooldownUntilMs: 0,
        lastLatencyMs: 0,
        lastSuccessMs: 0,
      };

      if (result.status === 'fulfilled' && result.value.length > 0) {
        succeededFeeds += 1;
        feedHealthMap.set(feed.url, {
          consecutiveFailures: 0,
          cooldownUntilMs: 0,
          lastLatencyMs: elapsedMs,
          lastSuccessMs: Date.now(),
        });
        for (const item of result.value) {
          items.push({
            ...item,
            id: `raw-${items.length}`,
          });
        }
      } else {
        const failures = prev.consecutiveFailures + 1;
        const openedCircuit = failures >= CIRCUIT_FAILURE_THRESHOLD;
        feedHealthMap.set(feed.url, {
          ...prev,
          consecutiveFailures: failures,
          cooldownUntilMs: openedCircuit ? Date.now() + CIRCUIT_COOLDOWN_MS : 0,
          lastLatencyMs: elapsedMs,
        });
        if (result.status === 'rejected') {
          console.warn(
            `[feeds] Skipped ${feed.name} (${feed.categoryHint})${openedCircuit ? ' [paused 30m]' : ''}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
          );
        }
      }
    });
  }

  return { items, succeededFeeds };
}
