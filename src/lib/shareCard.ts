import type { Language } from '../types';

export type ShareCardTheme = 'light' | 'dark';

export interface ShareCardOptions {
  headline: string;
  summary: string;
  categoryLabel: string;
  source: string;
  dateLabel: string;
  readTimeLabel?: string;
  url: string;
  lang: Language;
  theme: ShareCardTheme;
}

const CARD_WIDTH = 1080;
const CARD_HEIGHT = 1350;
const PADDING_X = 84;
const CONTENT_WIDTH = CARD_WIDTH - PADDING_X * 2;
const FONT_STACK =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Devanagari", "Kohinoor Devanagari", Roboto, Helvetica, Arial, sans-serif';

const PALETTES = {
  light: {
    bg: '#ffffff',
    topBar: '#0a0a0a',
    ink: '#0a0a0a',
    body: '#262626',
    muted: '#636363',
    subtle: '#a3a3a3',
    rule: '#e5e5e5',
    strongRule: '#0a0a0a',
    accent: '#1d4ed8',
    footerBg: '#f7f7f7',
  },
  dark: {
    bg: '#0a0a0a',
    topBar: '#60a5fa',
    ink: '#f5f5f5',
    body: '#d4d4d4',
    muted: '#a3a3a3',
    subtle: '#737373',
    rule: '#262626',
    strongRule: '#f5f5f5',
    accent: '#60a5fa',
    footerBg: '#121212',
  },
} as const;

export function getDisplayHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function buildShareFilename(headline: string, id: string): string {
  const slug = headline
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `newsroom-${slug || id.replace(/[^a-z0-9-]/gi, '') || 'story'}.png`;
}

export function buildShareText(params: {
  headline: string;
  summary: string;
  url: string;
  newsroomUrl?: string;
  source: string;
  lang: Language;
}): string {
  const parts: string[] = [];
  parts.push(`Newsroom — ${params.headline.trim()}`);
  const desc = params.summary.trim();
  if (desc) {
    parts.push(desc);
  }
  const openLabel = params.lang === 'hi' ? 'Newsroom पर पढ़ें' : 'Read on Newsroom';
  if (params.newsroomUrl?.trim()) {
    parts.push(`${openLabel}:\n${params.newsroomUrl.trim()}`);
  }
  const readLabel = params.lang === 'hi' ? 'मूल लेख' : 'Original';
  const metaLine = params.source.trim() ? `${readLabel} (${params.source.trim()}):` : `${readLabel}:`;
  if (params.url.trim()) {
    parts.push(`${metaLine}\n${params.url.trim()}`);
  }
  return parts.join('\n\n');
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const tokens = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushEllipsis = (line: string): string => {
    let trimmed = line.replace(/[,.;:!?।]+$/g, '').trim();
    while (trimmed.length > 0 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
      trimmed = trimmed.slice(0, -1).trim();
    }
    return trimmed ? `${trimmed}…` : '…';
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const candidate = current ? `${current} ${token}` : token;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }

    if (current) {
      if (lines.length === maxLines - 1) {
        lines.push(pushEllipsis(current));
        return lines;
      }
      lines.push(current);
      current = '';
    }

    // Handle a single token longer than maxWidth (e.g., long URLs).
    if (ctx.measureText(token).width > maxWidth) {
      let chunk = '';
      for (const ch of Array.from(token)) {
        const next = chunk + ch;
        if (ctx.measureText(next).width > maxWidth && chunk) {
          if (lines.length === maxLines - 1) {
            lines.push(pushEllipsis(chunk));
            return lines;
          }
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = next;
        }
      }
      current = chunk;
    } else {
      current = token;
    }
  }

  if (current) {
    if (lines.length >= maxLines) {
      lines[maxLines - 1] = pushEllipsis(lines[maxLines - 1]);
    } else {
      lines.push(current);
    }
  }

  return lines.slice(0, maxLines);
}

