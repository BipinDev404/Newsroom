/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useRef, useState, type FormEvent, type TouchEvent } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { Bookmark, ChevronDown, ChevronUp, Headphones, Languages, ListOrdered, Search, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from './firebase';
import { AudioBar, type ListenCategory } from './components/AudioBar';
import { ArticleDetail } from './components/ArticleDetail';
import { BreakingTicker } from './components/BreakingTicker';
import { DigestModal } from './components/DigestModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NewsImage } from './components/NewsImage';
import { OfflineBanner, PWAInstallButton } from './components/PWAControls';
import { ReadingStatsCard } from './components/ReadingStatsCard';
import { SentenceListenButton, SpeechProvider, useSpeech } from './components/SpeechPlayer';
import { clusterStories } from './lib/cluster';
import {
  buildStorySpeechItems,
  detectSpeechLang,
  DEVANAGARI_RE,
  normalizeSpeechText,
  splitIntoSentences,
  type SpeechItem,
} from './lib/sentences';
import {
  buildPreferenceProfile,
  computeReadingStats,
  isStoryMuted,
  loadKeywords,
  loadMuted,
  loadPreviousVisitAt,
  loadReadingMeta,
  loadReads,
  loadSavedStories,
  loadSignals,
  loadVotes,
  markCurrentVisit,
  normalizeKeyword,
  saveKeywords,
  saveMuted,
  saveReadingMeta,
  saveReads,
  saveSavedStories,
  saveSignals,
  saveVotes,
  scoreStory,
  toLocalDayKey,
  type ReadIntent,
  type ReadingMeta,
  type ReadSignalRecord,
  type SignalRecord,
  type StorySnapshot,
  type VotesMap,
} from './lib/personalize';
import {
  CATEGORIES,
  type Category,
  type CategorySignals,
  type Language,
  type NewsApiResponse,
  type SignalAction,
  type Story,
  type TabFilter,
} from './types';

type ExtendedTab = TabFilter | 'Saved';

const TABS: ExtendedTab[] = ['All', ...CATEGORIES, 'Saved'];
const PAGE_SIZE = 35;

const EMPTY_SIGNALS: CategorySignals = {
  World: 0,
  India: 0,
  Tech: 0,
  Business: 0,
  Science: 0,
  Sports: 0,
  Entertainment: 0,
  Health: 0,
};

const LABELS = {
  en: {
    updated: 'Updated',
    updating: 'Updating…',
    translating: 'Translating…',
    stories: 'stories',
    searchPlaceholder: 'Search',
    openSearch: 'Search',
    closeSearch: 'Close search',
    clearSearch: 'Clear',
    listen: 'Listen',
    original: 'Original',
    like: 'Like',
    dislike: 'Dislike',
    save: 'Save',
    saved: 'Saved',
    loading: 'Loading…',
    error: 'Unable to load news right now.',
    retry: 'Try again',
    empty: 'No matching stories.',
    emptySaved: 'No saved stories yet.',
    emptyLiked: 'No liked stories yet.',
    emptyDisliked: 'No disliked stories yet.',
    emptyKeywords: 'No keywords yet. Add a topic to see matching news at the top.',
    keywordPlaceholder: 'Add keyword or topic',
    addKeyword: 'Add',
    removeKeyword: 'Remove',
    keywordsHint: 'Stories matching these keywords appear first across all categories.',
    emptyMuted: 'Nothing muted yet. Mute a keyword, topic, or source to hide it.',
    mutedPlaceholder: 'Mute keyword or source',
    mutedHint: 'Stories matching these terms or sources are hidden from your feed.',
    digest: 'Top 5 brief',
    moreSource: 'more source',
    moreSources: 'more sources',
    newSinceVisit: 'New since your last visit',
    activityTabs: {
      saved: 'Saved',
      liked: 'Liked',
      disliked: 'Disliked',
      keywords: 'Keywords',
      muted: 'Muted',
    },
    loadMore: 'Load more',
    switchLang: 'Switch to Hindi',
    translateStory: 'Translate to Hindi',
    showEnglish: 'Show English',
    playStory: 'Play all',
    stopAudio: 'Stop audio',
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
      Saved: 'Activity',
    } as Record<ExtendedTab, string>,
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
    translating: 'हिंदी में अनुवाद हो रहा है…',
    stories: 'समाचार',
    searchPlaceholder: 'समाचार खोजें',
    openSearch: 'खोजें',
    closeSearch: 'खोज बंद करें',
    clearSearch: 'हटाएं',
    listen: 'सुनें',
    original: 'मूल लेख',
    like: 'पसंद',
    dislike: 'नापसंद',
    save: 'सहेजें',
    saved: 'सहेजा गया',
    loading: 'लोड हो रहा है…',
    error: 'अभी समाचार लोड नहीं हो पाए।',
    retry: 'पुनः प्रयास करें',
    empty: 'कोई मेल खाने वाला समाचार नहीं मिला।',
    emptySaved: 'अभी कोई समाचार सहेजा नहीं गया है।',
    emptyLiked: 'अभी कोई समाचार पसंद नहीं किया गया है।',
    emptyDisliked: 'अभी कोई समाचार नापसंद नहीं किया गया है।',
    emptyKeywords: 'अभी कोई कीवर्ड नहीं है। संबंधित समाचार सबसे ऊपर देखने के लिए कोई विषय जोड़ें।',
    keywordPlaceholder: 'कीवर्ड या विषय जोड़ें',
    addKeyword: 'जोड़ें',
    removeKeyword: 'हटाएं',
    keywordsHint: 'इन कीवर्ड से मेल खाने वाले समाचार सभी श्रेणियों में सबसे ऊपर दिखेंगे।',
    emptyMuted: 'अभी कुछ भी म्यूट नहीं है। छिपाने के लिए कोई विषय या स्रोत जोड़ें।',
    mutedPlaceholder: 'कीवर्ड या स्रोत म्यूट करें',
    mutedHint: 'इन शब्दों या स्रोतों से जुड़े समाचार आपकी फ़ीड से छिपा दिए जाएंगे।',
    digest: 'मुख्य 5 खबरें',
    moreSource: 'अन्य स्रोत',
    moreSources: 'अन्य स्रोत',
    newSinceVisit: 'पिछली विज़िट के बाद नए समाचार',
    activityTabs: {
      saved: 'सहेजे गए',
      liked: 'पसंद',
      disliked: 'नापसंद',
      keywords: 'कीवर्ड',
      muted: 'म्यूट',
    },
    loadMore: 'और दिखाएं',
    switchLang: 'अंग्रेज़ी में बदलें',
    translateStory: 'हिंदी में अनुवाद करें',
    showEnglish: 'अंग्रेज़ी दिखाएं',
    playStory: 'सभी सुनें',
    stopAudio: 'ऑडियो बंद करें',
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
      Saved: 'गतिविधि',
    } as Record<ExtendedTab, string>,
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
  if (diffMin < 60) return lang === 'hi' ? `${diffMin} मिनट पहले` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === 'hi' ? `${diffHr} घंटे पहले` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return lang === 'hi' ? `${diffDay} दिन पहले` : `${diffDay}d ago`;
}

function needsHindiTranslation(story: Story): boolean {
  if (!DEVANAGARI_RE.test(story.headlineHi)) return true;
  if (story.summaryEn.trim() && !DEVANAGARI_RE.test(story.summaryHi)) return true;
  return false;
}

function getHeadline(story: Story, lang: Language): string {
  if (lang === 'hi' && DEVANAGARI_RE.test(story.headlineHi)) return story.headlineHi;
  return story.headline;
}

function getSummary(story: Story, lang: Language): string {
  if (lang === 'hi' && DEVANAGARI_RE.test(story.summaryHi)) return story.summaryHi;
  return story.summaryEn;
}

function Spinner({ size = 'md', label }: { size?: 'xs' | 'sm' | 'md'; label?: string }) {
  const dims = size === 'xs' ? 'h-3.5 w-3.5' : size === 'sm' ? 'h-4 w-4' : 'h-6 w-6';
  return (
    <span
      role="status"
      aria-label={label || 'Loading'}
      className={`inline-block ${dims} animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400`}
    />
  );
}

