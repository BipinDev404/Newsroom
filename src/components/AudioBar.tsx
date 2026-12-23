import { useEffect, useRef, useState } from 'react';
import { List, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { CATEGORIES, type Category, type Language, type Story, type TabFilter } from '../types';

export type ListenCategory = TabFilter | 'Saved';

interface AudioBarProps {
  lang: Language;
  listenOpen: boolean;
  listenCategory: ListenCategory | null;
  queue: Story[];
  hasSaved: boolean;
  tabLabels: Record<ListenCategory, string>;
  onSelectCategory: (cat: ListenCategory) => void;
  onChangeCategory: () => void;
  onClose: () => void;
}

const COPY = {
  en: {
    chooseTitle: 'Choose a category to listen',
    loadingAudio: 'Preparing audio…',
    playing: 'Playing',
    paused: 'Paused',
    finished: 'Finished',
    empty: 'No stories available in this category.',
    prev: 'Previous',
    next: 'Next',
    play: 'Play',
    pause: 'Pause',
    changeCat: 'Categories',
    close: 'Close player',
  },
  hi: {
    chooseTitle: 'सुनने के लिए श्रेणी चुनें',
    loadingAudio: 'ऑडियो तैयार हो रहा है…',
    playing: 'चल रहा है',
    paused: 'रुका हुआ',
    finished: 'समाप्त',
    empty: 'इस श्रेणी में कोई समाचार नहीं है।',
    prev: 'पिछला',
    next: 'अगला',
    play: 'चलाएं',
    pause: 'रोकें',
    changeCat: 'श्रेणियाँ',
    close: 'प्लेयर बंद करें',
  },
};

function base64ToObjectUrl(base64: string, mimeType: string): string {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

export function AudioBar({
  lang,
  listenOpen,
  listenCategory,
  queue,
  hasSaved,
  tabLabels,
  onSelectCategory,
  onChangeCategory,
  onClose,
}: AudioBarProps) {
  const [index, setIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [displayHeadline, setDisplayHeadline] = useState('');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobCacheRef = useRef<Map<string, { url: string; headline: string }>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<{ url: string; headline: string } | null>>>(new Map());
  const activeRunIdRef = useRef(0);
  const isPlayingRef = useRef(false);

  const copy = COPY[lang];
  const currentStory = listenCategory ? (queue[index] ?? null) : null;

  const stopAllAudio = () => {
    activeRunIdRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  useEffect(() => {
    return () => {
      stopAllAudio();
      for (const entry of blobCacheRef.current.values()) {
        URL.revokeObjectURL(entry.url);
      }
      blobCacheRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!listenOpen || !listenCategory) {
      stopAllAudio();
      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsLoading(false);
      setFinished(false);
      setIndex(0);
      setDisplayHeadline('');
      return;
    }
    setIndex(0);
    setFinished(false);
  }, [listenOpen, listenCategory]);

  const fetchClip = async (
    story: Story,
    clipLang: Language,
  ): Promise<{ url: string; headline: string } | null> => {
    const key = `${story.id}:${clipLang}`;
    const cached = blobCacheRef.current.get(key);
    if (cached) return cached;

    const existing = inFlightRef.current.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: story.id, lang: clipLang }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          audioBase64?: string;
          mimeType?: string;
          headline?: string;
        };
        if (!data.audioBase64) return null;
        const url = base64ToObjectUrl(data.audioBase64, data.mimeType || 'audio/wav');
        const headline =
          data.headline ||
          (clipLang === 'hi' && story.headlineHi ? story.headlineHi : story.headline);
        const entry = { url, headline };

        // Keep up to 24 cached object URLs in memory.
        if (blobCacheRef.current.size >= 24) {
          const firstKey = blobCacheRef.current.keys().next().value;
          if (firstKey) {
            const old = blobCacheRef.current.get(firstKey);
            if (old) URL.revokeObjectURL(old.url);
            blobCacheRef.current.delete(firstKey);
          }
        }
        blobCacheRef.current.set(key, entry);
        return entry;
      } catch {
        return null;
      } finally {
        inFlightRef.current.delete(key);
      }
    })();

    inFlightRef.current.set(key, promise);
    return promise;
  };

  const speakFallback = (story: Story, clipLang: Language, runId: number) => {
    if (!('speechSynthesis' in window)) {
      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsLoading(false);
      return;
    }

    const headline = clipLang === 'hi' && story.headlineHi ? story.headlineHi : story.headline;
    const summary = clipLang === 'hi' && story.summaryHi ? story.summaryHi : story.summaryEn;
    setDisplayHeadline(headline);

    const text = summary ? `${headline}. ${summary}` : headline;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = clipLang === 'hi' ? 'hi-IN' : 'en-IN';
    utterance.rate = 0.98;

    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) =>
      clipLang === 'hi' ? v.lang.toLowerCase().startsWith('hi') : v.lang.toLowerCase().startsWith('en'),
    );
    if (match) utterance.voice = match;

    utterance.onend = () => {
      if (activeRunIdRef.current !== runId) return;
      if (index + 1 < queue.length) {
        setIndex((prev) => prev + 1);
      } else {
        setIsPlaying(false);
        isPlayingRef.current = false;
        setFinished(true);
      }
    };
    utterance.onerror = () => {
      if (activeRunIdRef.current !== runId) return;
      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsLoading(false);
    };

    setIsLoading(false);
    setIsPlaying(true);
    isPlayingRef.current = true;
    window.speechSynthesis.speak(utterance);
  };

  useEffect(() => {
    if (!listenOpen || !listenCategory || !currentStory || finished) return;

    stopAllAudio();
    const runId = activeRunIdRef.current;
    setIsLoading(true);
    setDisplayHeadline(
      lang === 'hi' && currentStory.headlineHi ? currentStory.headlineHi : currentStory.headline,
    );

    void (async () => {
      const clip = await fetchClip(currentStory, lang);
      if (activeRunIdRef.current !== runId) return;

      // Prefetch the next story in the background for smooth continuous playback.
      const nextStory = queue[index + 1];
      if (nextStory) {
        void fetchClip(nextStory, lang);
      }

      if (!clip) {
        speakFallback(currentStory, lang, runId);
        return;
      }

      setDisplayHeadline(clip.headline);
      const audio = audioRef.current;
      if (!audio) return;

      audio.src = clip.url;
      audio.onended = () => {
        if (activeRunIdRef.current !== runId) return;
        if (index + 1 < queue.length) {
          setIndex((prev) => prev + 1);
        } else {
          setIsPlaying(false);
          isPlayingRef.current = false;
          setFinished(true);
        }
      };
      audio.onerror = () => {
        if (activeRunIdRef.current !== runId) return;
        speakFallback(currentStory, lang, runId);
      };

      try {
        await audio.play();
        if (activeRunIdRef.current !== runId) return;
        setIsPlaying(true);
        isPlayingRef.current = true;
      } catch {
        if (activeRunIdRef.current !== runId) return;
        setIsPlaying(false);
        isPlayingRef.current = false;
      } finally {
        if (activeRunIdRef.current === runId) {
          setIsLoading(false);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenOpen, listenCategory, index, lang, currentStory?.id, finished]);

  if (!listenOpen) return null;

  const pickerCategories: ListenCategory[] = [
    'All',
    ...CATEGORIES,
    ...(hasSaved ? (['Saved'] as ListenCategory[]) : []),
  ];

  const handleTogglePlayPause = () => {
    if (finished) {
      setIndex(0);
      setFinished(false);
      return;
    }

    const audio = audioRef.current;
    if (audio && audio.getAttribute('src')) {
      if (audio.paused) {
        void audio.play();
        setIsPlaying(true);
        isPlayingRef.current = true;
      } else {
        audio.pause();
        setIsPlaying(false);
        isPlayingRef.current = false;
      }
      return;
    }

    if ('speechSynthesis' in window) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setIsPlaying(true);
        isPlayingRef.current = true;
      } else if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
        setIsPlaying(false);
        isPlayingRef.current = false;
      } else if (currentStory) {
        const runId = ++activeRunIdRef.current;
        speakFallback(currentStory, lang, runId);
      }
    }
  };

  const handlePrev = () => {
    if (index > 0) {
      setFinished(false);
      setIndex((prev) => prev - 1);
    }
  };

  const handleNext = () => {
    if (index + 1 < queue.length) {
      setFinished(false);
      setIndex((prev) => prev + 1);
    }
  };

  const handleCloseClick = () => {
    stopAllAudio();
    onClose();
  };

  return (
    <section
      aria-label={lang === 'hi' ? 'ऑडियो प्लेयर' : 'Audio player'}
      className="border-b border-neutral-200 py-5 dark:border-neutral-800"
    >
      <audio ref={audioRef} preload="auto" />

      {!listenCategory ? (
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
      ) : queue.length === 0 ? (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-neutral-500 dark:text-neutral-400">{copy.empty}</p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                stopAllAudio();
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
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-4 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-neutral-900 dark:text-neutral-100">
                {tabLabels[listenCategory]}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {index + 1} / {queue.length}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {isLoading
                  ? copy.loadingAudio
                  : finished
                    ? copy.finished
                    : isPlaying
                      ? copy.playing
                      : copy.paused}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  stopAllAudio();
                  onChangeCategory();
                }}
                aria-label={copy.changeCat}
                title={copy.changeCat}
                className="flex items-center gap-1 text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
              >
                <List size={15} strokeWidth={1.75} />
                <span className="hidden sm:inline">{copy.changeCat}</span>
              </button>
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

          <p className="text-sm font-semibold leading-snug text-neutral-950 dark:text-neutral-50">
            {displayHeadline}
          </p>

          <div className="flex items-center gap-4 pt-1">
            <button
              type="button"
              onClick={handlePrev}
              disabled={index === 0}
              aria-label={copy.prev}
              className="flex h-9 w-9 items-center justify-center border border-neutral-300 text-neutral-800 hover:border-blue-700 hover:text-blue-700 disabled:opacity-35 disabled:hover:border-neutral-300 disabled:hover:text-neutral-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400"
            >
              <SkipBack size={16} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleTogglePlayPause}
              aria-label={isPlaying ? copy.pause : copy.play}
              className="flex h-9 items-center gap-2 border border-blue-700 px-4 text-sm font-medium text-blue-700 hover:bg-blue-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-blue-400 dark:text-blue-400 dark:hover:bg-blue-400 dark:hover:text-neutral-950 dark:focus-visible:outline-blue-400"
            >
              {isPlaying ? <Pause size={15} strokeWidth={2} /> : <Play size={15} strokeWidth={2} />}
              <span>{isPlaying ? copy.pause : copy.play}</span>
            </button>

            <button
              type="button"
              onClick={handleNext}
              disabled={index + 1 >= queue.length}
              aria-label={copy.next}
              className="flex h-9 w-9 items-center justify-center border border-neutral-300 text-neutral-800 hover:border-blue-700 hover:text-blue-700 disabled:opacity-35 disabled:hover:border-neutral-300 disabled:hover:text-neutral-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400"
            >
              <SkipForward size={16} strokeWidth={1.75} />
            </button>

            {currentStory && (
              <span className="ml-auto text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {currentStory.source}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
