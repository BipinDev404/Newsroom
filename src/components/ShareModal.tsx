import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Link2, Share2, X } from 'lucide-react';
import type { Language } from '../types';
import {
  buildShareFilename,
  buildShareText,
  renderShareCardBlob,
  type ShareCardTheme,
} from '../lib/shareCard';

interface ShareModalProps {
  open: boolean;
  storyId: string;
  headline: string;
  summary: string;
  categoryLabel: string;
  source: string;
  dateLabel: string;
  readTimeLabel?: string;
  url: string;
  uiLang: Language;
  displayLang: Language;
  onClose: () => void;
}

const COPY = {
  en: {
    title: 'Share',
    close: 'Close',
    light: 'Light',
    dark: 'Dark',
    shareBtn: 'Share photo & link',
    download: 'Download',
    downloaded: 'Downloaded',
    copyText: 'Copy text & link',
    copyLink: 'Copy link',
    copied: 'Copied',
    sharedFallback: 'Image saved & text copied',
    previewAlt: 'Newsroom share card preview',
    textLabel: 'Message & link',
    error: 'Could not generate image.',
  },
  hi: {
    title: 'साझा करें',
    close: 'बंद करें',
    light: 'लाइट',
    dark: 'डार्क',
    shareBtn: 'फ़ोटो और लिंक साझा करें',
    download: 'डाउनलोड',
    downloaded: 'डाउनलोड हुआ',
    copyText: 'टेक्स्ट और लिंक कॉपी',
    copyLink: 'लिंक कॉपी',
    copied: 'कॉपी हुआ',
    sharedFallback: 'फ़ोटो सेव और टेक्स्ट कॉपी हुआ',
    previewAlt: 'न्यूज़रूम शेयर कार्ड प्रीव्यू',
    textLabel: 'संदेश और लिंक',
    error: 'इमेज नहीं बन सकी।',
  },
};

function ShareSpinner({ label }: { label: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400"
    />
  );
}

