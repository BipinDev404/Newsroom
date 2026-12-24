import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  ExternalLink,
  Headphones,
  Languages,
  Share2,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type { Category, Language, Story } from '../types';
import { NewsImage } from './NewsImage';
import { ShareModal } from './ShareModal';

interface ArticleDetailProps {
  story: Story;
  uiLang: Language;
  displayLang: Language;
  categoryLabel: string;
  vote: 'like' | 'dislike' | undefined;
  isSaved: boolean;
  isTranslatingCard: boolean;
  isAudioActive: boolean;
  onBack: () => void;
  onLike: (story: Story) => void;
  onDislike: (story: Story) => void;
  onToggleSave: (story: Story) => void;
  onTranslateCard: (story: Story) => void;
  onPlayCard: (story: Story) => void;
  onOpenOriginal: (story: Story) => void;
  onImageFound?: (storyId: string, imageUrl: string) => void;
  categoryLabels: Record<Category, string>;
}

const COPY = {
  en: {
    back: 'Back',
    readOriginal: 'Read original article',
    openOriginal: 'Original',
    minRead: 'min read',
    like: 'Like',
    dislike: 'Dislike',
    save: 'Save',
    saved: 'Saved',
    share: 'Share',
    playStory: 'Play audio',
    stopAudio: 'Stop audio',
    translateToHi: 'Translate to Hindi',
    showEn: 'Show English',
    loading: 'Loading',
    fullUnavailable: 'Open the original article to read the full text from the publisher.',
  },
  hi: {
    back: 'वापस',
    readOriginal: 'मूल लेख पूरा पढ़ें',
    openOriginal: 'मूल लेख',
    minRead: 'मिनट पढ़ें',
    like: 'पसंद',
    dislike: 'नापसंद',
    save: 'सहेजें',
    saved: 'सहेजा गया',
    share: 'साझा करें',
    playStory: 'ऑडियो सुनें',
    stopAudio: 'ऑडियो बंद करें',
    translateToHi: 'हिंदी में अनुवाद करें',
    showEn: 'अंग्रेज़ी दिखाएं',
    loading: 'लोड हो रहा है',
    fullUnavailable: 'पूरा लेख पढ़ने के लिए मूल वेबसाइट खोलें।',
  },
};

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;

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