function StoryBlock({
  story,
  relatedStories,
  uiLang,
  displayLang,
  vote,
  isSaved,
  isRead,
  isFocused,
  isPriorityImage,
  isTranslating,
  isAudioActive,
  onOpenStory,
  onOpenOriginal,
  onLike,
  onDislike,
  onToggleSave,
  onTranslateCard,
  onPlayCard,
}: {
  story: Story;
  relatedStories?: Story[];
  uiLang: Language;
  displayLang: Language;
  vote: 'like' | 'dislike' | undefined;
  isSaved: boolean;
  isRead: boolean;
  isFocused: boolean;
  isPriorityImage: boolean;
  isTranslating: boolean;
  isAudioActive: boolean;
  onOpenStory: (story: Story) => void;
  onOpenOriginal: (story: Story) => void;
  onLike: (story: Story) => void;
  onDislike: (story: Story) => void;
  onToggleSave: (story: Story) => void;
  onTranslateCard: (story: Story) => void;
  onPlayCard: (story: Story) => void;
}) {
  const [expandedRelated, setExpandedRelated] = useState(false);
  const speech = useSpeech();
  const copy = LABELS[uiLang];
  const headline = getHeadline(story, displayLang);
  const summary = getSummary(story, displayLang);
  const safeUrl = getSafeHref(story.url);
  const timeText = formatRelativeTime(story.publishedAt, uiLang);
  const isHindiView = displayLang === 'hi';
  const related = relatedStories ?? [];

  const headlineItem = useMemo<SpeechItem | null>(() => {
    const clean = normalizeSpeechText(headline);
    if (!clean) return null;
    return {
      id: `${story.id}:h`,
      text: clean,
      lang: detectSpeechLang(clean, displayLang),
      storyId: story.id,
      headline: clean,
    };
  }, [story.id, headline, displayLang]);

  const summaryItems = useMemo<SpeechItem[]>(() => {
    const cleanSummary = normalizeSpeechText(summary);
    if (!cleanSummary || cleanSummary.toLowerCase() === normalizeSpeechText(headline).toLowerCase()) {
      return [];
    }
    return splitIntoSentences(cleanSummary).map((sentence, idx) => ({
      id: `${story.id}:s:${idx}`,
      text: sentence,
      lang: detectSpeechLang(sentence, displayLang),
      storyId: story.id,
      headline: headline || sentence,
    }));
  }, [story.id, summary, headline, displayLang]);

  return (
    <article
      data-story-id={story.id}
      className={
        isFocused
          ? 'border-l-2 border-blue-700 py-7 pl-4 sm:py-9 dark:border-blue-400'
          : 'py-7 sm:py-9'
      }
    >
      <NewsImage
        src={story.imageUrl}
        alt={headline}
        variant="hero"
        priority={isPriorityImage}
        onClick={() => onOpenStory(story)}
      />

      <h2
        data-speech-id={headlineItem?.id}
        className={`${
          isRead
            ? 'text-2xl font-bold leading-snug tracking-tight text-neutral-500 dark:text-neutral-400 sm:text-3xl [text-wrap:balance]'
            : 'text-2xl font-bold leading-snug tracking-tight text-neutral-950 dark:text-neutral-50 sm:text-3xl [text-wrap:balance]'
        } ${
          headlineItem && speech.activeSentenceId === headlineItem.id
            ? 'bg-blue-50/90 text-neutral-950 dark:bg-blue-950/40 dark:text-neutral-50'
            : ''
        }`}
      >
        <button
          type="button"
          onClick={() => onOpenStory(story)}
          className="text-left hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
        >
          {headline}
        </button>
        {headlineItem && (
          <SentenceListenButton item={headlineItem} uiLang={uiLang} className="ml-2" />
        )}
      </h2>

      {summary && (
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-neutral-700 dark:text-neutral-300">
          {summaryItems.length > 0
            ? summaryItems.map((item, idx) => {
                const isActive = speech.activeSentenceId === item.id;
                return (
                  <span
                    key={item.id}
                    data-speech-id={item.id}
                    className={
                      isActive ? 'bg-blue-50/90 text-neutral-950 dark:bg-blue-950/40 dark:text-neutral-50' : undefined
                    }
                  >
                    {idx > 0 ? ' ' : ''}
                    {item.text}
                    <SentenceListenButton item={item} uiLang={uiLang} className="ml-1" />
                  </span>
                );
              })
            : summary}
        </p>
      )}

      {related.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setExpandedRelated((prev) => !prev)}
            aria-expanded={expandedRelated}
            className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
          >
            <span>
              +{related.length} {related.length === 1 ? copy.moreSource : copy.moreSources}
            </span>
            {expandedRelated ? <ChevronUp size={13} strokeWidth={1.75} /> : <ChevronDown size={13} strokeWidth={1.75} />}
          </button>

          {expandedRelated && (
            <ul className="mt-2 space-y-1.5 border-l border-neutral-200 pl-3 text-xs dark:border-neutral-800">
              {related.map((alt) => (
                <li key={alt.id} className="flex flex-wrap items-baseline gap-x-2">
                  <button
                    type="button"
                    onClick={() => onOpenStory(alt)}
                    className="text-left font-medium text-neutral-800 hover:text-blue-700 dark:text-neutral-200 dark:hover:text-blue-400"
                  >
                    {getHeadline(alt, displayLang)}
                  </button>
                  <span className="text-neutral-500 dark:text-neutral-400">{alt.source}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-neutral-500 dark:text-neutral-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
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
                onClick={() => onOpenOriginal(story)}
                className="font-medium text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400"
              >
                {copy.original} ↗
              </a>
            </>
          )}
        </div>

        <div className="flex items-center gap-4 sm:gap-5 shrink-0">
          <button
            type="button"
            onClick={() => onPlayCard(story)}
            aria-pressed={isAudioActive}
            aria-label={isAudioActive ? copy.stopAudio : copy.playStory}
            title={isAudioActive ? copy.stopAudio : copy.playStory}
            className={
              isAudioActive
                ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
            }
          >
            <Headphones size={16} strokeWidth={isAudioActive ? 2 : 1.75} />
          </button>

          <button
            type="button"
            onClick={() => onTranslateCard(story)}
            disabled={isTranslating}
            aria-pressed={isHindiView}
            aria-label={isHindiView ? copy.showEnglish : copy.translateStory}
            title={isHindiView ? copy.showEnglish : copy.translateStory}
            className={
              isHindiView
                ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400 disabled:opacity-60'
                : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400 disabled:opacity-60'
            }
          >
            {isTranslating ? (
              <Spinner size="xs" label={copy.translating} />
            ) : (
              <Languages size={16} strokeWidth={isHindiView ? 2 : 1.75} />
            )}
          </button>

          <button
            type="button"
            onClick={() => onLike(story)}
            aria-pressed={vote === 'like'}
            aria-label={copy.like}
            title={copy.like}
            className={
              vote === 'like'
                ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
            }
          >
            <ThumbsUp
              size={16}
              strokeWidth={vote === 'like' ? 2 : 1.75}
              fill={vote === 'like' ? 'currentColor' : 'none'}
            />
            <span className="hidden sm:inline">{copy.like}</span>
          </button>

          <button
            type="button"
            onClick={() => onDislike(story)}
            aria-pressed={vote === 'dislike'}
            aria-label={copy.dislike}
            title={copy.dislike}
            className={
              vote === 'dislike'
                ? 'flex items-center gap-1.5 py-1 font-semibold text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-50 dark:focus-visible:outline-blue-400'
                : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
            }
          >
            <ThumbsDown
              size={16}
              strokeWidth={vote === 'dislike' ? 2 : 1.75}
              fill={vote === 'dislike' ? 'currentColor' : 'none'}
            />
            <span className="hidden sm:inline">{copy.dislike}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleSave(story)}
            aria-pressed={isSaved}
            aria-label={isSaved ? copy.saved : copy.save}
            title={isSaved ? copy.saved : copy.save}
            className={
              isSaved
                ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
            }
          >
            <Bookmark
              size={16}
              strokeWidth={isSaved ? 2 : 1.75}
              fill={isSaved ? 'currentColor' : 'none'}
            />
            <span className="hidden sm:inline">{isSaved ? copy.saved : copy.save}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

function NewsroomApp({
  lang,
  setLang,
}: {
  lang: Language;
  setLang: (next: Language) => void;
}) {
  const speech = useSpeech();
  const [stories, setStories] = useState<Story[]>([]);
  const [globalSignals, setGlobalSignals] = useState<CategorySignals>(EMPTY_SIGNALS);
  const [updatedAt, setUpdatedAt] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<ExtendedTab>('All');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [searchOpen, setSearchOpen] = useState(false);
  const [listenOpen, setListenOpen] = useState(false);
  const [listenCategory, setListenCategory] = useState<ListenCategory | null>(null);
  const [listenStartId, setListenStartId] = useState<string | null>(null);
  const [playToken, setPlayToken] = useState(0);
  const [activeAudioStoryId, setActiveAudioStoryId] = useState<string | null>(null);
  const [headerVisible, setHeaderVisible] = useState(true);
  const [cardLangOverrides, setCardLangOverrides] = useState<Record<string, Language>>({});
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');

  const [votes, setVotes] = useState<VotesMap>(() => loadVotes());
  const [savedStories, setSavedStories] = useState<StorySnapshot[]>(() => loadSavedStories());
  const [signals, setSignals] = useState<Record<string, SignalRecord>>(() => loadSignals());
  const [reads, setReads] = useState<Record<string, ReadSignalRecord>>(() => loadReads());
  const [readingMeta, setReadingMeta] = useState<ReadingMeta>(() => loadReadingMeta());
  const [keywords, setKeywords] = useState<string[]>(() => loadKeywords());
  const [keywordInput, setKeywordInput] = useState('');
  const [muted, setMuted] = useState<string[]>(() => loadMuted());
  const [mutedInput, setMutedInput] = useState('');
  const [digestOpen, setDigestOpen] = useState(false);
  const [digestQueue, setDigestQueue] = useState<Story[] | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const [srAnnouncement, setSrAnnouncement] = useState('');
  const [previousVisitAt] = useState<number>(() => loadPreviousVisitAt());
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(null);
  const [activityFilter, setActivityFilter] = useState<'saved' | 'liked' | 'disliked' | 'keywords' | 'muted'>('saved');
  const [orderedIds, setOrderedIds] = useState<string[]>([]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const lastScrollYRef = useRef(0);
  const savedScrollYRef = useRef(0);
  const pollAttemptsRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const deepLinkHandledRef = useRef(false);
  const attemptedTranslateRef = useRef<Set<string>>(new Set());
  const inFlightTranslateRef = useRef(false);
  const attemptedImagesRef = useRef<Set<string>>(new Set());
  const inFlightImagesRef = useRef(false);
  const [imageBatchTick, setImageBatchTick] = useState(0);
  const globalSignalsRef = useRef<CategorySignals>(EMPTY_SIGNALS);
  const votesRef = useRef<VotesMap>(votes);
  const savedStoriesRef = useRef<StorySnapshot[]>(savedStories);
  const signalsRef = useRef<Record<string, SignalRecord>>(signals);
  const readsRef = useRef<Record<string, ReadSignalRecord>>(reads);
  const readingMetaRef = useRef<ReadingMeta>(readingMeta);
  const keywordsRef = useRef<string[]>(keywords);
  const mutedRef = useRef<string[]>(muted);
  const updatedAtRef = useRef<string>(updatedAt);
  const storiesFingerprintRef = useRef<string>('');
  const listenQueueRef = useRef<Story[]>([]);
  const selectedStoryIdRef = useRef<string | null>(selectedStoryId);
  const digestOpenRef = useRef<boolean>(digestOpen);
  const articleHistoryPushedRef = useRef<boolean>(false);
  const digestHistoryPushedRef = useRef<boolean>(false);
  const tabButtonsRef = useRef<Record<string, HTMLButtonElement | null>>({});
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  globalSignalsRef.current = globalSignals;
  votesRef.current = votes;
  savedStoriesRef.current = savedStories;
  signalsRef.current = signals;
  readsRef.current = reads;
  readingMetaRef.current = readingMeta;
  keywordsRef.current = keywords;
  mutedRef.current = muted;
  updatedAtRef.current = updatedAt;
  selectedStoryIdRef.current = selectedStoryId;
  digestOpenRef.current = digestOpen;

  const announce = (msg: string) => {
    setSrAnnouncement('');
    window.requestAnimationFrame(() => setSrAnnouncement(msg));
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      markCurrentVisit();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, []);

  const copy = LABELS[lang];
  const savedIds = useMemo(() => new Set(savedStories.map((s) => s.id)), [savedStories]);

  const sendSignalToFirestore = (category: Category, action: SignalAction) => {
    void fetch('/api/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, action }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { globalSignals?: CategorySignals };
        if (data.globalSignals) {
          setGlobalSignals(data.globalSignals);
        }
      })
      .catch(() => {
        // Keep local preference updates even if offline.
      });
  };

  const handleLangChange = (next: Language) => {
    setLang(next);
    setCardLangOverrides({});
    try {
      window.localStorage.setItem('newsroom-lang', next);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  };

  const handleToggleGlobalLang = () => {
    handleLangChange(lang === 'hi' ? 'en' : 'hi');
  };

  const handleTranslateCard = async (story: Story) => {
    const currentDisplayLang: Language = cardLangOverrides[story.id] ?? lang;
    if (currentDisplayLang === 'hi' && !needsHindiTranslation(story)) {
      setCardLangOverrides((prev) => ({ ...prev, [story.id]: 'en' }));
      return;
    }

    if (!needsHindiTranslation(story)) {
      setCardLangOverrides((prev) => ({ ...prev, [story.id]: 'hi' }));
      return;
    }

    setTranslatingIds((prev) => {
      const next = new Set(prev);
      next.add(story.id);
      return next;
    });

    try {
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: [story.id],
          items: [
            {
              id: story.id,
              headline: story.headline,
              summaryEn: story.summaryEn,
            },
          ],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          translations?: Record<string, { headlineHi: string; summaryHi: string }>;
        };
        const item = data.translations?.[story.id];
        if (item && DEVANAGARI_RE.test(item.headlineHi)) {
          setStories((prev) =>
            prev.map((s) =>
              s.id === story.id
                ? {
                    ...s,
                    headlineHi: item.headlineHi || s.headlineHi,
                    summaryHi: item.summaryHi || s.summaryHi,
                  }
                : s,
            ),
          );
          setSavedStories((prev) => {
            if (!prev.some((s) => s.id === story.id)) return prev;
            const updated = prev.map((s) =>
              s.id === story.id
                ? {
                    ...s,
                    headlineHi: item.headlineHi || s.headlineHi,
                    summaryHi: item.summaryHi || s.summaryHi,
                  }
                : s,
            );
            saveSavedStories(updated);
            return updated;
          });
          setCardLangOverrides((prev) => ({ ...prev, [story.id]: 'hi' }));
        }
      }
    } catch {
      // Keep original story text if translation fails.
    } finally {
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        next.delete(story.id);
        return next;
      });
    }
  };

  const handlePlayCard = (story: Story) => {
    if (speech.activeStoryId === story.id && (speech.isPlaying || speech.isLoading)) {
      speech.stop();
      setActiveAudioStoryId(null);
      return;
    }
    const displayLang = cardLangOverrides[story.id] ?? lang;
    const storyItems = buildStorySpeechItems(
      {
        id: story.id,
        headline: getHeadline(story, displayLang),
        summary: getSummary(story, displayLang),
      },
      displayLang,
    );
    if (storyItems.length === 0) return;
    setListenOpen(true);
    setListenCategory(tab);
    setListenStartId(story.id);
    setHeaderVisible(true);
    speech.playQueue(storyItems, 0);
  };

  const recordSignal = (story: Story, weight: number | null) => {
    setSignals((prev) => {
      const next = { ...prev };
      if (weight === null) {
        delete next[story.id];
      } else {
        next[story.id] = {
          id: story.id,
          category: story.category,
          source: story.source,
          headline: story.headline,
          summaryEn: story.summaryEn,
          weight,
        };
      }
      saveSignals(next);
      return next;
    });
  };

  const recordReadIntent = (story: Story, intent: ReadIntent) => {
    const now = Date.now();
    const existing = readsRef.current[story.id];
    const finalIntent: ReadIntent =
      existing?.intent === 'original' || intent === 'original' ? 'original' : 'read';
    const nextReads: Record<string, ReadSignalRecord> = {
      ...readsRef.current,
      [story.id]: {
        id: story.id,
        source: story.source,
        headline: story.headline,
        summaryEn: story.summaryEn,
        intent: finalIntent,
        at: now,
        category: story.category,
      },
    };
    setReads(nextReads);
    saveReads(nextReads);
    readsRef.current = nextReads;

    const todayKey = toLocalDayKey(now);
    const prevMeta = readingMetaRef.current;
    const isNewStory = !existing;
    const hasToday = prevMeta.activeDays.includes(todayKey);
    const baselineCount = Math.max(prevMeta.lifetimeCount, Object.keys(readsRef.current).length);
    if (isNewStory || !hasToday || baselineCount > prevMeta.lifetimeCount) {
      const nextMeta: ReadingMeta = {
        activeDays: hasToday ? prevMeta.activeDays : [...prevMeta.activeDays, todayKey],
        lifetimeCount: isNewStory ? Math.max(baselineCount, prevMeta.lifetimeCount + 1) : baselineCount,
      };
      setReadingMeta(nextMeta);
      readingMetaRef.current = nextMeta;
      saveReadingMeta(nextMeta);
    }

    rerankTailAfterStory(story.id, votesRef.current, savedStoriesRef.current, signalsRef.current, nextReads);
  };

  const buildStoryUrl = (storyId: string | null): string => {
    const nextUrl = new URL(window.location.href);
    if (storyId) {
      nextUrl.searchParams.set('story', storyId);
    } else {
      nextUrl.searchParams.delete('story');
    }
    return nextUrl.toString();
  };

  const updateUrlStoryParam = (storyId: string | null) => {
    try {
      window.history.replaceState(null, '', buildStoryUrl(storyId));
    } catch {
      // Ignore history API restrictions.
    }
  };

  const handleOpenStory = (story: Story) => {
    savedScrollYRef.current = window.scrollY;
    setSelectedStoryId(story.id);
    setHeaderVisible(true);
    try {
      const nextUrl = buildStoryUrl(story.id);
      if (selectedStoryIdRef.current) {
        window.history.replaceState({ newsroomView: 'article', storyId: story.id }, '', nextUrl);
      } else {
        window.history.pushState({ newsroomView: 'article', storyId: story.id }, '', nextUrl);
        articleHistoryPushedRef.current = true;
      }
    } catch {
      updateUrlStoryParam(story.id);
    }
    recordReadIntent(story, 'read');
    window.scrollTo({ top: 0 });
  };

  const handleCloseDetail = () => {
    if (
      articleHistoryPushedRef.current &&
      typeof window !== 'undefined' &&
      window.history.state?.newsroomView === 'article'
    ) {
      window.history.back();
      return;
    }
    articleHistoryPushedRef.current = false;
    setSelectedStoryId(null);
    updateUrlStoryParam(null);
    const restoreY = savedScrollYRef.current;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: restoreY });
    });
  };

  const handleOpenDigest = () => {
    setDigestOpen(true);
    try {
      if (window.history.state?.newsroomView !== 'digest') {
        window.history.pushState({ newsroomView: 'digest' }, '', window.location.href);
        digestHistoryPushedRef.current = true;
      }
    } catch {
      digestHistoryPushedRef.current = false;
    }
  };

  const handleCloseDigest = () => {
    if (
      digestHistoryPushedRef.current &&
      typeof window !== 'undefined' &&
      window.history.state?.newsroomView === 'digest'
    ) {
      window.history.back();
      return;
    }
    digestHistoryPushedRef.current = false;
    setDigestOpen(false);
  };

  const handleOpenStoryFromDigest = (story: Story) => {
    savedScrollYRef.current = window.scrollY;
    setDigestOpen(false);
    setSelectedStoryId(story.id);
    setHeaderVisible(true);
    try {
      const nextUrl = buildStoryUrl(story.id);
      if (digestHistoryPushedRef.current && window.history.state?.newsroomView === 'digest') {
        window.history.replaceState({ newsroomView: 'article', storyId: story.id }, '', nextUrl);
        digestHistoryPushedRef.current = false;
        articleHistoryPushedRef.current = true;
      } else {
        window.history.pushState({ newsroomView: 'article', storyId: story.id }, '', nextUrl);
        articleHistoryPushedRef.current = true;
      }
    } catch {
      updateUrlStoryParam(story.id);
    }
    recordReadIntent(story, 'read');
    window.scrollTo({ top: 0 });
  };

  const handleOpenOriginal = (story: Story) => {
    recordReadIntent(story, 'original');
  };

  const handleImageFound = (storyId: string, imageUrl: string) => {
    if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return;
    setStories((prev) =>
      prev.map((s) => (s.id === storyId && !s.imageUrl ? { ...s, imageUrl } : s)),
    );
    setSavedStories((prev) => {
      if (!prev.some((s) => s.id === storyId && !s.imageUrl)) return prev;
      const updated = prev.map((s) =>
        s.id === storyId && !s.imageUrl ? { ...s, imageUrl } : s,
      );
      saveSavedStories(updated);
      return updated;
    });
  };

  const handleListenDigest = (topStories: Story[]) => {
    if (topStories.length === 0) return;
    setDigestQueue(topStories);
    setListenCategory('All');
    setListenStartId(topStories[0].id);
    setListenOpen(true);
    setPlayToken((prev) => prev + 1);
    setHeaderVisible(true);
    announce(copy.digest);
    handleCloseDigest();
  };

  const handleAddKeyword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parts = keywordInput
      .split(',')
      .map((part) => normalizeKeyword(part))
      .filter(Boolean);
    if (parts.length === 0) return;

    setKeywords((prev) => {
      const seen = new Set(prev.map((k) => k.toLowerCase()));
      const additions: string[] = [];
      for (const part of parts) {
        const lower = part.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        additions.push(part);
      }
      if (additions.length === 0) return prev;
      const next = [...additions, ...prev].slice(0, 50);
      keywordsRef.current = next;
      saveKeywords(next);
      return next;
    });
    setKeywordInput('');
    announce(copy.addKeyword);
  };

  const handleRemoveKeyword = (target: string) => {
    const targetLower = target.toLowerCase();
    setKeywords((prev) => {
      const next = prev.filter((k) => k.toLowerCase() !== targetLower);
      keywordsRef.current = next;
      saveKeywords(next);
      return next;
    });
  };

  const handleAddMuted = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parts = mutedInput
      .split(',')
      .map((part) => normalizeKeyword(part))
      .filter(Boolean);
    if (parts.length === 0) return;

    setMuted((prev) => {
      const seen = new Set(prev.map((k) => k.toLowerCase()));
      const additions: string[] = [];
      for (const part of parts) {
        const lower = part.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        additions.push(part);
      }
      if (additions.length === 0) return prev;
      const next = [...additions, ...prev].slice(0, 60);
      mutedRef.current = next;
      saveMuted(next);
      return next;
    });
    setMutedInput('');
    announce(copy.activityTabs.muted);
  };

  const handleRemoveMuted = (target: string) => {
    const targetLower = target.toLowerCase();
    setMuted((prev) => {
      const next = prev.filter((k) => k.toLowerCase() !== targetLower);
      mutedRef.current = next;
      saveMuted(next);
      return next;
    });
  };

  const rerankTailAfterStory = (
    clickedStoryId: string,
    nextVotes: VotesMap,
    nextSaved: StorySnapshot[],
    nextSignals: Record<string, SignalRecord>,
    nextReads: Record<string, ReadSignalRecord> = readsRef.current,
  ) => {
    if (tab === 'Saved') return;
    const isSearching = query.trim().length > 0;
    const nextProfile = buildPreferenceProfile(
      nextVotes,
      nextSaved,
      nextSignals,
      storiesById,
      nextReads,
      keywordsRef.current,
    );

    setOrderedIds((prevIds) => {
      const idx = prevIds.indexOf(clickedStoryId);
      if (idx === -1) return prevIds;
      // Keep the clicked story and the next 5 stories completely frozen so nothing jumps or disappears.
      const freezeEnd = Math.min(prevIds.length, idx + 1 + 5);
      const head = prevIds.slice(0, freezeEnd);
      const tail = prevIds.slice(freezeEnd);
      if (tail.length <= 1) return prevIds;

      const tailScored = tail
        .map((id) => {
          const s = storiesById.get(id);
          if (!s) return null;
          return {
            id,
            score: scoreStory(s, nextProfile, globalSignalsRef.current),
          };
        })
        .filter((entry): entry is { id: string; score: number } => entry !== null);

      let eligible = tailScored;
      if (!isSearching && nextProfile.hasSignals) {
        const filteredTail = tailScored.filter(
          (entry) => nextVotes[entry.id] !== 'dislike' && entry.score > -3.5,
        );
        if (filteredTail.length >= 10) {
          eligible = filteredTail;
        }
      }

      eligible.sort((a, b) => b.score - a.score);
      return [...head, ...eligible.map((entry) => entry.id)];
    });
  };

  const handleLike = (story: Story) => {
    const current = votesRef.current[story.id];
    const nextVotes = { ...votesRef.current };
    const nextSignals = { ...signalsRef.current };

    if (current === 'like') {
      delete nextVotes[story.id];
      delete nextSignals[story.id];
      sendSignalToFirestore(story.category, 'unlike');
    } else {
      if (current === 'dislike') {
        sendSignalToFirestore(story.category, 'undislike');
      }
      nextVotes[story.id] = 'like';
      nextSignals[story.id] = {
        id: story.id,
        category: story.category,
        source: story.source,
        headline: story.headline,
        summaryEn: story.summaryEn,
        weight: 1,
        url: story.url,
        publishedAt: story.publishedAt,
        headlineHi: story.headlineHi,
        summaryHi: story.summaryHi,
        ...(story.imageUrl ? { imageUrl: story.imageUrl } : {}),
        updatedAt: Date.now(),
      };
      sendSignalToFirestore(story.category, 'like');
    }

    setVotes(nextVotes);
    saveVotes(nextVotes);
    setSignals(nextSignals);
    saveSignals(nextSignals);
    rerankTailAfterStory(story.id, nextVotes, savedStoriesRef.current, nextSignals);
  };

  const handleDislike = (story: Story) => {
    const current = votesRef.current[story.id];
    const nextVotes = { ...votesRef.current };
    const nextSignals = { ...signalsRef.current };

    if (current === 'dislike') {
      delete nextVotes[story.id];
      delete nextSignals[story.id];
      sendSignalToFirestore(story.category, 'undislike');
    } else {
      if (current === 'like') {
        sendSignalToFirestore(story.category, 'unlike');
      }
      nextVotes[story.id] = 'dislike';
      nextSignals[story.id] = {
        id: story.id,
        category: story.category,
        source: story.source,
        headline: story.headline,
        summaryEn: story.summaryEn,
        weight: -1,
        url: story.url,
        publishedAt: story.publishedAt,
        headlineHi: story.headlineHi,
        summaryHi: story.summaryHi,
        ...(story.imageUrl ? { imageUrl: story.imageUrl } : {}),
        updatedAt: Date.now(),
      };
      sendSignalToFirestore(story.category, 'dislike');
    }

    setVotes(nextVotes);
    saveVotes(nextVotes);
    setSignals(nextSignals);
    saveSignals(nextSignals);
    rerankTailAfterStory(story.id, nextVotes, savedStoriesRef.current, nextSignals);
  };

  const handleToggleSave = (story: Story) => {
    const exists = savedStoriesRef.current.some((s) => s.id === story.id);
    const nextSaved = exists
      ? savedStoriesRef.current.filter((s) => s.id !== story.id)
      : [
          {
            id: story.id,
            headline: story.headline,
            headlineHi: story.headlineHi,
            summaryEn: story.summaryEn,
            summaryHi: story.summaryHi,
            source: story.source,
            url: story.url,
            publishedAt: story.publishedAt,
            category: story.category,
            ...(story.imageUrl ? { imageUrl: story.imageUrl } : {}),
            savedAt: Date.now(),
          },
          ...savedStoriesRef.current,
        ];

    setSavedStories(nextSaved);
    saveSavedStories(nextSaved);
    sendSignalToFirestore(story.category, exists ? 'unsave' : 'save');
    rerankTailAfterStory(story.id, votesRef.current, nextSaved, signalsRef.current);
  };

  const toggleSearch = () => {
    setSearchOpen((prev) => {
      if (prev) setQuery('');
      return !prev;
    });
  };

  const toggleListen = () => {
    setListenOpen((prev) => {
      if (prev) {
        speech.stop();
        setListenCategory(null);
        setListenStartId(null);
        setActiveAudioStoryId(null);
        return false;
      }
      // Always ask which category first when opening Listen from header (do not auto-generate audio).
      setListenCategory(null);
      setListenStartId(null);
      setHeaderVisible(true);
      return true;
    });
  };

  useEffect(() => {
    lastScrollYRef.current = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const delta = y - lastScrollYRef.current;
      if (y <= 56 || searchOpen || listenOpen) {
        setHeaderVisible(true);
      } else if (delta > 10) {
        setHeaderVisible(false);
      } else if (delta < -6) {
        setHeaderVisible(true);
      }
      lastScrollYRef.current = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [searchOpen, listenOpen]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [tab, query]);

  // Keep the active category tab scrolled into view on mobile (e.g., after swiping).
  useEffect(() => {
    if (selectedStoryId) return;
    const btn = tabButtonsRef.current[tab];
    if (btn) {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [tab, selectedStoryId]);

  // Handle mobile hardware Back button so Back closes open modals/articles instead of exiting the site.
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const state = e.state as { newsroomView?: string; storyId?: string } | null;

      if (state?.newsroomView === 'share') {
        return;
      }

      if (state?.newsroomView === 'digest') {
        setDigestOpen(true);
        return;
      }

      if (digestOpenRef.current) {
        digestHistoryPushedRef.current = false;
        setDigestOpen(false);
        return;
      }

      const urlStoryId = (() => {
        try {
          return new URLSearchParams(window.location.search).get('story');
        } catch {
          return null;
        }
      })();
      const targetStoryId = state?.newsroomView === 'article' ? state.storyId ?? urlStoryId : urlStoryId;

      if (targetStoryId) {
        setSelectedStoryId(targetStoryId);
        return;
      }

      if (selectedStoryIdRef.current) {
        articleHistoryPushedRef.current = false;
        setSelectedStoryId(null);
        const restoreY = savedScrollYRef.current;
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: restoreY });
        });
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleMainTouchStart = (e: TouchEvent<HTMLElement>) => {
    if (selectedStoryId || digestOpen || searchOpen) {
      touchStartRef.current = null;
      return;
    }
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest('nav, [role="tablist"], [role="region"], input, textarea, select, [data-no-swipe="true"]')) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
  };

  const handleMainTouchEnd = (e: TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || selectedStoryId || digestOpen || searchOpen) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const dt = Date.now() - start.time;
    if (dt > 650 || Math.abs(dx) < 65 || Math.abs(dx) <= Math.abs(dy) * 1.6) return;

    const currentIdx = TABS.indexOf(tab);
    if (currentIdx === -1) return;
    const nextIdx = dx < 0 ? currentIdx + 1 : currentIdx - 1;
    if (nextIdx < 0 || nextIdx >= TABS.length) return;

    const nextTab = TABS[nextIdx];
    setTab(nextTab);
    setHeaderVisible(true);
    announce(copy.tabs[nextTab]);
    if (window.scrollY > 180) {
      window.scrollTo({ top: 0 });
    }
  };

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
      if (data.globalSignals) {
        setGlobalSignals(data.globalSignals);
      }
      setUpdatedAt(data.updatedAt || '');
      setRefreshing(Boolean(data.refreshing));
      setError(false);
      setLoading(false);

      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }

      if (data.refreshing && pollAttemptsRef.current < 24) {
        pollAttemptsRef.current += 1;
        pollTimerRef.current = window.setTimeout(() => {
          pollTimerRef.current = null;
          void fetchFromServer(true);
        }, 2500);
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

    const ONE_HOUR_MS = 60 * 60 * 1000;
    const maybeRefreshIfStale = () => {
      if (pollTimerRef.current !== null) return;
      const ts = updatedAtRef.current ? Date.parse(updatedAtRef.current) : 0;
      if (!ts || Number.isNaN(ts) || Date.now() - ts >= ONE_HOUR_MS) {
        void fetchFromServer(true);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        maybeRefreshIfStale();
      }
    };

    window.addEventListener('focus', maybeRefreshIfStale);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const intervalId = window.setInterval(maybeRefreshIfStale, 5 * 60 * 1000);

    return () => {
      window.removeEventListener('focus', maybeRefreshIfStale);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(intervalId);
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const storiesById = useMemo(() => new Map(stories.map((s) => [s.id, s])), [stories]);

  const savedById = useMemo(() => {
    const map = new Map<string, Story>();
    for (const snap of savedStories) {
      map.set(snap.id, {
        id: snap.id,
        headline: snap.headline,
        headlineHi: snap.headlineHi,
        summaryEn: snap.summaryEn,
        summaryHi: snap.summaryHi,
        source: snap.source,
        url: snap.url,
        publishedAt: snap.publishedAt,
        category: snap.category,
        ...(snap.imageUrl ? { imageUrl: snap.imageUrl } : {}),
      });
    }
    return map;
  }, [savedStories]);

  const rankListWithProfile = (
    list: Story[],
    applyHideDisliked: boolean,
    activeVotes: VotesMap,
    activeSaved: StorySnapshot[],
    activeSignals: Record<string, SignalRecord>,
  ): Story[] => {
    const activeProfile = buildPreferenceProfile(
      activeVotes,
      activeSaved,
      activeSignals,
      storiesById,
      readsRef.current,
      keywordsRef.current,
    );
    const activeMuted = mutedRef.current;
    const unmuted = applyHideDisliked ? list.filter((s) => !isStoryMuted(s, activeMuted)) : list;
    const base = applyHideDisliked ? unmuted.filter((s) => activeVotes[s.id] !== 'dislike') : unmuted;
    const scored = base.map((story) => ({
      story,
      score: scoreStory(story, activeProfile, globalSignalsRef.current),
    }));

    let eligible = scored;
    if (activeProfile.hasSignals && applyHideDisliked) {
      const nonDislikedTypes = scored.filter((entry) => entry.score > -3.5);
      if (nonDislikedTypes.length >= 12) {
        eligible = nonDislikedTypes;
      }
    }

    eligible.sort((a, b) => b.score - a.score);
    return eligible.map((entry) => entry.story);
  };

  // Recompute full display order ONLY on initial load, tab change, search change, keyword/muted change, or new feed edition.
  // Never re-sort already-visible stories in place when voting or saving!
  const followedKeywordsKey = keywords.map((k) => k.toLowerCase()).join('|');
  const mutedKey = muted.map((m) => m.toLowerCase()).join('|');
  const editionKey = `${tab}|${activityFilter}|${query.trim().toLowerCase()}|${followedKeywordsKey}|${mutedKey}|${updatedAt}|${stories.length}|${stories[0]?.id ?? ''}`;
  useEffect(() => {
    if (tab === 'Saved') {
      if (activityFilter === 'keywords' || activityFilter === 'muted') {
        setOrderedIds([]);
        storiesFingerprintRef.current = editionKey;
        return;
      }
      const normalizedQuery = query.trim().toLowerCase();
      let sourceList: Story[] = [];

      if (activityFilter === 'saved') {
        sourceList = savedStoriesRef.current.map((snap) => ({
          id: snap.id,
          headline: snap.headline,
          headlineHi: snap.headlineHi,
          summaryEn: snap.summaryEn,
          summaryHi: snap.summaryHi,
          source: snap.source,
          url: snap.url,
          publishedAt: snap.publishedAt,
          category: snap.category,
          ...(snap.imageUrl ? { imageUrl: snap.imageUrl } : {}),
        }));
      } else {
        const targetVote = activityFilter === 'liked' ? 'like' : 'dislike';
        const matchedEntries = Object.entries(votesRef.current).filter(([, v]) => v === targetVote);
        const built: { story: Story; at: number }[] = [];
        for (const [id] of matchedEntries) {
          const live = storiesById.get(id) ?? savedById.get(id);
          const sig = signalsRef.current[id];
          if (live) {
            built.push({ story: live, at: sig?.updatedAt ?? (Date.parse(live.publishedAt) || 0) });
          } else if (sig) {
            built.push({
              story: {
                id: sig.id,
                headline: sig.headline,
                headlineHi: sig.headlineHi ?? '',
                summaryEn: sig.summaryEn,
                summaryHi: sig.summaryHi ?? '',
                source: sig.source,
                url: sig.url ?? '',
                publishedAt: sig.publishedAt ?? '',
                category: sig.category,
                ...(sig.imageUrl ? { imageUrl: sig.imageUrl } : {}),
              },
              at: sig.updatedAt ?? 0,
            });
          }
        }
        built.sort((a, b) => b.at - a.at);
        sourceList = built.map((entry) => entry.story);
      }

      const matched = normalizedQuery
        ? sourceList.filter(
            (story) =>
              story.headline.toLowerCase().includes(normalizedQuery) ||
              story.headlineHi.toLowerCase().includes(normalizedQuery) ||
              story.summaryEn.toLowerCase().includes(normalizedQuery) ||
              story.summaryHi.toLowerCase().includes(normalizedQuery) ||
              story.source.toLowerCase().includes(normalizedQuery) ||
              story.category.toLowerCase().includes(normalizedQuery) ||
              LABELS.hi.categories[story.category].toLowerCase().includes(normalizedQuery),
          )
        : sourceList;
      setOrderedIds(matched.map((s) => s.id));
      storiesFingerprintRef.current = editionKey;
      return;
    }

    if (stories.length === 0) return;

    const normalizedQuery = query.trim().toLowerCase();
    const baseFiltered = stories.filter((story) => {
      if (tab !== 'All' && story.category !== tab) return false;
      if (!normalizedQuery) return true;
      return (
        story.headline.toLowerCase().includes(normalizedQuery) ||
        story.headlineHi.toLowerCase().includes(normalizedQuery) ||
        story.summaryEn.toLowerCase().includes(normalizedQuery) ||
        story.summaryHi.toLowerCase().includes(normalizedQuery) ||
        story.source.toLowerCase().includes(normalizedQuery) ||
        story.category.toLowerCase().includes(normalizedQuery) ||
        LABELS.hi.categories[story.category].toLowerCase().includes(normalizedQuery)
      );
    });

    const ranked = rankListWithProfile(
      baseFiltered,
      !normalizedQuery,
      votesRef.current,
      savedStoriesRef.current,
      signalsRef.current,
    );
    setOrderedIds(ranked.map((s) => s.id));
    storiesFingerprintRef.current = editionKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editionKey]);

  const activityById = useMemo(() => {
    const map = new Map<string, Story>();
    for (const sig of Object.values(signals)) {
      map.set(sig.id, {
        id: sig.id,
        headline: sig.headline,
        headlineHi: sig.headlineHi ?? '',
        summaryEn: sig.summaryEn,
        summaryHi: sig.summaryHi ?? '',
        source: sig.source,
        url: sig.url ?? '',
        publishedAt: sig.publishedAt ?? '',
        category: sig.category,
        ...(sig.imageUrl ? { imageUrl: sig.imageUrl } : {}),
      });
    }
    for (const [id, st] of savedById) {
      map.set(id, st);
    }
    for (const [id, st] of storiesById) {
      map.set(id, st);
    }
    return map;
  }, [signals, savedById, storiesById]);

  const readingStats = useMemo(
    () => computeReadingStats(reads, activityById, readingMeta, lang),
    [reads, activityById, readingMeta, lang],
  );

  const filteredStories = useMemo(() => {
    if (tab === 'Saved') {
      return orderedIds
        .map((id) => activityById.get(id))
        .filter((s): s is Story => {
          if (!s) return false;
          if (activityFilter === 'saved') return savedIds.has(s.id);
          if (activityFilter === 'liked') return votes[s.id] === 'like';
          return votes[s.id] === 'dislike';
        });
    }
    return orderedIds
      .map((id) => storiesById.get(id))
      .filter((s): s is Story => Boolean(s));
  }, [orderedIds, tab, activityFilter, activityById, savedIds, votes, storiesById]);

  // Support opening shared /?story=<id> deep links once stories are loaded.
  useEffect(() => {
    if (deepLinkHandledRef.current || stories.length === 0) return;
    deepLinkHandledRef.current = true;
    try {
      const storyParam = new URLSearchParams(window.location.search).get('story');
      if (storyParam && activityById.has(storyParam)) {
        setSelectedStoryId(storyParam);
      }
    } catch {
      // Ignore URL parsing errors.
    }
  }, [stories.length, activityById]);

  // Clear custom Top 5 digest queue when the audio bar closes or switches category.
  useEffect(() => {
    if (!listenOpen) {
      setDigestQueue(null);
    }
  }, [listenOpen]);

  const listenQueue = useMemo(() => {
    if (digestQueue && digestQueue.length > 0 && listenOpen) {
      listenQueueRef.current = digestQueue;
      return digestQueue;
    }
    if (!listenCategory) {
      listenQueueRef.current = [];
      return [];
    }
    if (listenCategory === tab && filteredStories.length > 0 && listenStartId) {
      listenQueueRef.current = filteredStories;
      return filteredStories;
    }
    if (listenCategory === 'Saved') {
      const list = savedStoriesRef.current.map((snap) => ({
        id: snap.id,
        headline: snap.headline,
        headlineHi: snap.headlineHi,
        summaryEn: snap.summaryEn,
        summaryHi: snap.summaryHi,
        source: snap.source,
        url: snap.url,
        publishedAt: snap.publishedAt,
        category: snap.category,
      }));
      listenQueueRef.current = list;
      return list;
    }
    const base =
      listenCategory === 'All'
        ? stories
        : stories.filter((story) => story.category === listenCategory);
    const ranked = rankListWithProfile(
      base,
      true,
      votesRef.current,
      savedStoriesRef.current,
      signalsRef.current,
    );
    listenQueueRef.current = ranked;
    return ranked;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenCategory, stories.length, listenStartId, tab, digestQueue, listenOpen]);

  // Cluster duplicate coverage of the same event on feed tabs (leave Activity lists unclustered).
  const clusteredStories = useMemo(() => {
    if (tab === 'Saved') {
      return filteredStories.map((primary) => ({ primary, related: [] as Story[] }));
    }
    return clusterStories(filteredStories);
  }, [filteredStories, tab]);

  const visibleClusters = useMemo(
    () => clusteredStories.slice(0, visibleCount),
    [clusteredStories, visibleCount],
  );

  const visibleStories = useMemo(
    () => visibleClusters.map((c) => c.primary),
    [visibleClusters],
  );

  const digestCandidates = useMemo(
    () =>
      rankListWithProfile(
        stories,
        true,
        votes,
        savedStories,
        signals,
      ).slice(0, 5),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stories, votes, savedStories, signals, keywords, muted],
  );

  // Reset keyboard focus index when switching tabs or searching.
  useEffect(() => {
    setFocusedIndex(-1);
  }, [tab, query, activityFilter]);

  // Desktop keyboard shortcuts: j/k navigate, Enter open, s save, l like, d dislike, / search.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (selectedStoryId || digestOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        setSearchOpen(true);
        setHeaderVisible(true);
        return;
      }
      if (visibleStories.length === 0) return;

      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = Math.min(visibleStories.length - 1, prev + 1);
          const id = visibleStories[next]?.id;
          if (id) {
            document.querySelector(`[data-story-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
          }
          return next;
        });
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = Math.max(0, prev <= 0 ? 0 : prev - 1);
          const id = visibleStories[next]?.id;
          if (id) {
            document.querySelector(`[data-story-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
          }
          return next;
        });
      } else if (e.key === 'Enter' && focusedIndex >= 0 && visibleStories[focusedIndex]) {
        e.preventDefault();
        handleOpenStory(visibleStories[focusedIndex]);
      } else if ((e.key === 's' || e.key === 'S') && focusedIndex >= 0 && visibleStories[focusedIndex]) {
        e.preventDefault();
        handleToggleSave(visibleStories[focusedIndex]);
        announce(copy.saved);
      } else if ((e.key === 'l' || e.key === 'L') && focusedIndex >= 0 && visibleStories[focusedIndex]) {
        e.preventDefault();
        handleLike(visibleStories[focusedIndex]);
        announce(copy.like);
      } else if ((e.key === 'd' || e.key === 'D') && focusedIndex >= 0 && visibleStories[focusedIndex]) {
        e.preventDefault();
        handleDislike(visibleStories[focusedIndex]);
        announce(copy.dislike);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleStories, focusedIndex, selectedStoryId, digestOpen, copy.saved, copy.like, copy.dislike]);

  const hasMore = visibleClusters.length < clusteredStories.length;

  // Show a subtle "New since your last visit" divider only when returning after >= 10 min.
  const showLastVisitDividerAfterIdx = useMemo(() => {
    if (tab === 'Saved' || query.trim().length > 0 || previousVisitAt <= 0) return -1;
    if (Date.now() - previousVisitAt < 10 * 60 * 1000) return -1;
    let lastNewIdx = -1;
    for (let i = 0; i < visibleClusters.length; i += 1) {
      const ms = Date.parse(visibleClusters[i].primary.publishedAt) || 0;
      if (ms > previousVisitAt) {
        lastNewIdx = i;
      }
    }
    if (lastNewIdx === -1 || lastNewIdx >= visibleClusters.length - 1) return -1;
    return lastNewIdx;
  }, [tab, query, previousVisitAt, visibleClusters]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || loading) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => prev + PAGE_SIZE);
        }
      },
      { rootMargin: '500px 0px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loading, visibleStories.length]);

  useEffect(() => {
    if (lang !== 'hi' || loading || inFlightTranslateRef.current) return;

    const seenCandidateIds = new Set<string>();
    const candidatePool: Story[] = [];
    for (const story of [...visibleStories, ...digestCandidates]) {
      if (seenCandidateIds.has(story.id)) continue;
      seenCandidateIds.add(story.id);
      candidatePool.push(story);
    }

    const missingStories = candidatePool
      .filter(
        (story) =>
          needsHindiTranslation(story) &&
          !attemptedTranslateRef.current.has(story.id),
      )
      .slice(0, 30);

    if (missingStories.length === 0) return;

    const missingIds = missingStories.map((story) => story.id);
    for (const id of missingIds) {
      attemptedTranslateRef.current.add(id);
    }

    let cancelled = false;
    inFlightTranslateRef.current = true;
    setTranslating(true);

    fetch('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: missingIds,
        items: missingStories.map((s) => ({
          id: s.id,
          headline: s.headline,
          summaryEn: s.summaryEn,
        })),
      }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as {
          translations?: Record<string, { headlineHi: string; summaryHi: string }>;
        };
      })
      .then((data) => {
        const translations = data.translations ?? {};
        for (const id of missingIds) {
          const translatedHeadline = translations[id]?.headlineHi ?? '';
          if (!DEVANAGARI_RE.test(translatedHeadline)) {
            attemptedTranslateRef.current.delete(id);
          }
        }
        if (Object.keys(translations).length === 0) return;
        setStories((prev) =>
          prev.map((story) => {
            const t = translations[story.id];
            if (!t) return story;
            return {
              ...story,
              headlineHi: t.headlineHi || story.headlineHi,
              summaryHi: t.summaryHi || story.summaryHi,
            };
          }),
        );
        setSavedStories((prev) => {
          let changed = false;
          const updated = prev.map((snap) => {
            const t = translations[snap.id];
            if (!t) return snap;
            changed = true;
            return {
              ...snap,
              headlineHi: t.headlineHi || snap.headlineHi,
              summaryHi: t.summaryHi || snap.summaryHi,
            };
          });
          if (changed) saveSavedStories(updated);
          return changed ? updated : prev;
        });
      })
      .catch(() => {
        for (const id of missingIds) {
          attemptedTranslateRef.current.delete(id);
        }
      })
      .finally(() => {
        inFlightTranslateRef.current = false;
        if (!cancelled) {
          setTranslating(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [lang, loading, visibleStories, digestCandidates]);

  // Lazily fetch real og:image publisher photos for visible stories that didn't include RSS images.
  useEffect(() => {
    if (loading || inFlightImagesRef.current || selectedStoryId) return;

    const missingIds: string[] = [];
    const seen = new Set<string>();
    for (const story of [...visibleStories, ...digestCandidates]) {
      if (missingIds.length >= 10) break;
      if (seen.has(story.id) || story.imageUrl || attemptedImagesRef.current.has(story.id)) continue;
      if (story.url && story.url.includes('news.google.com')) continue;
      seen.add(story.id);
      missingIds.push(story.id);
    }

    if (missingIds.length === 0) return;

    for (const id of missingIds) {
      attemptedImagesRef.current.add(id);
    }
    inFlightImagesRef.current = true;
    let cancelled = false;

    fetch('/api/images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: missingIds }),
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { images?: Record<string, string> };
      })
      .then((data) => {
        const images = data?.images ?? {};
        if (Object.keys(images).length === 0) return;
        setStories((prev) =>
          prev.map((story) =>
            !story.imageUrl && images[story.id] ? { ...story, imageUrl: images[story.id] } : story,
          ),
        );
        setSavedStories((prev) => {
          let changed = false;
          const updated = prev.map((snap) => {
            if (!snap.imageUrl && images[snap.id]) {
              changed = true;
              return { ...snap, imageUrl: images[snap.id] };
            }
            return snap;
          });
          if (changed) saveSavedStories(updated);
          return changed ? updated : prev;
        });
      })
      .catch(() => {
        // Leave attempted IDs marked so we don't spam failing fetches.
      })
      .finally(() => {
        inFlightImagesRef.current = false;
        if (!cancelled) {
          setImageBatchTick((prev) => prev + 1);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [loading, selectedStoryId, visibleStories, digestCandidates, imageBatchTick]);

  const formattedUpdated = updatedAt ? formatUpdatedTime(updatedAt, lang) : '';

  const showBusySpinner = refreshing || translating;
  const statusLine =
    tab === 'Saved'
      ? ''
      : formattedUpdated
        ? `${copy.updated} ${formattedUpdated} · ${filteredStories.length} ${copy.stories}`
        : '';

  return (
    <div className="min-h-screen bg-white text-neutral-950 dark:bg-[#0a0a0a] dark:text-neutral-50">
      <div className="mx-auto max-w-4xl px-5 pb-10 sm:px-8 sm:pb-14">
        <div
          className={
            headerVisible
              ? 'sticky top-0 z-30 -mx-5 bg-white px-5 pt-6 dark:bg-[#0a0a0a] sm:-mx-8 sm:px-8 sm:pt-8'
              : 'sticky top-0 z-30 -mx-5 -translate-y-full pointer-events-none bg-white px-5 pt-6 dark:bg-[#0a0a0a] sm:-mx-8 sm:px-8 sm:pt-8'
          }
        >
          <header className="border-b border-neutral-200 pb-5 dark:border-neutral-800">
            <div className="flex items-center justify-between gap-4">
              <h1 className="text-4xl font-bold leading-none tracking-tight whitespace-nowrap shrink-0 sm:text-5xl">
                Newsroom
              </h1>

              <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={handleOpenDigest}
                  aria-label={copy.digest}
                  title={copy.digest}
                  className="flex h-9 w-9 items-center justify-center text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
                >
                  <ListOrdered size={20} strokeWidth={1.75} />
                </button>

                <PWAInstallButton lang={lang} />

                <button
                  type="button"
                  onClick={handleToggleGlobalLang}
                  aria-pressed={lang === 'hi'}
                  aria-label={copy.switchLang}
                  title={copy.switchLang}
                  className={
                    lang === 'hi'
                      ? 'flex h-9 w-9 items-center justify-center text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                      : 'flex h-9 w-9 items-center justify-center text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400'
                  }
                >
                  <Languages size={20} strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={toggleListen}
                  aria-expanded={listenOpen}
                  aria-label={copy.listen}
                  title={copy.listen}
                  className={
                    listenOpen
                      ? 'flex h-9 w-9 items-center justify-center text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                      : 'flex h-9 w-9 items-center justify-center text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400'
                  }
                >
                  <Headphones size={20} strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={toggleSearch}
                  aria-expanded={searchOpen}
                  aria-label={searchOpen ? copy.closeSearch : copy.openSearch}
                  title={searchOpen ? copy.closeSearch : copy.openSearch}
                  className={
                    searchOpen
                      ? 'flex h-9 w-9 items-center justify-center text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                      : 'flex h-9 w-9 items-center justify-center text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400'
                  }
                >
                  {searchOpen ? <X size={20} strokeWidth={1.75} /> : <Search size={20} strokeWidth={1.75} />}
                </button>
              </div>
            </div>

            {(showBusySpinner || statusLine) && (
              <div className="mt-3 flex min-h-4 items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                {showBusySpinner ? <Spinner size="xs" label={refreshing ? copy.updating : copy.translating} /> : null}
                {!showBusySpinner && statusLine ? <span>{statusLine}</span> : null}
              </div>
            )}

            {searchOpen && (
              <div className="relative mt-4">
                <input
                  ref={searchInputRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setQuery('');
                      setSearchOpen(false);
                    }
                  }}
                  placeholder={copy.searchPlaceholder}
                  aria-label={copy.searchPlaceholder}
                  className="w-full border-b border-neutral-300 bg-transparent py-2 pr-16 text-base text-neutral-950 placeholder:text-neutral-400 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus:border-blue-400"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-0 top-2 text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {copy.clearSearch}
                  </button>
                )}
              </div>
            )}
          </header>

          <AudioBar
            lang={lang}
            listenOpen={listenOpen}
            listenCategory={listenCategory}
            queue={listenQueue}
            hasSaved={savedStories.length > 0}
            tabLabels={copy.tabs}
            votes={votes}
            savedIds={savedIds}
            startStoryId={listenStartId}
            playToken={playToken}
            onActiveStoryChange={setActiveAudioStoryId}
            onLike={handleLike}
            onDislike={handleDislike}
            onToggleSave={handleToggleSave}
            onSelectCategory={(cat) => {
              setListenStartId(null);
              setListenCategory(cat);
              setPlayToken((prev) => prev + 1);
            }}
            onChangeCategory={() => {
              setListenStartId(null);
              setListenCategory(null);
            }}
            onClose={() => {
              speech.stop();
              setListenOpen(false);
              setListenCategory(null);
              setListenStartId(null);
              setActiveAudioStoryId(null);
            }}
          />

          {!selectedStoryId && (
            <>
              <BreakingTicker
                stories={stories}
                mutedTerms={muted}
                lang={lang}
                onOpenStory={handleOpenStory}
              />
              <nav
                aria-label={lang === 'hi' ? 'श्रेणियाँ' : 'Categories'}
                className="no-scrollbar flex items-center gap-6 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800"
              >
              {TABS.map((item) => {
                const active = tab === item;
                return (
                  <button
                    key={item}
                    ref={(el) => {
                      tabButtonsRef.current[item] = el;
                    }}
                    type="button"
                    onClick={() => {
                      setTab(item);
                      if (selectedStoryId) {
                        articleHistoryPushedRef.current = false;
                        setSelectedStoryId(null);
                        updateUrlStoryParam(null);
                      }
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={
                      active
                        ? 'border-b-2 border-blue-700 py-3.5 text-sm font-semibold whitespace-nowrap shrink-0 text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-blue-400 dark:text-neutral-50 dark:focus-visible:outline-blue-400'
                        : 'border-b-2 border-transparent py-3.5 text-sm font-normal whitespace-nowrap shrink-0 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                    }
                  >
                    {copy.tabs[item]}
                  </button>
                );
              })}
              </nav>
            </>
          )}
          <OfflineBanner lang={lang} />
        </div>

        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {srAnnouncement}
        </div>

        <main onTouchStart={handleMainTouchStart} onTouchEnd={handleMainTouchEnd}>
          {selectedStoryId && activityById.get(selectedStoryId) ? (
            (() => {
              const activeStory = activityById.get(selectedStoryId)!;
              return (
                <ArticleDetail
                  story={activeStory}
                  uiLang={lang}
                  displayLang={cardLangOverrides[activeStory.id] ?? lang}
                  categoryLabel={copy.categories[activeStory.category]}
                  categoryLabels={copy.categories}
                  vote={votes[activeStory.id]}
                  isSaved={savedIds.has(activeStory.id)}
                  isTranslatingCard={translatingIds.has(activeStory.id)}
                  isAudioActive={activeAudioStoryId === activeStory.id}
                  onBack={handleCloseDetail}
                  onLike={handleLike}
                  onDislike={handleDislike}
                  onToggleSave={handleToggleSave}
                  onTranslateCard={handleTranslateCard}
                  onPlayCard={handlePlayCard}
                  onOpenOriginal={handleOpenOriginal}
                  onImageFound={handleImageFound}
                />
              );
            })()
          ) : loading ? (
            <div className="flex justify-center py-20">
              <Spinner size="md" label={copy.loading} />
            </div>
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
          ) : (
            <>
              {tab === 'Saved' && (
                <>
                  <ReadingStatsCard
                    stats={readingStats}
                    lang={lang}
                    categoryLabels={copy.categories}
                  />
                  <div
                    role="tablist"
                    aria-label={copy.tabs.Saved}
                    className="flex items-center gap-6 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  >
                    {(['saved', 'liked', 'disliked', 'keywords', 'muted'] as const).map((key) => {
                      const active = activityFilter === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setActivityFilter(key)}
                          className={
                            active
                              ? 'shrink-0 whitespace-nowrap border-b-2 border-neutral-950 py-3 text-sm font-semibold text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-50 dark:text-neutral-50 dark:focus-visible:outline-blue-400'
                              : 'shrink-0 whitespace-nowrap border-b-2 border-transparent py-3 text-sm text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                          }
                        >
                          {copy.activityTabs[key]}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {tab === 'Saved' && activityFilter === 'keywords' ? (
                <section className="py-6 sm:py-8">
                  <form onSubmit={handleAddKeyword} className="flex items-center gap-2.5">
                    <input
                      type="text"
                      value={keywordInput}
                      onChange={(e) => setKeywordInput(e.target.value)}
                      placeholder={copy.keywordPlaceholder}
                      aria-label={copy.keywordPlaceholder}
                      maxLength={120}
                      className="min-w-0 flex-1 border border-neutral-300 bg-transparent px-3.5 py-2.5 text-sm text-neutral-950 placeholder:text-neutral-400 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus:border-blue-400"
                    />
                    <button
                      type="submit"
                      disabled={!keywordInput.trim()}
                      className="shrink-0 bg-blue-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-40 dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400"
                    >
                      {copy.addKeyword}
                    </button>
                  </form>

                  <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
                    {copy.keywordsHint}
                  </p>

                  {keywords.length === 0 ? (
                    <p className="py-12 text-sm text-neutral-500 dark:text-neutral-400">
                      {copy.emptyKeywords}
                    </p>
                  ) : (
                    <ul className="mt-5 divide-y divide-neutral-200 border-t border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                      {keywords.map((kw) => (
                        <li
                          key={kw.toLowerCase()}
                          className="flex items-center justify-between gap-4 py-3.5"
                        >
                          <span className="min-w-0 break-words text-sm font-medium text-neutral-950 dark:text-neutral-50">
                            {kw}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveKeyword(kw)}
                            aria-label={`${copy.removeKeyword} ${kw}`}
                            title={copy.removeKeyword}
                            className="shrink-0 p-1 text-neutral-400 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-500 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
                          >
                            <X size={16} strokeWidth={1.75} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : tab === 'Saved' && activityFilter === 'muted' ? (
                <section className="py-6 sm:py-8">
                  <form onSubmit={handleAddMuted} className="flex items-center gap-2.5">
                    <input
                      type="text"
                      value={mutedInput}
                      onChange={(e) => setMutedInput(e.target.value)}
                      placeholder={copy.mutedPlaceholder}
                      aria-label={copy.mutedPlaceholder}
                      maxLength={120}
                      className="min-w-0 flex-1 border border-neutral-300 bg-transparent px-3.5 py-2.5 text-sm text-neutral-950 placeholder:text-neutral-400 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus:border-blue-400"
                    />
                    <button
                      type="submit"
                      disabled={!mutedInput.trim()}
                      className="shrink-0 bg-neutral-950 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-neutral-300 dark:focus-visible:outline-blue-400"
                    >
                      {copy.addKeyword}
                    </button>
                  </form>

                  <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
                    {copy.mutedHint}
                  </p>

                  {muted.length === 0 ? (
                    <p className="py-12 text-sm text-neutral-500 dark:text-neutral-400">
                      {copy.emptyMuted}
                    </p>
                  ) : (
                    <ul className="mt-5 divide-y divide-neutral-200 border-t border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                      {muted.map((term) => (
                        <li
                          key={term.toLowerCase()}
                          className="flex items-center justify-between gap-4 py-3.5"
                        >
                          <span className="min-w-0 break-words text-sm font-medium text-neutral-950 dark:text-neutral-50">
                            {term}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveMuted(term)}
                            aria-label={`${copy.removeKeyword} ${term}`}
                            title={copy.removeKeyword}
                            className="shrink-0 p-1 text-neutral-400 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-500 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
                          >
                            <X size={16} strokeWidth={1.75} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : visibleClusters.length === 0 ? (
                <p className="py-16 text-sm text-neutral-500 dark:text-neutral-400">
                  {tab === 'Saved'
                    ? activityFilter === 'saved'
                      ? copy.emptySaved
                      : activityFilter === 'liked'
                        ? copy.emptyLiked
                        : copy.emptyDisliked
                    : copy.empty}
                </p>
              ) : (
                <>
                  <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                    {visibleClusters.map((cluster, idx) => (
                      <div key={cluster.primary.id}>
                        <StoryBlock
                          story={cluster.primary}
                          relatedStories={cluster.related}
                          uiLang={lang}
                          displayLang={cardLangOverrides[cluster.primary.id] ?? lang}
                          vote={votes[cluster.primary.id]}
                          isSaved={savedIds.has(cluster.primary.id)}
                          isRead={Boolean(reads[cluster.primary.id])}
                          isFocused={focusedIndex === idx}
                          isPriorityImage={idx < 2}
                          isTranslating={translatingIds.has(cluster.primary.id)}
                          isAudioActive={activeAudioStoryId === cluster.primary.id}
                          onOpenStory={handleOpenStory}
                          onOpenOriginal={handleOpenOriginal}
                          onLike={handleLike}
                          onDislike={handleDislike}
                          onToggleSave={handleToggleSave}
                          onTranslateCard={handleTranslateCard}
                          onPlayCard={handlePlayCard}
                        />
                        {idx === showLastVisitDividerAfterIdx && (
                          <div className="flex items-center gap-3 border-t border-blue-700/40 py-2 text-[11px] font-medium uppercase tracking-wide text-blue-700 dark:border-blue-400/40 dark:text-blue-400">
                            <span>{copy.newSinceVisit}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {hasMore && (
                    <div
                      ref={sentinelRef}
                      className="flex justify-center border-t border-neutral-200 py-8 dark:border-neutral-800"
                    >
                      <button
                        type="button"
                        onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                        aria-label={copy.loadMore}
                        className="flex h-10 w-10 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:focus-visible:outline-blue-400"
                      >
                        <Spinner size="md" label={copy.loadMore} />
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </main>

        <DigestModal
          open={digestOpen}
          stories={digestCandidates}
          uiLang={lang}
          categoryLabels={copy.categories}
          onClose={handleCloseDigest}
          onOpenStory={handleOpenStoryFromDigest}
          onListenDigest={handleListenDigest}
        />

        <footer className="mt-8 border-t border-neutral-200 pt-6 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
          <p>
            Newsroom made by{' '}
            <a
              href="https://bipin.site"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400"
            >
              Bipin Yadav
            </a>
          </p>
        </footer>
      </div>
    </div>
  );
}

export default function App() {
  const [lang, setLang] = useState<Language>(() => {
    try {
      return window.localStorage.getItem('newsroom-lang') === 'hi' ? 'hi' : 'en';
    } catch {
      return 'en';
    }
  });

  return (
    <ErrorBoundary>
      <SpeechProvider lang={lang}>
        <NewsroomApp lang={lang} setLang={setLang} />
      </SpeechProvider>
    </ErrorBoundary>
  );
}
