import { XMLParser } from 'fast-xml-parser';
import type { Category } from '../src/types.ts';

export interface FeedSource {
  name: string;
  url: string;
  categoryHint: Category;
  type: 'rss' | 'atom' | 'google' | 'youtube';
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
}

const MAX_ITEMS_PER_FEED = 6;
const FEED_TIMEOUT_MS = 8000;

export const FEED_SOURCES: FeedSource[] = [
  {
    name: 'BBC News',
    url: 'https://feeds.bbci.co.uk/news/world/rss.xml',
    categoryHint: 'World',
    type: 'rss',
  },
  {
    name: 'BBC News India',
    url: 'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml',
    categoryHint: 'India',
    type: 'rss',
  },
  {
    name: 'Al Jazeera',
    url: 'https://www.aljazeera.com/xml/rss/all.xml',
    categoryHint: 'World',
    type: 'rss',
  },
  {
    name: 'TechCrunch',
    url: 'https://techcrunch.com/feed/',
    categoryHint: 'Tech',
    type: 'rss',
  },
  {
    name: 'The Verge',
    url: 'https://www.theverge.com/rss/index.xml',
    categoryHint: 'Tech',
    type: 'atom',
  },
  {
    name: 'Ars Technica',
    url: 'https://feeds.arstechnica.com/arstechnica/index',
    categoryHint: 'Tech',
    type: 'rss',
  },
  {
    name: 'Hacker News',
    url: 'https://hnrss.org/frontpage',
    categoryHint: 'Tech',
    type: 'rss',
  },
  {
    name: 'Google News',
    url: 'https://news.google.com/rss/search?q=geopolitics&hl=en-IN&gl=IN&ceid=IN:en',
    categoryHint: 'World',
    type: 'google',
  },
  {
    name: 'Google News',
    url: 'https://news.google.com/rss/search?q=technology&hl=en-IN&gl=IN&ceid=IN:en',
    categoryHint: 'Tech',
    type: 'google',
  },
  {
    name: 'BBC News (YouTube)',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC16niRr50-MSBwiO3YDb3RA',
    categoryHint: 'World',
    type: 'youtube',
  },
  {
    name: 'Al Jazeera (YouTube)',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCNye-wNBqNL5ZzHSJj3l8Bg',
    categoryHint: 'World',
    type: 'youtube',
  },
  {
    name: 'TechCrunch (YouTube)',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCCjyq_K1Xwfg8Lndy7lKMpA',
    categoryHint: 'Tech',
    type: 'youtube',
  },
  {
    name: 'The Verge (YouTube)',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCddiUEpeqJcYeBxX1IVBKvQ',
    categoryHint: 'Tech',
    type: 'youtube',
  },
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

export function cleanPlainText(raw: string, maxLen = 600): string {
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

function parseFeedXml(xml: string, feed: FeedSource): Omit<RawFeedItem, 'id'>[] {
  const parsed = xmlParser.parse(xml) as Record<string, unknown>;
  const results: Omit<RawFeedItem, 'id'>[] = [];

  if (parsed.rss && typeof parsed.rss === 'object') {
    const channel = (parsed.rss as Record<string, unknown>).channel as Record<string, unknown> | undefined;
    const items = asArray(channel?.item as Record<string, unknown> | Record<string, unknown>[]);
    for (const item of items) {
      const rawTitle = cleanPlainText(extractText(item.title), 380);
      const rawLink = extractText(item.link);
      const url = sanitizeHttpUrl(rawLink);
      if (!rawTitle || !url) continue;

      let sourceName = feed.name;
      if (feed.type === 'google') {
        const itemSource = cleanPlainText(extractText(item.source), 100);
        if (itemSource) sourceName = itemSource;
      }

      const title = feed.type === 'google' ? stripTrailingSource(rawTitle, sourceName) : rawTitle;
      const rawDesc =
        extractText(item.description) ||
        extractText(item['content:encoded']) ||
        '';
      let description = cleanPlainText(rawDesc, 500);
      // Avoid noisy Google News descriptions that simply repeat the headline and source.
      if (feed.type === 'google' && description.toLowerCase().includes(title.toLowerCase().slice(0, 30))) {
        description = '';
      }
      // Avoid Hacker News boilerplate "Article URL: ... Comments URL: ..."
      if (feed.name === 'Hacker News' && description.startsWith('Article URL:')) {
        description = '';
      }

      const pubRaw = extractText(item.pubDate) || extractText(item['dc:date']);
      const { iso, ms } = parseTimestamp(pubRaw);

      results.push({
        title,
        description,
        source: sourceName.slice(0, 120),
        url,
        publishedAt: iso,
        publishedMs: ms,
        categoryHint: feed.categoryHint,
      });
    }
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
      const description = cleanPlainText(rawDesc, 500);

      const pubRaw = extractText(entry.published) || extractText(entry.updated);
      const { iso, ms } = parseTimestamp(pubRaw);

      results.push({
        title,
        description,
        source: feed.name.slice(0, 120),
        url,
        publishedAt: iso,
        publishedMs: ms,
        categoryHint: feed.categoryHint,
      });
    }
  }

  return results
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .slice(0, MAX_ITEMS_PER_FEED);
}

async function fetchSingleFeed(feed: FeedSource): Promise<Omit<RawFeedItem, 'id'>[]> {
  const response = await fetch(feed.url, {
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    headers: {
      'User-Agent': 'NewsroomRSS/1.0 (+https://newsroom.local)',
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${feed.name}`);
  }
  const xml = await response.text();
  if (!xml.trim()) {
    throw new Error(`Empty response from ${feed.name}`);
  }
  return parseFeedXml(xml, feed);
}

export async function fetchAllFeeds(): Promise<{
  items: RawFeedItem[];
  succeededFeeds: number;
}> {
  const settled = await Promise.allSettled(FEED_SOURCES.map((feed) => fetchSingleFeed(feed)));
  const items: RawFeedItem[] = [];
  let succeededFeeds = 0;

  settled.forEach((result, index) => {
    const feed = FEED_SOURCES[index];
    if (result.status === 'fulfilled') {
      if (result.value.length > 0) {
        succeededFeeds += 1;
        for (const item of result.value) {
          items.push({
            ...item,
            id: `item-${items.length}`,
          });
        }
      }
    } else {
      console.warn(`[feeds] Skipped ${feed.name}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    }
  });

  return { items, succeededFeeds };
}