function formatPublishedDate(iso: string, lang: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function DetailSpinner({ size = 'md', label }: { size?: 'xs' | 'md'; label: string }) {
  const dims = size === 'xs' ? 'h-3.5 w-3.5' : 'h-6 w-6';
  return (
    <span
      role="status"
      aria-label={label}
      className={`inline-block ${dims} animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400`}
    />
  );
}

export function ArticleDetail({
  story,
  uiLang,
  displayLang,
  vote,
  isSaved,
  isTranslatingCard,
  isAudioActive,
  onBack,
  onLike,
  onDislike,
  onToggleSave,
  onTranslateCard,
  onPlayCard,
  onOpenOriginal,
  onImageFound,
  categoryLabels,
}: ArticleDetailProps) {
  const copy = COPY[uiLang];
  const isHindiView = displayLang === 'hi';
  const safeUrl = getSafeHref(story.url);

  const [paragraphsByLang, setParagraphsByLang] = useState<{ en?: string[]; hi?: string[] }>({});
  const [readTimeMinutes, setReadTimeMinutes] = useState<number>(1);
  const [extracted, setExtracted] = useState<boolean>(false);
  const [loadingBody, setLoadingBody] = useState<boolean>(true);
  const [fetchedImageUrl, setFetchedImageUrl] = useState<string | undefined>(undefined);
  const [shareOpen, setShareOpen] = useState<boolean>(false);

  const headline = isHindiView && DEVANAGARI_RE.test(story.headlineHi) ? story.headlineHi : story.headline;
  const summary = isHindiView && DEVANAGARI_RE.test(story.summaryHi) ? story.summaryHi : story.summaryEn;
  const formattedDate = formatPublishedDate(story.publishedAt, uiLang);

  // Close cleanly with Escape key (let ShareModal consume Escape first when open).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !shareOpen) {
        onBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack, shareOpen]);

  // Reset per-article state when navigating to a different story.
  useEffect(() => {
    setParagraphsByLang({});
    setReadTimeMinutes(1);
    setExtracted(false);
    setLoadingBody(true);
    setFetchedImageUrl(undefined);
    setShareOpen(false);
  }, [story.id]);

  // Fetch plain-text article body (and Hindi translation when viewing Hindi).
  useEffect(() => {
    const cached = paragraphsByLang[displayLang];
    if (cached) {
      setLoadingBody(false);
      return;
    }

    let cancelled = false;
    setLoadingBody(true);

    fetch('/api/article', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: story.id, lang: displayLang }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as {
          paragraphs?: string[];
          readTimeMinutes?: number;
          extracted?: boolean;
          imageUrl?: string;
        };
      })
      .then((data) => {
        if (cancelled) return;
        const paras = Array.isArray(data.paragraphs) ? data.paragraphs.filter(Boolean) : [];
        setParagraphsByLang((prev) => ({
          ...prev,
          [displayLang]: paras,
        }));
        if (typeof data.readTimeMinutes === 'number' && data.readTimeMinutes > 0) {
          setReadTimeMinutes(data.readTimeMinutes);
        }
        if (typeof data.extracted === 'boolean') {
          setExtracted(data.extracted);
        }
        if (typeof data.imageUrl === 'string' && data.imageUrl.trim()) {
          const cleanImg = data.imageUrl.trim();
          setFetchedImageUrl(cleanImg);
          if (!story.imageUrl) {
            onImageFound?.(story.id, cleanImg);
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = summary ? [summary] : [];
        setParagraphsByLang((prev) => ({
          ...prev,
          [displayLang]: fallback,
        }));
        setExtracted(false);
      })
      .finally(() => {
        if (!cancelled) setLoadingBody(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story.id, displayLang]);

  const activeParagraphs = paragraphsByLang[displayLang] ?? [];
  const hasFullBody = extracted && activeParagraphs.length >= 2;
  const isBusyTranslate = isTranslatingCard || (loadingBody && isHindiView && !paragraphsByLang.hi);

  return (
    <article className="py-6 sm:py-8">
      <div className="mb-6 flex items-center justify-between gap-4 border-b border-neutral-200 pb-4 dark:border-neutral-800">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-2 text-sm font-medium text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
        >
          <ArrowLeft size={18} strokeWidth={1.75} />
          <span>{copy.back}</span>
        </button>

        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onOpenOriginal(story)}
            className="flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400 whitespace-nowrap"
          >
            <span>{copy.openOriginal}</span>
            <ExternalLink size={13} strokeWidth={1.75} />
          </a>
        )}
      </div>

      <NewsImage
        src={story.imageUrl || fetchedImageUrl}
        alt={headline}
        variant="detail"
        priority
      />

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
        <span className="font-medium text-neutral-800 dark:text-neutral-200">
          {categoryLabels[story.category]}
        </span>
        <span aria-hidden="true">·</span>
        <span>{story.source}</span>
        {formattedDate && (
          <>
            <span aria-hidden="true">·</span>
            <time dateTime={story.publishedAt}>{formattedDate}</time>
          </>
        )}
        {hasFullBody && (
          <>
            <span aria-hidden="true">·</span>
            <span>
              {readTimeMinutes} {copy.minRead}
            </span>
          </>
        )}
      </div>

      <h2 className="mt-3 text-3xl font-bold leading-tight tracking-tight text-neutral-950 dark:text-neutral-50 sm:text-4xl [text-wrap:balance]">
        {headline}
      </h2>

      {summary && (
        <p className="mt-4 max-w-3xl text-lg leading-relaxed text-neutral-700 dark:text-neutral-300">
          {summary}
        </p>
      )}

      {/* Action bar: Audio, Translate, Like, Dislike, Save */}
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 border-y border-neutral-200 py-3.5 text-xs dark:border-neutral-800">
        <button
          type="button"
          onClick={() => onPlayCard(story)}
          aria-pressed={isAudioActive}
          aria-label={isAudioActive ? copy.stopAudio : copy.playStory}
          title={isAudioActive ? copy.stopAudio : copy.playStory}
          className={
            isAudioActive
              ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
          }
        >
          <Headphones size={17} strokeWidth={isAudioActive ? 2 : 1.75} />
          <span className="hidden sm:inline">{isAudioActive ? copy.stopAudio : copy.playStory}</span>
        </button>

        <button
          type="button"
          onClick={() => onTranslateCard(story)}
          disabled={isBusyTranslate}
          aria-pressed={isHindiView}
          aria-label={isHindiView ? copy.showEn : copy.translateToHi}
          title={isHindiView ? copy.showEn : copy.translateToHi}
          className={
            isHindiView
              ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400 disabled:opacity-60'
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400 disabled:opacity-60'
          }
        >
          {isBusyTranslate ? (
            <DetailSpinner size="xs" label={copy.loading} />
          ) : (
            <Languages size={17} strokeWidth={isHindiView ? 2 : 1.75} />
          )}
          <span className="hidden sm:inline">{isHindiView ? copy.showEn : copy.translateToHi}</span>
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
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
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
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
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
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
          }
        >
          <Bookmark
            size={16}
            strokeWidth={isSaved ? 2 : 1.75}
            fill={isSaved ? 'currentColor' : 'none'}
          />
          <span className="hidden sm:inline">{isSaved ? copy.saved : copy.save}</span>
        </button>

        <button
          type="button"
          onClick={() => setShareOpen(true)}
          aria-label={copy.share}
          title={copy.share}
          className="ml-auto flex items-center gap-1.5 py-1 text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
        >
          <Share2 size={16} strokeWidth={1.75} />
          <span className="hidden sm:inline">{copy.share}</span>
        </button>
      </div>

      {/* Article body */}
      <div className="mt-7 max-w-3xl space-y-5 text-base leading-[1.75] text-neutral-800 dark:text-neutral-200 sm:text-[17px]">
        {loadingBody ? (
          <div className="flex justify-center py-12">
            <DetailSpinner size="md" label={copy.loading} />
          </div>
        ) : hasFullBody ? (
          activeParagraphs.map((para, idx) => <p key={idx}>{para}</p>)
        ) : (
          <>
            {activeParagraphs
              .filter((para) => para.trim().toLowerCase() !== summary.trim().toLowerCase())
              .map((para, idx) => (
                <p key={idx}>{para}</p>
              ))}
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {copy.fullUnavailable}
            </p>
          </>
        )}
      </div>

      {safeUrl && (
        <div className="mt-10">
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onOpenOriginal(story)}
            className="inline-flex items-center gap-2 border border-blue-700 px-5 py-2.5 text-sm font-medium text-blue-700 hover:bg-blue-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-blue-400 dark:text-blue-400 dark:hover:bg-blue-400 dark:hover:text-neutral-950 dark:focus-visible:outline-blue-400"
          >
            <span>{copy.readOriginal}</span>
            <ExternalLink size={15} strokeWidth={1.75} />
          </a>
        </div>
      )}
      <ShareModal
        open={shareOpen}
        storyId={story.id}
        headline={headline}
        summary={summary}
        categoryLabel={categoryLabels[story.category]}
        source={story.source}
        dateLabel={formattedDate}
        readTimeLabel={hasFullBody ? `${readTimeMinutes} ${copy.minRead}` : undefined}
        url={safeUrl ?? ''}
        uiLang={uiLang}
        displayLang={displayLang}
        onClose={() => setShareOpen(false)}
      />
    </article>
  );
}