function getInitialTheme(): ShareCardTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function ShareModal({
  open,
  storyId,
  headline,
  summary,
  categoryLabel,
  source,
  dateLabel,
  readTimeLabel,
  url,
  uiLang,
  displayLang,
  onClose,
}: ShareModalProps) {
  const copy = COPY[uiLang];
  const [theme, setTheme] = useState<ShareCardTheme>(getInitialTheme);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<'none' | 'downloaded' | 'text' | 'link' | 'fallback'>('none');
  const feedbackTimerRef = useRef<number | null>(null);
  const pushedHistoryRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const newsroomUrl = useMemo(() => {
    if (typeof window === 'undefined' || !storyId) return '';
    return `${window.location.origin}/?story=${encodeURIComponent(storyId)}`;
  }, [storyId]);

  const shareText = useMemo(
    () =>
      buildShareText({
        headline,
        summary,
        url,
        newsroomUrl,
        source,
        lang: displayLang,
      }),
    [headline, summary, url, newsroomUrl, source, displayLang],
  );

  const filename = useMemo(() => buildShareFilename(headline, storyId), [headline, storyId]);

  const showFeedback = (kind: 'downloaded' | 'text' | 'link' | 'fallback') => {
    setFeedback(kind);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback('none');
      feedbackTimerRef.current = null;
    }, 2400);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const handleRequestClose = () => {
    if (pushedHistoryRef.current && typeof window !== 'undefined' && window.history.state?.newsroomView === 'share') {
      window.history.back();
      return;
    }
    onCloseRef.current();
  };

  // Lock page scroll, manage mobile Back button history, & handle Escape before ArticleDetail sees it.
  useEffect(() => {
    if (!open) {
      pushedHistoryRef.current = false;
      return;
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    try {
      if (window.history.state?.newsroomView !== 'share') {
        window.history.pushState({ newsroomView: 'share' }, '', window.location.href);
        pushedHistoryRef.current = true;
      }
    } catch {
      pushedHistoryRef.current = false;
    }

    const onPopState = () => {
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        onCloseRef.current();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleRequestClose();
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  // Render PNG share card whenever modal opens or card content/theme changes.
  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let objectUrl: string | null = null;
    setRendering(true);
    setRenderError(false);

    renderShareCardBlob({
      headline,
      summary,
      categoryLabel,
      source,
      dateLabel,
      readTimeLabel,
      url,
      lang: displayLang,
      theme,
    })
      .then((nextBlob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(nextBlob);
        setBlob(nextBlob);
        setPreviewUrl(objectUrl);
      })
      .catch(() => {
        if (cancelled) return;
        setBlob(null);
        setPreviewUrl(null);
        setRenderError(true);
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [open, headline, summary, categoryLabel, source, dateLabel, readTimeLabel, url, displayLang, theme]);

  if (!open) return null;

  const triggerDownload = (targetBlob: Blob) => {
    const dlUrl = URL.createObjectURL(targetBlob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
  };

  const handleDownload = () => {
    if (!blob) return;
    triggerDownload(blob);
    showFeedback('downloaded');
  };

  const handleCopyText = async () => {
    const ok = await copyToClipboard(shareText);
    if (ok) showFeedback('text');
  };

  const handleCopyLink = async () => {
    const target = newsroomUrl || url;
    if (!target) return;
    const ok = await copyToClipboard(target);
    if (ok) showFeedback('link');
  };

  const handleNativeShare = async () => {
    const nav = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
    };

    // Preferred path: share BOTH the generated PNG card and the text + link together.
    if (blob && typeof File !== 'undefined' && typeof nav.share === 'function') {
      const file = new File([blob], filename, { type: 'image/png' });
      try {
        if (!nav.canShare || nav.canShare({ files: [file] })) {
          await nav.share({
            files: [file],
            title: `Newsroom — ${headline}`,
            text: shareText,
          });
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fall through to text/link share or download + copy fallback.
      }
    }

    // Secondary native share: text + link (browsers without file-share support).
    if (typeof nav.share === 'function') {
      try {
        await nav.share({
          title: `Newsroom — ${headline}`,
          text: shareText,
          url: url || undefined,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
      }
    }

    // Desktop fallback: download the photo AND copy the full Newsroom message + link.
    if (blob) {
      triggerDownload(blob);
    }
    await copyToClipboard(shareText);
    showFeedback('fallback');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
      onClick={handleRequestClose}
    >
      <div
        className="flex max-h-[94dvh] w-full max-w-2xl flex-col border-t border-neutral-200 bg-white dark:border-neutral-800 dark:bg-[#0a0a0a] sm:border"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
          <h3
            id="share-modal-title"
            className="text-sm font-semibold tracking-tight text-neutral-950 dark:text-neutral-50"
          >
            {copy.title}
          </h3>
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label={copy.close}
            className="p-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="grid gap-5 overflow-y-auto p-5 sm:grid-cols-[minmax(0,260px)_1fr] sm:items-start">
          {/* Card preview column */}
          <div className="mx-auto w-full max-w-[260px]">
            <div className="relative flex aspect-[4/5] w-full items-center justify-center overflow-hidden border border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-950">
              {rendering ? (
                <ShareSpinner label={copy.title} />
              ) : previewUrl ? (
                <img
                  src={previewUrl}
                  alt={copy.previewAlt}
                  className="h-full w-full object-contain"
                />
              ) : renderError ? (
                <span className="px-4 text-center text-xs text-neutral-500 dark:text-neutral-400">
                  {copy.error}
                </span>
              ) : null}
            </div>

            {/* Minimal Light / Dark style toggle */}
            <div className="mt-2.5 flex items-center justify-center gap-5 text-xs">
              <button
                type="button"
                onClick={() => setTheme('light')}
                aria-pressed={theme === 'light'}
                className={
                  theme === 'light'
                    ? 'border-b-2 border-blue-700 pb-0.5 font-semibold text-neutral-950 dark:border-blue-400 dark:text-neutral-50'
                    : 'pb-0.5 text-neutral-500 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-neutral-50'
                }
              >
                {copy.light}
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                aria-pressed={theme === 'dark'}
                className={
                  theme === 'dark'
                    ? 'border-b-2 border-blue-700 pb-0.5 font-semibold text-neutral-950 dark:border-blue-400 dark:text-neutral-50'
                    : 'pb-0.5 text-neutral-500 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-neutral-50'
                }
              >
                {copy.dark}
              </button>
            </div>
          </div>

          {/* Share message + actions column */}
          <div className="flex min-w-0 flex-col gap-4">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                {copy.textLabel}
              </div>
              <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border border-neutral-200 bg-neutral-50 p-3 font-sans text-xs leading-relaxed text-neutral-800 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-200">
                {shareText}
              </pre>
            </div>

            {/* Primary share button (photo + text + link) */}
            <button
              type="button"
              onClick={handleNativeShare}
              disabled={rendering || !blob}
              className="flex w-full items-center justify-center gap-2 bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400"
            >
              <Share2 size={16} strokeWidth={2} />
              <span>{feedback === 'fallback' ? copy.sharedFallback : copy.shareBtn}</span>
            </button>

            {/* Secondary actions */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleDownload}
                disabled={rendering || !blob}
                className="flex items-center justify-center gap-1.5 border border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-900 hover:border-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-100 dark:hover:border-neutral-300 dark:focus-visible:outline-blue-400"
              >
                {feedback === 'downloaded' ? (
                  <>
                    <Check size={14} strokeWidth={2} className="text-blue-700 dark:text-blue-400" />
                    <span>{copy.downloaded}</span>
                  </>
                ) : (
                  <>
                    <Download size={14} strokeWidth={1.75} />
                    <span>{copy.download}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleCopyText}
                className="flex items-center justify-center gap-1.5 border border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-900 hover:border-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-neutral-700 dark:text-neutral-100 dark:hover:border-neutral-300 dark:focus-visible:outline-blue-400"
              >
                {feedback === 'text' ? (
                  <>
                    <Check size={14} strokeWidth={2} className="text-blue-700 dark:text-blue-400" />
                    <span>{copy.copied}</span>
                  </>
                ) : (
                  <>
                    <Copy size={14} strokeWidth={1.75} />
                    <span>{copy.copyText}</span>
                  </>
                )}
              </button>
            </div>

            {url && (
              <button
                type="button"
                onClick={handleCopyLink}
                className="flex items-center justify-center gap-1.5 py-1 text-xs font-medium text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
              >
                {feedback === 'link' ? (
                  <>
                    <Check size={14} strokeWidth={2} className="text-blue-700 dark:text-blue-400" />
                    <span>{copy.copied}</span>
                  </>
                ) : (
                  <>
                    <Link2 size={14} strokeWidth={1.75} />
                    <span>{copy.copyLink}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
