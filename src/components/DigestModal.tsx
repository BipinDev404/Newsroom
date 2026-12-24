import { useEffect } from 'react';
import { Headphones, X } from 'lucide-react';
import type { Category, Language, Story } from '../types';
import { NewsImage } from './NewsImage';

interface DigestModalProps {
  open: boolean;
  stories: Story[];
  uiLang: Language;
  categoryLabels: Record<Category, string>;
  onClose: () => void;
  onOpenStory: (story: Story) => void;
  onListenDigest: (stories: Story[]) => void;
}

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;

function getDigestTitle(lang: Language): { title: string; listen: string; close: string; empty: string } {
  const hour = new Date().getHours();
  if (lang === 'hi') {
    const title = hour < 12 ? 'सुबह की मुख्य 5 खबरें' : hour < 17 ? 'आज की मुख्य 5 खबरें' : 'शाम की मुख्य 5 खबरें';
    return {
      title,
      listen: 'सभी 5 सुनें',
      close: 'बंद करें',
      empty: 'अभी कोई समाचार उपलब्ध नहीं है।',
    };
  }
  const title = hour < 12 ? 'Morning Top 5' : hour < 17 ? 'Daily Top 5' : 'Evening Top 5';
  return {
    title,
    listen: 'Listen to brief',
    close: 'Close',
    empty: 'No stories available right now.',
  };
}

export function DigestModal({
  open,
  stories,
  uiLang,
  categoryLabels,
  onClose,
  onOpenStory,
  onListenDigest,
}: DigestModalProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  const copy = getDigestTitle(uiLang);
  const topFive = stories.slice(0, 5);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="digest-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-xl flex-col border-t border-neutral-200 bg-white dark:border-neutral-800 dark:bg-[#0a0a0a] sm:border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
          <h3
            id="digest-modal-title"
            className="text-sm font-semibold tracking-tight text-neutral-950 dark:text-neutral-50"
          >
            {copy.title}
          </h3>
          <div className="flex items-center gap-3">
            {topFive.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onListenDigest(topFive);
                }}
                className="flex items-center gap-1.5 bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400"
              >
                <Headphones size={13} strokeWidth={2} />
                <span>{copy.listen}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={copy.close}
              className="p-1 text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-neutral-50 dark:focus-visible:outline-blue-400"
            >
              <X size={18} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto px-5 py-2">
          {topFive.length === 0 ? (
            <p className="py-10 text-sm text-neutral-500 dark:text-neutral-400">{copy.empty}</p>
          ) : (
            <ol className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {topFive.map((story, idx) => {
                const headline = uiLang === 'hi' && DEVANAGARI_RE.test(story.headlineHi) ? story.headlineHi : story.headline;
                const summary = uiLang === 'hi' && DEVANAGARI_RE.test(story.summaryHi) ? story.summaryHi : story.summaryEn;
                return (
                  <li key={story.id} className="py-4">
                    <button
                      type="button"
                      onClick={() => {
                        onOpenStory(story);
                      }}
                      className="flex w-full items-start gap-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:focus-visible:outline-blue-400"
                    >
                      <span className="mt-0.5 w-5 shrink-0 text-sm font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {idx + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11px] font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                          {categoryLabels[story.category]} · {story.source}
                        </span>
                        <span className="mt-1 block text-base font-bold leading-snug text-neutral-950 hover:text-blue-700 dark:text-neutral-50 dark:hover:text-blue-400">
                          {headline}
                        </span>
                        {summary && (
                          <span className="mt-1 block line-clamp-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
                            {summary}
                          </span>
                        )}
                      </span>
                      <NewsImage src={story.imageUrl} alt={headline} variant="thumb" />
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
