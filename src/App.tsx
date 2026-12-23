/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CATEGORIES, type Category, type Language, type NewsApiResponse, type Story, type TabFilter } from './types';

const TABS: TabFilter[] = ['All', ...CATEGORIES];
const PAGE_SIZE = 40;

const LABELS = {
  en: {
    updated: 'Updated',
    updating: 'Updating…',
    stories: 'stories',
    searchPlaceholder: 'Search',
    clearSearch: 'Clear',
    original: 'Original',
    loading: 'Loading…',
    error: 'Unable to load news right now.',
    retry: 'Try again',
    empty: 'No matching stories.',
    loadMore: 'Load more',
    aiNote: 'Summaries are written by AI.',
    tabs: {
      All: 'All',
      World: 'World',
      India: 'India',
      Tech: 'Tech',
      Business: 'Business',
      Science: 'Science',
      Sports: 'Sports',
      Entertainment: 'Entertainment',
      Health: 'Health',
    } as Record<TabFilter, string>,
    categories: {
      World: 'World',
      India: 'India',
      Tech: 'Tech',
      Business: 'Business',
      Science: 'Science',
      Sports: 'Sports',
      Entertainment: 'Entertainment',
      Health: 'Health',
    } as Record<Category, string>,
  },
  hi: {
    updated: 'अपडेट',
    updating: 'अपडेट हो रहा है…',
    stories: 'समाचार',
    searchPlaceholder: 'खोजें',
    clearSearch: 'हटाएं',
    original: 'मूल लेख',
    loading: 'लोड हो रहा है…',
    error: 'अभी समाचार लोड नहीं हो पाए।',
    retry: 'पुनः प्रयास करें',
    empty: 'कोई मेल खाने वाला समाचार नहीं मिला।',
    loadMore: 'और दिखाएं',
    aiNote: 'सारांश AI द्वारा लिखे गए हैं।',
    tabs: {
      All: 'सभी',
      World: 'विश्व',
      India: 'भारत',
      Tech: 'टेक',
      Business: 'व्यापार',
      Science: 'विज्ञान',
      Sports: 'खेल',
      Entertainment: 'मनोरंजन',
      Health: 'स्वास्थ्य',
    } as Record<TabFilter, string>,
    categories: {
      World: 'विश्व',
      India: 'भारत',
      Tech: 'टेक',
      Business: 'व्यापार',
      Science: 'विज्ञान',
      Sports: 'खेल',
      Entertainment: 'मनोरंजन',
      Health: 'स्वास्थ्य',
    } as Record<Category, string>,
  },
};

function getSafeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatUpdatedTime(iso: string, lang: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    day: 'numeric',
    month: 'short',
  }).format(date);
}

function formatRelativeTime(iso: string, lang: Language): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return lang === 'hi' ? 'अभी' : 'Just now';
  if (diffMin < 60) return lang === 'hi' ? `${diffMin} मि पहले` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === 'hi' ? `${diffHr} घं पहले` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return lang === 'hi' ? `${diffDay} दि पहले` : `${diffDay}d ago`;
}

function getHeadline(story: Story, lang: Language): string {
  if (lang === 'hi' && story.headlineHi) return story.headlineHi;
  return story.headline;
}

function getSummary(story: Story, lang: Language): string {
  if (lang === 'hi' && story.summaryHi) return story.summaryHi;
  return story.summaryEn;
}

