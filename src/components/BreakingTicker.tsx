import { useMemo, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { Language, Story } from '../types';
import { isStoryMuted } from '../lib/personalize';

interface BreakingTickerProps {
  stories: Story[];
  mutedTerms: string[];
  lang: Language;
  onOpenStory: (story: Story) => void;
}

const MAX_TICKER_ITEMS = 8;
const DEVANAGARI_RE = /\p{Script=Devanagari}/u;

const BREAKING_REGEX =
  /\b(breaking|live\s+updates?|live:|developing|just\s+in|urgent|alert|flash|earthquake|tsunami|cyclone|explosion|attack|airstrike|ceasefire|hostage|lockdown|evacuat\w*|emergency|crash|derail\w*|verdict|supreme\s+court|election|budget|rbi|fed\s+rate|rate\s+cut|rate\s+hike|recall|outbreak|shutdown|war|missile|strike|arrested|resigns?|killed|dead|surge|plunge)\b|ब्रेकिंग|ताजा|लाइव|आपातकाल|भूकंप|हमला|फैसला|विस्फोट|तूफान|युद्ध/i;

const COPY = {
  en: {
    badge: 'Breaking',
    regionLabel: 'Breaking news ticker',
    pause: 'Pause ticker',
    resume: 'Resume ticker',
  },
  hi: {
    badge: 'ब्रेकिंग',
    regionLabel: 'ब्रेकिंग न्यूज़ टिकर',
    pause: 'टिकर रोकें',
    resume: 'टिकर चलाएं',
  },
};

function formatCompactAge(iso: string, lang: Language, nowMs: number): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.floor((nowMs - ts) / 60_000));
  if (diffMin < 1) return lang === 'hi' ? 'अभी' : 'now';
  if (diffMin < 60) return lang === 'hi' ? `${diffMin} मि` : `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === 'hi' ? `${diffHr} घं` : `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return lang === 'hi' ? `${diffDay} दि` : `${diffDay}d`;
}

function selectBreakingStories(stories: Story[], mutedTerms: string[], nowMs: number): Story[] {
  const candidates = stories
    .filter((s) => !isStoryMuted(s, mutedTerms))
    .map((story) => {
      const ts = Date.parse(story.publishedAt) || 0;
      const ageHours = ts > 0 ? Math.max(0, (nowMs - ts) / 3_600_000) : 999;
      const isUrgent = BREAKING_REGEX.test(`${story.headline} ${story.headlineHi}`);
      let priority = 0;
      if (isUrgent && ageHours <= 12) priority += 100;
      else if (isUrgent && ageHours <= 36) priority += 55;
      else if (isUrgent) priority += 20;

      if (ageHours <= 2) priority += 60;
      else if (ageHours <= 6) priority += 40;
      else if (ageHours <= 12) priority += 25;
      else if (ageHours <= 24) priority += 10;

      priority += Math.max(0, 12 - ageHours * 0.25);
      return { story, ts, priority };
    });

  candidates.sort((a, b) => b.priority - a.priority || b.ts - a.ts);

  const picked: Story[] = [];
  const seenKeys = new Set<string>();
  for (const { story } of candidates) {
    const key = story.headline
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 42);
    if (key && seenKeys.has(key)) continue;
    if (key) seenKeys.add(key);
    picked.push(story);
    if (picked.length >= MAX_TICKER_ITEMS) break;
  }
  return picked;
}

export function BreakingTicker({
  stories,
  mutedTerms,
  lang,
  onOpenStory,
}: BreakingTickerProps) {
  const [paused, setPaused] = useState(false);
  const copy = COPY[lang];
  const nowMs = Date.now();

  const items = useMemo(
    () => selectBreakingStories(stories, mutedTerms, nowMs),
    // Recompute when feed data or muted list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stories, mutedTerms],
  );

  if (items.length === 0) return null;

  const renderList = (isDuplicate: boolean) => (
    <div
      className={
        isDuplicate
          ? 'ticker-duplicate flex shrink-0 items-center'
          : 'flex shrink-0 items-center'
      }
      aria-hidden={isDuplicate ? true : undefined}
    >
      {items.map((story) => {
        const headline =
          lang === 'hi' && DEVANAGARI_RE.test(story.headlineHi) ? story.headlineHi : story.headline;
        const age = formatCompactAge(story.publishedAt, lang, nowMs);
        return (
          <span key={`${isDuplicate ? 'dup' : 'main'}-${story.id}`} className="flex items-center shrink-0">
            <button
              type="button"
              tabIndex={isDuplicate ? -1 : undefined}
              onClick={() => onOpenStory(story)}
              className="flex items-center gap-2 whitespace-nowrap px-4 py-2 text-xs text-neutral-900 hover:text-blue-700 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-100 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
            >
              {age && (
                <span className="font-medium tabular-nums text-neutral-500 dark:text-neutral-400">
                  {age}
                </span>
              )}
              <span className="font-medium">{headline}</span>
              <span className="text-neutral-400 dark:text-neutral-500">· {story.source}</span>
            </button>
            <span
              aria-hidden="true"
              className="h-3 w-px shrink-0 bg-neutral-200 dark:bg-neutral-800"
            />
          </span>
        );
      })}
    </div>
  );

  return (
    <div
      role="region"
      aria-label={copy.regionLabel}
      className="flex items-stretch border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-950"
    >
      <span className="flex shrink-0 items-center bg-blue-700 px-3 text-[11px] font-semibold uppercase tracking-wider text-white dark:bg-blue-400 dark:text-neutral-950">
        {copy.badge}
      </span>

      <div className="ticker-viewport min-w-0 flex-1 overflow-hidden">
        <div className={paused ? 'ticker-track ticker-paused' : 'ticker-track'}>
          {renderList(false)}
          {renderList(true)}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setPaused((prev) => !prev)}
        aria-pressed={paused}
        aria-label={paused ? copy.resume : copy.pause}
        title={paused ? copy.resume : copy.pause}
        className="flex shrink-0 items-center justify-center border-l border-neutral-200 px-2.5 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
      >
        {paused ? <Play size={13} strokeWidth={2} /> : <Pause size={13} strokeWidth={2} />}
      </button>
    </div>
  );
}
