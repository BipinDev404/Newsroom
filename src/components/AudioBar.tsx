import { useEffect, useMemo } from 'react';
import {
  Bookmark,
  ExternalLink,
  List,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type { VotesMap } from '../lib/personalize';
import { buildStorySpeechItems, DEVANAGARI_RE, type SpeechItem } from '../lib/sentences';
import { CATEGORIES, type Language, type Story, type TabFilter } from '../types';
import { SPEED_OPTIONS, useSpeech } from './SpeechPlayer';

export type ListenCategory = TabFilter | 'Saved';

interface AudioBarProps {
  lang: Language;
  listenOpen: boolean;
  listenCategory: ListenCategory | null;
  queue: Story[];
  hasSaved: boolean;
  tabLabels: Record<ListenCategory, string>;
  votes: VotesMap;
  savedIds: Set<string>;
  onLike: (story: Story) => void;
  onDislike: (story: Story) => void;
  onToggleSave: (story: Story) => void;
  onSelectCategory: (cat: ListenCategory) => void;
  onChangeCategory: () => void;
  onClose: () => void;
  startStoryId?: string | null;
  playToken?: number;
  onActiveStoryChange?: (storyId: string | null) => void;
}

const COPY = {
  en: {
    chooseTitle: 'Choose a category to listen',
    loadingAudio: 'Preparing audio…',
    playing: 'Playing',
    paused: 'Paused',
    finished: 'Finished',
    ready: 'Ready',
    empty: 'No stories available in this category.',
    prev: 'Previous',
    next: 'Next',
    play: 'Play',
    playAll: 'Play all',
    pause: 'Pause',
    open: 'Open',
    like: 'Like',
    dislike: 'Dislike',
    save: 'Save',
    saved: 'Saved',
    voice: 'Voice',
    voiceName: 'Kore',
    speed: 'Speed',
    changeCat: 'Categories',
    close: 'Close player',
  },
  hi: {
    chooseTitle: 'सुनने के लिए श्रेणी चुनें',
    loadingAudio: 'ऑडियो तैयार हो रहा है…',
    playing: 'चल रहा है',
    paused: 'रुका हुआ',
    finished: 'समाप्त',
    ready: 'तैयार',
    empty: 'इस श्रेणी में कोई समाचार नहीं है।',
    prev: 'पिछला',
    next: 'अगला',
    play: 'चलाएं',
    playAll: 'सभी सुनें',
    pause: 'रोकें',
    open: 'खोलें',
    like: 'पसंद',
    dislike: 'नापसंद',
    save: 'सहेजें',
    saved: 'सहेजा गया',
    voice: 'आवाज़',
    voiceName: 'Kore',
    speed: 'गति',
    changeCat: 'श्रेणियाँ',
    close: 'प्लेयर बंद करें',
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

function getStoryHeadline(story: Story, lang: Language): string {
  return lang === 'hi' && DEVANAGARI_RE.test(story.headlineHi) ? story.headlineHi : story.headline;
}

function getStorySummary(story: Story, lang: Language): string {
  return lang === 'hi' && DEVANAGARI_RE.test(story.summaryHi) ? story.summaryHi : story.summaryEn;
}

export function AudioBar({
  lang,
  listenOpen,
  listenCategory,
  queue: storyQueue,
  hasSaved,
  tabLabels,
  votes,
  savedIds,
  onLike,
  onDislike,
  onToggleSave,
  onSelectCategory,
  onChangeCategory,
  onClose,
  startStoryId = null,
  playToken = 0,
  onActiveStoryChange,
}: AudioBarProps) {
  const speech = useSpeech();
  const copy = COPY[lang];

  // Flatten stories in the chosen category into ordered sentence items.
  const categorySpeechItems = useMemo<SpeechItem[]>(() => {
    if (!listenCategory) return [];
    const items: SpeechItem[] = [];
    for (const story of storyQueue) {
      items.push(
        ...buildStorySpeechItems(
          {
            id: story.id,
            headline: getStoryHeadline(story, lang),
            summary: getStorySummary(story, lang),
          },
          lang,
        ),
      );
    }
    return items;
  }, [listenCategory, storyQueue, lang]);

  // Keep parent highlight synced with whichever story owns the active sentence.
  useEffect(() => {
    onActiveStoryChange?.(speech.activeStoryId);
  }, [speech.activeStoryId, onActiveStoryChange]);

  // Only start playback when the user explicitly clicked Play on a card / digest / category button.
  useEffect(() => {
    if (!listenOpen || !listenCategory || playToken <= 0) return;
    if (categorySpeechItems.length === 0) return;

    const targetIdx = startStoryId
      ? categorySpeechItems.findIndex((item) => item.storyId === startStoryId)
      : 0;
    speech.playQueue(categorySpeechItems, targetIdx >= 0 ? targetIdx : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playToken]);

  const hasActiveQueue = speech.queue.length > 0;
  const activeItems = hasActiveQueue ? speech.queue : categorySpeechItems;
  const currentIdx = hasActiveQueue ? speech.queueIndex : 0;
  const activeItem = activeItems[currentIdx] ?? null;

  const currentStory = useMemo(() => {
    if (!activeItem?.storyId) return null;
    return storyQueue.find((s) => s.id === activeItem.storyId) ?? null;
  }, [activeItem?.storyId, storyQueue]);

  if (!listenOpen && !hasActiveQueue && !speech.error) return null;

  const currentVote = currentStory ? votes[currentStory.id] : undefined;
  const currentSaved = currentStory ? savedIds.has(currentStory.id) : false;
  const safeOriginalUrl = currentStory ? getSafeHref(currentStory.url) : null;

  const pickerCategories: ListenCategory[] = [
    'All',
    ...CATEGORIES,
    ...(hasSaved ? (['Saved'] as ListenCategory[]) : []),
  ];

  const handleTogglePlayPause = () => {
    if (hasActiveQueue) {
      speech.togglePlayPause();
      return;
    }
    if (categorySpeechItems.length > 0) {
      speech.playQueue(categorySpeechItems, 0);
    }
  };

  const handleCloseClick = () => {
    speech.stop();
    onClose();
  };

  const showCategoryPicker = listenOpen && !listenCategory && !hasActiveQueue && !speech.error;

  const displayText =
    activeItem?.text ||
    (currentStory ? getStoryHeadline(currentStory, lang) : '') ||
    '';

  const statusText = speech.finished
    ? copy.finished
    : speech.isPlaying
      ? copy.playing
      : hasActiveQueue
        ? copy.paused
        : copy.ready;

  return (
    <section
      aria-label={lang === 'hi' ? 'ऑडियो प्लेयर' : 'Audio player'}
      className="border-b border-neutral-200 py-5 dark:border-neutral-800"
    >
      {showCategoryPicker ? (
        <div>
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-medium text-neutral-950 dark:text-neutral-50">
              {copy.chooseTitle}
            </p>
            <button
              type="button"
              onClick={handleCloseClick}
              aria-label={copy.close}
              className="flex h-8 w-8 items-center justify-center text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
            >
              <X size={18} strokeWidth={1.75} />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {pickerCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => onSelectCategory(cat)}
                className="border border-neutral-300 px-3.5 py-2 text-sm text-neutral-900 hover:border-blue-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-700 dark:text-neutral-100 dark:hover:border-blue-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
              >
                {tabLabels[cat]}
              </button>
            ))}
          </div>
        </div>
      ) : activeItems.length === 0 && !speech.error ? (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-neutral-500 dark:text-neutral-400">{copy.empty}</p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                speech.stop();
                onChangeCategory();
              }}
              className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
            >
              {copy.changeCat}
            </button>
            <button
              type="button"
              onClick={handleCloseClick}
              aria-label={copy.close}
              className="flex h-8 w-8 items-center justify-center text-neutral-500 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-neutral-50"
            >
              <X size={18} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Row 1: Status metadata & category/close actions */}
          <div className="flex items-center justify-between gap-4 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {listenCategory && (
                <>
                  <span className="font-semibold text-neutral-950 dark:text-neutral-50">
                    {tabLabels[listenCategory]}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              {activeItems.length > 0 && (
                <>
                  <span>
                    {Math.min(currentIdx + 1, activeItems.length)} / {activeItems.length}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              {currentStory && (
                <>
                  <span>{currentStory.source}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              {speech.isLoading ? (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    role="status"
                    aria-label={copy.loadingAudio}
                    className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400"
                  />
                  <span>{copy.loadingAudio}</span>
                </span>
              ) : (
                <span>{statusText}</span>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {listenOpen && (
                <button
                  type="button"
                  onClick={() => {
                    speech.stop();
                    onChangeCategory();
                  }}
                  aria-label={copy.changeCat}
                  title={copy.changeCat}
                  className="flex items-center gap-1.5 text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
                >
                  <List size={15} strokeWidth={1.75} />
                  <span className="hidden sm:inline">{copy.changeCat}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleCloseClick}
                aria-label={copy.close}
                title={copy.close}
                className="flex h-7 w-7 items-center justify-center text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
              >
                <X size={17} strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {/* Row 2: Active sentence text */}
          {displayText && (
            <p className="text-base font-semibold leading-snug text-neutral-950 dark:text-neutral-50 sm:text-lg [text-wrap:balance]">
              {displayText}
            </p>
          )}

          {speech.error && !speech.isLoading && (
            <p role="alert" className="text-xs text-blue-700 dark:text-blue-400">
              {speech.error}
            </p>
          )}

          {/* Row 3: Playback controls + Open article + Like / Dislike / Save */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={speech.playPrev}
                disabled={!hasActiveQueue || currentIdx <= 0}
                aria-label={copy.prev}
                title={copy.prev}
                className="flex h-9 w-9 items-center justify-center border border-neutral-300 text-neutral-800 hover:border-blue-700 hover:text-blue-700 disabled:opacity-35 disabled:hover:border-neutral-300 disabled:hover:text-neutral-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400"
              >
                <SkipBack size={15} strokeWidth={1.75} />
              </button>

              <button
                type="button"
                onClick={handleTogglePlayPause}
                disabled={activeItems.length === 0}
                aria-label={speech.isPlaying ? copy.pause : hasActiveQueue ? copy.play : copy.playAll}
                className="flex h-9 items-center gap-2 border border-blue-700 px-4 text-sm font-medium text-blue-700 hover:bg-blue-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-40 dark:border-blue-400 dark:text-blue-400 dark:hover:bg-blue-400 dark:hover:text-neutral-950 dark:focus-visible:outline-blue-400"
              >
                {speech.isLoading ? (
                  <span
                    role="status"
                    aria-label={copy.loadingAudio}
                    className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
                  />
                ) : speech.isPlaying ? (
                  <Pause size={15} strokeWidth={2} />
                ) : (
                  <Play size={15} strokeWidth={2} />
                )}
                <span>{speech.isPlaying ? copy.pause : hasActiveQueue ? copy.play : copy.playAll}</span>
              </button>

              <button
                type="button"
                onClick={speech.playNext}
                disabled={!hasActiveQueue || currentIdx + 1 >= activeItems.length}
                aria-label={copy.next}
                title={copy.next}
                className="flex h-9 w-9 items-center justify-center border border-neutral-300 text-neutral-800 hover:border-blue-700 hover:text-blue-700 disabled:opacity-35 disabled:hover:border-neutral-300 disabled:hover:text-neutral-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400"
              >
                <SkipForward size={15} strokeWidth={1.75} />
              </button>

              {safeOriginalUrl && (
                <a
                  href={safeOriginalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 flex h-9 items-center gap-1.5 border border-neutral-300 px-3 text-xs font-medium text-neutral-800 hover:border-blue-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400 whitespace-nowrap"
                >
                  <span>{copy.open}</span>
                  <ExternalLink size={13} strokeWidth={1.75} />
                </a>
              )}
            </div>

            {currentStory && (
              <div className="flex items-center gap-4 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => onLike(currentStory)}
                  aria-pressed={currentVote === 'like'}
                  aria-label={copy.like}
                  title={copy.like}
                  className={
                    currentVote === 'like'
                      ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                      : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                  }
                >
                  <ThumbsUp
                    size={16}
                    strokeWidth={currentVote === 'like' ? 2 : 1.75}
                    fill={currentVote === 'like' ? 'currentColor' : 'none'}
                  />
                  <span className="hidden sm:inline">{copy.like}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDislike(currentStory)}
                  aria-pressed={currentVote === 'dislike'}
                  aria-label={copy.dislike}
                  title={copy.dislike}
                  className={
                    currentVote === 'dislike'
                      ? 'flex items-center gap-1.5 py-1 font-semibold text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-50 dark:focus-visible:outline-blue-400'
                      : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                  }
                >
                  <ThumbsDown
                    size={16}
                    strokeWidth={currentVote === 'dislike' ? 2 : 1.75}
                    fill={currentVote === 'dislike' ? 'currentColor' : 'none'}
                  />
                  <span className="hidden sm:inline">{copy.dislike}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onToggleSave(currentStory)}
                  aria-pressed={currentSaved}
                  aria-label={currentSaved ? copy.saved : copy.save}
                  title={currentSaved ? copy.saved : copy.save}
                  className={
                    currentSaved
                      ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
                      : 'flex items-center gap-1.5 py-1 text-neutral-500 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
                  }
                >
                  <Bookmark
                    size={16}
                    strokeWidth={currentSaved ? 2 : 1.75}
                    fill={currentSaved ? 'currentColor' : 'none'}
                  />
                  <span className="hidden sm:inline">{currentSaved ? copy.saved : copy.save}</span>
                </button>
              </div>
            )}
          </div>

          {/* Row 4: Voice info & Speed selector */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-neutral-100 pt-3 text-xs text-neutral-500 dark:border-neutral-800/80 dark:text-neutral-400">
            <div className="flex items-center gap-2 whitespace-nowrap">
              <span>{copy.voice}</span>
              <span className="font-medium text-neutral-950 dark:text-neutral-50">
                {copy.voiceName}
              </span>
            </div>

            <label className="flex items-center gap-2 whitespace-nowrap tabular-nums">
              <span>{copy.speed}</span>
              <select
                value={speech.speed}
                onChange={(e) => speech.setSpeed(Number(e.target.value))}
                className="border-b border-neutral-300 bg-transparent py-1 pr-1 text-xs font-medium text-neutral-950 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:focus:border-blue-400"
              >
                {SPEED_OPTIONS.map((rate) => (
                  <option
                    key={rate}
                    value={rate}
                    className="bg-white text-neutral-950 dark:bg-neutral-950 dark:text-neutral-50"
                  >
                    {rate}x
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