function measureHeadlineFit(
  ctx: CanvasRenderingContext2D,
  text: string,
  lang: Language,
  maxLines: number,
  maxWidth: number,
): { fontSize: number; lineHeight: number; lines: string[] } {
  const sizes = lang === 'hi' ? [60, 54, 48, 42] : [68, 60, 52, 46];
  const lhFactor = lang === 'hi' ? 1.32 : 1.14;

  for (const fontSize of sizes) {
    ctx.font = `700 ${fontSize}px ${FONT_STACK}`;
    const lines = wrapText(ctx, text, maxWidth, maxLines + 1);
    if (lines.length <= maxLines) {
      return {
        fontSize,
        lineHeight: Math.round(fontSize * lhFactor),
        lines,
      };
    }
  }

  const fallbackSize = sizes[sizes.length - 1];
  ctx.font = `700 ${fallbackSize}px ${FONT_STACK}`;
  return {
    fontSize: fallbackSize,
    lineHeight: Math.round(fallbackSize * lhFactor),
    lines: wrapText(ctx, text, maxWidth, maxLines),
  };
}

function measureSummaryFit(
  ctx: CanvasRenderingContext2D,
  text: string,
  lang: Language,
  availableHeight: number,
  maxWidth: number,
): { fontSize: number; lineHeight: number; lines: string[] } {
  const sizes = lang === 'hi' ? [34, 30, 27] : [35, 31, 28];
  const lhFactor = lang === 'hi' ? 1.56 : 1.48;

  for (const fontSize of sizes) {
    const lineHeight = Math.round(fontSize * lhFactor);
    const maxLines = Math.max(2, Math.floor(availableHeight / lineHeight));
    ctx.font = `400 ${fontSize}px ${FONT_STACK}`;
    const testLines = wrapText(ctx, text, maxWidth, maxLines + 1);
    if (testLines.length <= maxLines) {
      return { fontSize, lineHeight, lines: testLines };
    }
  }

  const fallbackSize = sizes[sizes.length - 1];
  const lineHeight = Math.round(fallbackSize * lhFactor);
  const maxLines = Math.max(2, Math.floor(availableHeight / lineHeight));
  ctx.font = `400 ${fallbackSize}px ${FONT_STACK}`;
  return {
    fontSize: fallbackSize,
    lineHeight,
    lines: wrapText(ctx, text, maxWidth, maxLines),
  };
}

