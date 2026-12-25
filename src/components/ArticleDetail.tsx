import { useEffect, useMemo, useState } from 'react';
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
import {
  detectSpeechLang,
  DEVANAGARI_RE,
  normalizeSpeechText,
  splitIntoSentences,
  type SpeechItem,
} from '../lib/sentences';
import type { Category, Language, Story } from '../types';
import { NewsImage } from './NewsImage';
import { ShareModal } from './ShareModal';
import { SentenceListenButton, useSpeech } from './SpeechPlayer';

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
    playStory: 'Play all',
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
    playStory: 'सभी सुनें',
    stopAudio: 'ऑडियो बंद करें',
    translateToHi: 'हिंदी में अनुवाद करें',
    showEn: 'अंग्रेज़ी दिखाएं',
    loading: 'लोड हो रहा है',
    fullUnavailable: 'पूरा लेख पढ़ने के लिए मूल वेबसाइट खोलें।',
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
  onOpenOriginal,
  onImageFound,
  categoryLabels,
}: ArticleDetailProps) {
  const speech = useSpeech();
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

  const visibleBodyParagraphs = useMemo(() => {
    if (hasFullBody) return activeParagraphs;
    const summaryNorm = summary.trim().toLowerCase();
    return activeParagraphs.filter((para) => para.trim().toLowerCase() !== summaryNorm);
  }, [activeParagraphs, hasFullBody, summary]);

  const headlineItem = useMemo<SpeechItem | null>(() => {
    const clean = normalizeSpeechText(headline);
    if (!clean) return null;
    return {
      id: `detail:${story.id}:h`,
      text: clean,
      lang: detectSpeechLang(clean, displayLang),
      storyId: story.id,
      headline: clean,
    };
  }, [headline, story.id, displayLang]);

  const summaryItems = useMemo<SpeechItem[]>(() => {
    const cleanSummary = normalizeSpeechText(summary);
    if (!cleanSummary || cleanSummary.toLowerCase() === normalizeSpeechText(headline).toLowerCase()) {
      return [];
    }
    return splitIntoSentences(cleanSummary).map((sentence, idx) => ({
      id: `detail:${story.id}:s:${idx}`,
      text: sentence,
      lang: detectSpeechLang(sentence, displayLang),
      storyId: story.id,
      headline: headline || sentence,
    }));
  }, [summary, headline, story.id, displayLang]);

  const bodyParagraphSentences = useMemo<SpeechItem[][]>(() => {
    return visibleBodyParagraphs.map((para, pIdx) =>
      splitIntoSentences(para).map((sentence, sIdx) => ({
        id: `detail:${story.id}:p:${pIdx}:${sIdx}`,
        text: sentence,
        lang: detectSpeechLang(sentence, displayLang),
        storyId: story.id,
        headline: headline || sentence,
      })),
    );
  }, [visibleBodyParagraphs, story.id, displayLang, headline]);

  const allArticleSpeechItems = useMemo<SpeechItem[]>(() => {
    const out: SpeechItem[] = [];
    if (headlineItem) out.push(headlineItem);
    out.push(...summaryItems);
    for (const paraItems of bodyParagraphSentences) {
      out.push(...paraItems);
    }
    return out;
  }, [headlineItem, summaryItems, bodyParagraphSentences]);

  const isArticlePlayingAll =
    isAudioActive || (speech.activeStoryId === story.id && (speech.isPlaying || speech.isLoading));

  const handlePlayAllClick = () => {
    if (speech.activeStoryId === story.id && (speech.isPlaying || speech.isLoading)) {
      speech.stop();
      return;
    }
    if (allArticleSpeechItems.length > 0) {
      speech.playQueue(allArticleSpeechItems, 0);
    }
  };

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

      <h2
        data-speech-id={headlineItem?.id}
        className={`mt-3 text-3xl font-bold leading-tight tracking-tight text-neutral-950 dark:text-neutral-50 sm:text-4xl [text-wrap:balance] ${
          headlineItem && speech.activeSentenceId === headlineItem.id
            ? 'bg-blue-50/90 dark:bg-blue-950/40'
            : ''
        }`}
      >
        <span>{headline}</span>
        {headlineItem && (
          <SentenceListenButton item={headlineItem} uiLang={uiLang} className="ml-2" />
        )}
      </h2>

      {summary && (
        <p className="mt-4 max-w-3xl text-lg leading-relaxed text-neutral-700 dark:text-neutral-300">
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

      {/* Action bar: Audio, Translate, Like, Dislike, Save */}
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 border-y border-neutral-200 py-3.5 text-xs dark:border-neutral-800">
        <button
          type="button"
          onClick={handlePlayAllClick}
          aria-pressed={isArticlePlayingAll}
          aria-label={isArticlePlayingAll ? copy.stopAudio : copy.playStory}
          title={isArticlePlayingAll ? copy.stopAudio : copy.playStory}
          className={
            isArticlePlayingAll
              ? 'flex items-center gap-1.5 py-1 font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-blue-400 dark:focus-visible:outline-blue-400'
              : 'flex items-center gap-1.5 py-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400'
          }
        >
          <Headphones size={17} strokeWidth={isArticlePlayingAll ? 2 : 1.75} />
          <span>{isArticlePlayingAll ? copy.stopAudio : copy.playStory}</span>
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
          bodyParagraphSentences.map((paraItems, pIdx) => (
            <p key={pIdx}>
              {paraItems.map((item, sIdx) => {
                const isActive = speech.activeSentenceId === item.id;
                return (
                  <span
                    key={item.id}
                    data-speech-id={item.id}
                    className={
                      isActive ? 'bg-blue-50/90 text-neutral-950 dark:bg-blue-950/40 dark:text-neutral-50' : undefined
                    }
                  >
                    {sIdx > 0 ? ' ' : ''}
                    {item.text}
                    <SentenceListenButton item={item} uiLang={uiLang} className="ml-1" />
                  </span>
                );
              })}
            </p>
          ))
        ) : (
          <>
            {bodyParagraphSentences.map((paraItems, pIdx) => (
              <p key={pIdx}>
                {paraItems.map((item, sIdx) => {
                  const isActive = speech.activeSentenceId === item.id;
                  return (
                    <span
                      key={item.id}
                      data-speech-id={item.id}
                      className={
                        isActive ? 'bg-blue-50/90 text-neutral-950 dark:bg-blue-950/40 dark:text-neutral-50' : undefined
                      }
                    >
                      {sIdx > 0 ? ' ' : ''}
                      {item.text}
                      <SentenceListenButton item={item} uiLang={uiLang} className="ml-1" />
                    </span>
                  );
                })}
              </p>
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