function StoryBlock({
  story,
  lang,
  isLead,
}: {
  story: Story;
  lang: Language;
  isLead: boolean;
}) {
  const copy = LABELS[lang];
  const headline = getHeadline(story, lang);
  const summary = getSummary(story, lang);
  const safeUrl = getSafeHref(story.url);
  const timeText = formatRelativeTime(story.publishedAt, lang);

  return (
    <article className={isLead ? 'py-8 sm:py-10' : 'py-6 sm:py-7'}>
      <h2
        className={
          isLead
            ? 'text-2xl font-bold leading-snug tracking-tight text-neutral-950 dark:text-neutral-50 sm:text-3xl [text-wrap:balance]'
            : 'text-lg font-semibold leading-snug tracking-tight text-neutral-950 dark:text-neutral-50 [text-wrap:balance]'
        }
      >
        {safeUrl ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
          >
            {headline}
          </a>
        ) : (
          headline
        )}
      </h2>

      {summary && (
        <p
          className={
            isLead
              ? 'mt-3 text-base leading-relaxed text-neutral-700 dark:text-neutral-300'
              : 'mt-2 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300'
          }
        >
          {summary}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
        <span>{copy.categories[story.category]}</span>
        <span aria-hidden="true">·</span>
        <span>{story.source}</span>
        {timeText && (
          <>
            <span aria-hidden="true">·</span>
            <time dateTime={story.publishedAt}>{timeText}</time>
          </>
        )}
        {safeUrl && (
          <>
            <span aria-hidden="true">·</span>
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400"
            >
              {copy.original} ↗
            </a>
          </>
        )}
      </div>
    </article>
  );
}

function NewsroomApp() {
  const [stories, setStories] = useState<Story[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<TabFilter>('All');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [lang, setLang] = useState<Language>(() => {
    try {
      return window.localStorage.getItem('newsroom-lang') === 'hi' ? 'hi' : 'en';
    } catch {
      return 'en';
    }
  });
  const [query, setQuery] = useState('');
  const pollAttemptsRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);

  const copy = LABELS[lang];

  const handleLangChange = (next: Language) => {
    setLang(next);
    try {
      window.localStorage.setItem('newsroom-lang', next);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  };

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [tab, query]);

  const fetchFromServer = async (isPoll = false) => {
    if (!isPoll) {
      setError(false);
    }
    try {
      const response = await fetch('/api/news', { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as NewsApiResponse;
      setStories(Array.isArray(data.stories) ? data.stories : []);
      setUpdatedAt(data.updatedAt || '');
      setRefreshing(Boolean(data.refreshing));
      setError(false);
      setLoading(false);

      if (data.refreshing && pollAttemptsRef.current < 8) {
        pollAttemptsRef.current += 1;
        pollTimerRef.current = window.setTimeout(() => {
          void fetchFromServer(true);
        }, 3000);
      } else {
        pollAttemptsRef.current = 0;
      }
    } catch {
      if (!isPoll) {
        try {
          const metaSnap = await getDoc(doc(db, 'editions', 'meta'));
          if (metaSnap.exists()) {
            const shardSnaps = await Promise.all(
              CATEGORIES.map((cat) => getDoc(doc(db, 'editions', `cat_${cat}`))),
            );
            const recovered: Story[] = [];
            for (const snap of shardSnaps) {
              if (snap.exists() && Array.isArray(snap.data().stories)) {
                recovered.push(...(snap.data().stories as Story[]));
              }
            }
            if (recovered.length > 0) {
              recovered.sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
              setStories(recovered);
              const ts = metaSnap.data().updatedAt?.toDate?.();
              setUpdatedAt(ts instanceof Date ? ts.toISOString() : '');
              setError(false);
              setLoading(false);
              return;
            }
          }
        } catch (fsError) {
          try {
            handleFirestoreError(fsError, OperationType.GET, 'editions/meta');
          } catch {
            // Structured error logged by handleFirestoreError.
          }
        }
        setError(true);
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void fetchFromServer(false);
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const filteredStories = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return stories.filter((story) => {
      if (tab !== 'All' && story.category !== tab) return false;
      if (!normalizedQuery) return true;
      return (
        story.headline.toLowerCase().includes(normalizedQuery) ||
        story.headlineHi.toLowerCase().includes(normalizedQuery) ||
        story.summaryEn.toLowerCase().includes(normalizedQuery) ||
        story.summaryHi.toLowerCase().includes(normalizedQuery) ||
        story.source.toLowerCase().includes(normalizedQuery) ||
        story.category.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [stories, tab, query]);

  const visibleStories = filteredStories.slice(0, visibleCount);
  const leadStory = visibleStories[0] ?? null;
  const remainingStories = visibleStories.slice(1);
  const remainingCount = Math.max(0, filteredStories.length - visibleStories.length);
  const formattedUpdated = updatedAt ? formatUpdatedTime(updatedAt, lang) : '';

  return (
    <div className="min-h-screen bg-white text-neutral-950 dark:bg-[#0a0a0a] dark:text-neutral-50">
      <div className="mx-auto max-w-2xl px-5 py-8 sm:px-6 sm:py-12">
        <header className="border-b border-neutral-200 pb-6 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <h1 className="text-2xl font-bold tracking-tight whitespace-nowrap shrink-0 sm:text-3xl">
              Newsroom
            </h1>

            <div className="flex items-center gap-2 text-xs whitespace-nowrap shrink-0">
              <button
                type="button"
                onClick={() => handleLangChange('en')}
                aria-pressed={lang === 'en'}
                className={
                  lang === 'en'
                    ? 'font-semibold text-blue-700 underline underline-offset-4 dark:text-blue-400'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }
              >
                EN
              </button>
              <span className="text-neutral-300 dark:text-neutral-700" aria-hidden="true">
                /
              </span>
              <button
                type="button"
                onClick={() => handleLangChange('hi')}
                aria-pressed={lang === 'hi'}
                className={
                  lang === 'hi'
                    ? 'font-semibold text-blue-700 underline underline-offset-4 dark:text-blue-400'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }
              >
                हिन्दी
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums whitespace-nowrap">
              {refreshing
                ? copy.updating
                : formattedUpdated
                  ? `${copy.updated} ${formattedUpdated} · ${filteredStories.length} ${copy.stories}`
                  : ''}
            </p>

            <div className="relative w-full sm:w-56">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchPlaceholder}
                className="w-full border-b border-neutral-300 bg-transparent py-1.5 pr-12 text-sm text-neutral-950 placeholder:text-neutral-400 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus:border-blue-400"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-0 top-1.5 text-xs text-blue-700 hover:underline dark:text-blue-400"
                >
                  {copy.clearSearch}
                </button>
              )}
            </div>
          </div>
        </header>

        <nav
          aria-label="Categories"
          className="flex items-center gap-5 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800"
        >
          {TABS.map((item) => {
            const active = tab === item;
            return (
              <button
                key={item}
                type="button"
                onClick={() => setTab(item)}
                aria-current={active ? 'page' : undefined}
                className={
                  active
                    ? 'border-b-2 border-blue-700 py-3 text-sm font-semibold whitespace-nowrap shrink-0 text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-blue-400 dark:text-neutral-50 dark:focus-visible:outline-blue-400'
                    : 'border-b-2 border-transparent py-3 text-sm font-normal whitespace-nowrap shrink-0 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                }
              >
                {copy.tabs[item]}
              </button>
            );
          })}
        </nav>

        <main>
          {loading ? (
            <p className="py-16 text-sm text-neutral-500 dark:text-neutral-400">{copy.loading}</p>
          ) : error ? (
            <div className="py-16">
              <p className="text-sm text-neutral-600 dark:text-neutral-400">{copy.error}</p>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void fetchFromServer(false);
                }}
                className="mt-3 text-sm font-medium text-blue-700 underline underline-offset-4 dark:text-blue-400"
              >
                {copy.retry}
              </button>
            </div>
          ) : !leadStory ? (
            <p className="py-16 text-sm text-neutral-500 dark:text-neutral-400">{copy.empty}</p>
          ) : (
            <>
              <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                <StoryBlock story={leadStory} lang={lang} isLead />
                {remainingStories.map((story) => (
                  <StoryBlock key={story.id} story={story} lang={lang} isLead={false} />
                ))}
              </div>

              {remainingCount > 0 && (
                <div className="border-t border-neutral-200 pt-6 dark:border-neutral-800">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                    className="w-full border border-neutral-300 py-3 text-sm font-medium text-blue-700 hover:border-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-700 dark:text-blue-400 dark:hover:border-blue-400 dark:focus-visible:outline-blue-400 tabular-nums"
                  >
                    {copy.loadMore} ({remainingCount})
                  </button>
                </div>
              )}
            </>
          )}
        </main>

        <footer className="mt-8 border-t border-neutral-200 pt-6 dark:border-neutral-800">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">{copy.aiNote}</p>
        </footer>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <NewsroomApp />
    </ErrorBoundary>
  );
}