export async function renderShareCardBlob(options: ShareCardOptions): Promise<Blob> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    } catch {
      // Ignore font readiness issues and draw with system fallback.
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create canvas context');
  }

  const p = PALETTES[options.theme];
  ctx.textBaseline = 'top';

  // Background paper
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // Subtle architectural outer border
  ctx.strokeStyle = p.rule;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, CARD_WIDTH - 2, CARD_HEIGHT - 2);

  // Top editorial bar
  ctx.fillStyle = p.topBar;
  ctx.fillRect(0, 0, CARD_WIDTH, 14);

  // Masthead row: Newsroom + Category
  const headerY = 76;
  ctx.fillStyle = p.accent;
  ctx.fillRect(PADDING_X, headerY + 8, 8, 42);

  ctx.font = `800 48px ${FONT_STACK}`;
  ctx.fillStyle = p.ink;
  ctx.fillText('Newsroom', PADDING_X + 24, headerY + 2);

  // Right-aligned category tag + date
  ctx.textAlign = 'right';
  ctx.font = `700 22px ${FONT_STACK}`;
  ctx.fillStyle = p.accent;
  ctx.fillText(options.categoryLabel.toUpperCase(), CARD_WIDTH - PADDING_X, headerY + 6);

  if (options.dateLabel) {
    ctx.font = `500 20px ${FONT_STACK}`;
    ctx.fillStyle = p.muted;
    ctx.fillText(options.dateLabel, CARD_WIDTH - PADDING_X, headerY + 34);
  }
  ctx.textAlign = 'left';

  // Iconic double hairline rule
  const ruleY = 160;
  ctx.fillStyle = p.strongRule;
  ctx.fillRect(PADDING_X, ruleY, CONTENT_WIDTH, 3);
  ctx.fillStyle = p.rule;
  ctx.fillRect(PADDING_X, ruleY + 9, CONTENT_WIDTH, 1.5);

  // Reserved footer area for article link band
  const footerHeight = options.url ? 236 : 120;
  const footerTopY = CARD_HEIGHT - footerHeight;

  // Headline
  const headlineY = 216;
  const headlineFit = measureHeadlineFit(ctx, options.headline, options.lang, 5, CONTENT_WIDTH);
  ctx.font = `700 ${headlineFit.fontSize}px ${FONT_STACK}`;
  ctx.fillStyle = p.ink;

  let cursorY = headlineY;
  for (const line of headlineFit.lines) {
    ctx.fillText(line, PADDING_X, cursorY);
    cursorY += headlineFit.lineHeight;
  }

  // Short blue accent rule separating headline & summary
  cursorY += 32;
  ctx.fillStyle = p.accent;
  ctx.fillRect(PADDING_X, cursorY, 92, 6);
  cursorY += 42;

  // Meta attribution height reserved directly above footer band
  const metaBlockHeight = 68;
  const summaryAvailable = Math.max(96, footerTopY - metaBlockHeight - cursorY - 24);

  // Summary / description
  const summaryText = options.summary.trim();
  if (summaryText) {
    const summaryFit = measureSummaryFit(
      ctx,
      summaryText,
      options.lang,
      summaryAvailable,
      CONTENT_WIDTH,
    );
    ctx.font = `400 ${summaryFit.fontSize}px ${FONT_STACK}`;
    ctx.fillStyle = p.body;
    for (const line of summaryFit.lines) {
      ctx.fillText(line, PADDING_X, cursorY);
      cursorY += summaryFit.lineHeight;
    }
  }

  // Source · Read time metadata pinned neatly above the footer strip
  const metaY = footerTopY - 58;
  const metaParts: string[] = [];
  if (options.source.trim()) metaParts.push(options.source.trim());
  if (options.readTimeLabel?.trim()) metaParts.push(options.readTimeLabel.trim());
  if (metaParts.length > 0) {
    ctx.font = `600 22px ${FONT_STACK}`;
    ctx.fillStyle = p.muted;
    ctx.fillText(metaParts.join('  ·  '), PADDING_X, metaY);
  }

  // Bottom link band
  ctx.fillStyle = p.footerBg;
  ctx.fillRect(2, footerTopY, CARD_WIDTH - 4, footerHeight - 2);

  ctx.fillStyle = p.rule;
  ctx.fillRect(0, footerTopY, CARD_WIDTH, 2);

  if (options.url) {
    const label = options.lang === 'hi' ? 'पूरा लेख पढ़ें' : 'READ FULL ARTICLE';
    ctx.font = `700 18px ${FONT_STACK}`;
    ctx.fillStyle = p.accent;
    ctx.fillText(label, PADDING_X, footerTopY + 42);

    const host = getDisplayHost(options.url);
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillStyle = p.ink;
    const hostLines = wrapText(ctx, host, CONTENT_WIDTH - 200, 1);
    ctx.fillText(hostLines[0] || host, PADDING_X, footerTopY + 74);

    // Full news link wrapped cleanly (up to 2 lines)
    ctx.font = `400 20px ${FONT_STACK}`;
    ctx.fillStyle = p.muted;
    const urlLines = wrapText(ctx, options.url, CONTENT_WIDTH, 2);
    let urlY = footerTopY + 124;
    for (const uLine of urlLines) {
      ctx.fillText(uLine, PADDING_X, urlY);
      urlY += 29;
    }

    // Minimal right signature
    ctx.textAlign = 'right';
    ctx.font = `700 20px ${FONT_STACK}`;
    ctx.fillStyle = p.subtle;
    ctx.fillText('Newsroom', CARD_WIDTH - PADDING_X, footerTopY + 42);
    ctx.textAlign = 'left';
  } else {
    ctx.font = `700 22px ${FONT_STACK}`;
    ctx.fillStyle = p.muted;
    ctx.fillText('Newsroom', PADDING_X, footerTopY + 48);
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode share card PNG'));
        }
      },
      'image/png',
      1,
    );
  });
}
