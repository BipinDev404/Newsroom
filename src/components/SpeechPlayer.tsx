import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Pause, Play } from 'lucide-react';
import { detectSpeechLang, normalizeSpeechText, type SpeechItem } from '../lib/sentences';
import type { Language } from '../types';

export const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5] as const;

const MAX_CLIENT_BLOB_CACHE = 45;

interface SpeechContextValue {
  queue: SpeechItem[];
  queueIndex: number;
  activeItem: SpeechItem | null;
  activeSentenceId: string | null;
  activeStoryId: string | null;
  isPlaying: boolean;
  isLoading: boolean;
  finished: boolean;
  error: string | null;
  speed: number;
  setSpeed: (nextSpeed: number) => void;
  playSentence: (item: SpeechItem) => void;
  playQueue: (items: SpeechItem[], startIndex?: number) => void;
  togglePlayPause: () => void;
  playNext: () => void;
  playPrev: () => void;
  stop: () => void;
  clearError: () => void;
}

const SpeechContext = createContext<SpeechContextValue | null>(null);

function loadStoredSpeed(): number {
  try {
    const raw = Number(window.localStorage.getItem('newsroom-audio-speed'));
    if ((SPEED_OPTIONS as readonly number[]).includes(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return 1;
}

function base64ToObjectUrl(base64: string, mimeType: string): string {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

function escapeSelectorAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function friendlyFallbackError(lang: Language): string {
  return lang === 'hi'
    ? 'अभी ऑडियो उपलब्ध नहीं है। कृपया थोड़ी देर बाद फिर से प्ले दबाएं।'
    : 'Audio is unavailable right now. Please tap play to try again.';
}

function applyPlaybackRate(audio: HTMLAudioElement, rate: number): void {
  audio.playbackRate = rate;
  if ('preservesPitch' in audio) {
    (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
  }
}

export function SpeechProvider({
  lang,
  children,
}: {
  lang: Language;
  children: ReactNode;
}) {
  const [queue, setQueue] = useState<SpeechItem[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [speed, setSpeedState] = useState<number>(() => loadStoredSpeed());

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<{ url: string } | { error: string }>>>(new Map());
  const activeRunIdRef = useRef(0);
  const queueRef = useRef<SpeechItem[]>([]);
  const queueIndexRef = useRef<number>(-1);
  const speedRef = useRef<number>(speed);
  const uiLangRef = useRef<Language>(lang);
  const currentUrlRef = useRef<string | null>(null);

  queueRef.current = queue;
  queueIndexRef.current = queueIndex;
  speedRef.current = speed;
  uiLangRef.current = lang;

  const activeItem = queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;
  const activeSentenceId = activeItem?.id ?? null;
  const activeStoryId = activeItem?.storyId ?? null;

  const clearElement = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    currentUrlRef.current = null;
  }, []);

  // Revoke cached object URLs on unmount.
  useEffect(() => {
    return () => {
      activeRunIdRef.current += 1;
      clearElement();
      for (const url of blobCacheRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      blobCacheRef.current.clear();
    };
  }, [clearElement]);

  // Apply speed changes immediately without re-fetching audio.
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      applyPlaybackRate(audio, speed);
    }
  }, [speed]);

  const setSpeed = useCallback((nextSpeed: number) => {
    if (!(SPEED_OPTIONS as readonly number[]).includes(nextSpeed)) return;
    setSpeedState(nextSpeed);
    try {
      window.localStorage.setItem('newsroom-audio-speed', String(nextSpeed));
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const fetchSentenceAudio = useCallback(
    async (item: SpeechItem): Promise<{ url: string } | { error: string }> => {
      const cleanText = normalizeSpeechText(item.text);
      const detectedLang = detectSpeechLang(cleanText, item.lang || uiLangRef.current);
      if (!cleanText) {
        return { error: friendlyFallbackError(detectedLang) };
      }

      const key = `${detectedLang}:${cleanText}`;
      const cached = blobCacheRef.current.get(key);
      if (cached) {
        // Refresh LRU order.
        blobCacheRef.current.delete(key);
        blobCacheRef.current.set(key, cached);
        return { url: cached };
      }

      const existing = inFlightRef.current.get(key);
      if (existing) {
        return existing;
      }

      const promise = (async (): Promise<{ url: string } | { error: string }> => {
        try {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: cleanText, lang: detectedLang }),
          });

          const data = (await res.json().catch(() => ({}))) as {
            audioBase64?: string;
            mimeType?: string;
            error?: string;
          };

          if (!res.ok) {
            return {
              error:
                typeof data.error === 'string' && data.error.trim()
                  ? data.error
                  : res.status === 429
                    ? detectedLang === 'hi'
                      ? 'ऑडियो सीमा पूरी हो गई है। कृपया थोड़ी देर बाद फिर प्रयास करें।'
                      : 'Audio limit reached. Please wait a moment and try again.'
                    : friendlyFallbackError(detectedLang),
            };
          }

          if (!data.audioBase64) {
            return { error: friendlyFallbackError(detectedLang) };
          }

          const url = base64ToObjectUrl(data.audioBase64, data.mimeType || 'audio/wav');
          if (blobCacheRef.current.size >= MAX_CLIENT_BLOB_CACHE) {
            const oldestKey = blobCacheRef.current.keys().next().value;
            if (oldestKey) {
              const oldUrl = blobCacheRef.current.get(oldestKey);
              if (oldUrl && oldUrl !== currentUrlRef.current) {
                URL.revokeObjectURL(oldUrl);
              }
              blobCacheRef.current.delete(oldestKey);
            }
          }
          blobCacheRef.current.set(key, url);
          return { url };
        } catch {
          return { error: friendlyFallbackError(detectedLang) };
        } finally {
          inFlightRef.current.delete(key);
        }
      })();

      inFlightRef.current.set(key, promise);
      return promise;
    },
    [],
  );

  const scrollToSentence = useCallback((sentenceId: string) => {
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-speech-id="${escapeSelectorAttr(sentenceId)}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, []);

  const playAtIndex = useCallback(
    (items: SpeechItem[], targetIndex: number, shouldScroll: boolean) => {
      const item = items[targetIndex];
      if (!item) return;

      const runId = ++activeRunIdRef.current;
      clearElement();
      setQueue(items);
      setQueueIndex(targetIndex);
      setFinished(false);
      setError(null);
      setIsLoading(true);
      setIsPlaying(false);

      if (shouldScroll) {
        scrollToSentence(item.id);
      }

      void (async () => {
        const result = await fetchSentenceAudio(item);
        if (activeRunIdRef.current !== runId) return;

        if ('error' in result) {
          setIsLoading(false);
          setIsPlaying(false);
          setError(result.error);
          return;
        }

        const audio = audioRef.current;
        if (!audio) {
          setIsLoading(false);
          return;
        }

        currentUrlRef.current = result.url;
        audio.src = result.url;
        applyPlaybackRate(audio, speedRef.current);

        audio.onended = () => {
          if (activeRunIdRef.current !== runId) return;
          const nextIdx = queueIndexRef.current + 1;
          if (nextIdx < queueRef.current.length) {
            playAtIndex(queueRef.current, nextIdx, true);
          } else {
            setIsPlaying(false);
            setFinished(true);
          }
        };

        audio.onerror = () => {
          if (activeRunIdRef.current !== runId) return;
          setIsLoading(false);
          setIsPlaying(false);
          setError(friendlyFallbackError(detectSpeechLang(item.text, item.lang || uiLangRef.current)));
        };

        try {
          await audio.play();
          if (activeRunIdRef.current !== runId) return;
          setIsPlaying(true);
          setIsLoading(false);
          setError(null);
        } catch {
          if (activeRunIdRef.current !== runId) return;
          setIsPlaying(false);
          setIsLoading(false);
          setError(friendlyFallbackError(detectSpeechLang(item.text, item.lang || uiLangRef.current)));
        }
      })();
    },
    [clearElement, fetchSentenceAudio, scrollToSentence],
  );

  const togglePlayPause = useCallback(() => {
    setError(null);
    const items = queueRef.current;
    const idx = queueIndexRef.current;

    if (items.length === 0) return;

    if (finished || idx < 0 || idx >= items.length) {
      playAtIndex(items, 0, true);
      return;
    }

    const audio = audioRef.current;
    if (audio && audio.getAttribute('src')) {
      if (audio.paused) {
        applyPlaybackRate(audio, speedRef.current);
        void audio
          .play()
          .then(() => {
            setIsPlaying(true);
            setError(null);
          })
          .catch(() => {
            playAtIndex(items, idx, false);
          });
      } else {
        audio.pause();
        setIsPlaying(false);
      }
      return;
    }

    playAtIndex(items, idx, true);
  }, [finished, playAtIndex]);

  const playSentence = useCallback(
    (item: SpeechItem) => {
      const current = queueIndexRef.current >= 0 ? queueRef.current[queueIndexRef.current] : null;
      if (current && current.id === item.id) {
        if (isLoading) return;
        const audio = audioRef.current;
        if (audio && audio.getAttribute('src') && !finished) {
          if (audio.paused) {
            setError(null);
            applyPlaybackRate(audio, speedRef.current);
            void audio
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => playAtIndex([item], 0, false));
          } else {
            audio.pause();
            setIsPlaying(false);
          }
          return;
        }
      }
      playAtIndex([item], 0, false);
    },
    [finished, isLoading, playAtIndex],
  );

  const playQueue = useCallback(
    (items: SpeechItem[], startIndex = 0) => {
      if (items.length === 0) return;
      const clamped = Math.max(0, Math.min(startIndex, items.length - 1));
      playAtIndex(items, clamped, true);
    },
    [playAtIndex],
  );

  const playNext = useCallback(() => {
    const items = queueRef.current;
    const nextIdx = queueIndexRef.current + 1;
    if (nextIdx < items.length) {
      playAtIndex(items, nextIdx, true);
    }
  }, [playAtIndex]);

  const playPrev = useCallback(() => {
    const items = queueRef.current;
    const prevIdx = queueIndexRef.current - 1;
    if (prevIdx >= 0) {
      playAtIndex(items, prevIdx, true);
    }
  }, [playAtIndex]);

  const stop = useCallback(() => {
    activeRunIdRef.current += 1;
    clearElement();
    setQueue([]);
    setQueueIndex(-1);
    setIsPlaying(false);
    setIsLoading(false);
    setFinished(false);
    setError(null);
  }, [clearElement]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const value = useMemo<SpeechContextValue>(
    () => ({
      queue,
      queueIndex,
      activeItem,
      activeSentenceId,
      activeStoryId,
      isPlaying,
      isLoading,
      finished,
      error,
      speed,
      setSpeed,
      playSentence,
      playQueue,
      togglePlayPause,
      playNext,
      playPrev,
      stop,
      clearError,
    }),
    [
      queue,
      queueIndex,
      activeItem,
      activeSentenceId,
      activeStoryId,
      isPlaying,
      isLoading,
      finished,
      error,
      speed,
      setSpeed,
      playSentence,
      playQueue,
      togglePlayPause,
      playNext,
      playPrev,
      stop,
      clearError,
    ],
  );

  return (
    <SpeechContext.Provider value={value}>
      <audio ref={audioRef} preload="none" className="hidden" />
      {children}
    </SpeechContext.Provider>
  );
}

export function useSpeech(): SpeechContextValue {
  const ctx = useContext(SpeechContext);
  if (!ctx) {
    throw new Error('useSpeech must be used inside <SpeechProvider>.');
  }
  return ctx;
}

export function SentenceListenButton({
  item,
  uiLang,
  className = '',
}: {
  item: SpeechItem;
  uiLang: Language;
  className?: string;
}) {
  const { activeSentenceId, isPlaying, isLoading, playSentence } = useSpeech();
  const isActive = activeSentenceId === item.id;
  const label = isActive && isLoading
    ? uiLang === 'hi'
      ? 'ऑडियो तैयार हो रहा है'
      : 'Generating audio'
    : isActive && isPlaying
      ? uiLang === 'hi'
        ? 'वाक्य रोकें'
        : 'Pause sentence'
      : uiLang === 'hi'
        ? 'वाक्य सुनें'
        : 'Listen to sentence';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        playSentence(item);
      }}
      aria-label={label}
      title={label}
      aria-pressed={isActive && isPlaying}
      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center align-middle transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 dark:focus-visible:outline-blue-400 ${
        isActive
          ? 'text-blue-700 dark:text-blue-400'
          : 'text-neutral-400 hover:text-blue-700 dark:text-neutral-500 dark:hover:text-blue-400'
      } ${className}`}
    >
      {isActive && isLoading ? (
        <span
          role="status"
          aria-label={label}
          className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400"
        />
      ) : isActive && isPlaying ? (
        <Pause size={12} strokeWidth={2.25} fill="currentColor" />
      ) : (
        <Play size={12} strokeWidth={2.25} fill="currentColor" />
      )}
    </button>
  );
}
