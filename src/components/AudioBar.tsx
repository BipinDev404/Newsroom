import { useEffect, useRef, useState } from 'react';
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
import { CATEGORIES, type Language, type Story, type TabFilter } from '../types';

export type ListenCategory = TabFilter | 'Saved';

const VOICE_OPTIONS = ['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'] as const;
type VoiceName = (typeof VOICE_OPTIONS)[number];

const SPEED_OPTIONS = [0.85, 1, 1.25, 1.5] as const;

const VOICE_LABELS: Record<Language, Record<VoiceName, string>> = {
  en: {
    Zephyr: 'Zephyr (Soft)',
    Kore: 'Kore (Clear)',
    Puck: 'Puck (Bright)',
    Charon: 'Charon (Deep)',
    Fenrir: 'Fenrir (Warm)',
  },
  hi: {
    Zephyr: 'ज़ेफ़िर (सौम्य)',
    Kore: 'कोर (स्पष्ट)',
    Puck: 'पक (सहज)',
    Charon: 'कैरोन (गंभीर)',
    Fenrir: 'फेनरिर (शांत)',
  },
};

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;

const DEFAULT_VOICE: Record<Language, VoiceName> = {
  en: 'Zephyr',
  hi: 'Kore',
};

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
    empty: 'No stories available in this category.',
    prev: 'Previous',
    next: 'Next',
    play: 'Play',
    pause: 'Pause',
    open: 'Open',
    like: 'Like',
    dislike: 'Dislike',
    save: 'Save',
    saved: 'Saved',
    voice: 'Voice',
    speed: 'Speed',
    changeCat: 'Categories',
    close: 'Close player',
    audioError: 'Audio unavailable. Tap play to retry.',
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
    open: 'खोलें',
    like: 'पसंद',
    dislike: 'नापसंद',
    save: 'सहेजें',
    saved: 'सहेजा गया',
    voice: 'आवाज़',
    speed: 'गति',
    changeCat: 'श्रेणियाँ',
    close: 'प्लेयर बंद करें',
    audioError: 'ऑडियो उपलब्ध नहीं है। पुनः चलाने के लिए प्ले दबाएं।',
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

function loadStoredVoice(lang: Language): VoiceName {
  try {
    const raw = window.localStorage.getItem(`newsroom-voice-${lang}`);
    if (raw && (VOICE_OPTIONS as readonly string[]).includes(raw)) {
      return raw as VoiceName;
    }
  } catch {
    // Ignore storage errors.
  }
  return DEFAULT_VOICE[lang];
}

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

export function AudioBar({
  lang,
  listenOpen,
  listenCategory,
  queue,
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
  const [index, setIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [displayHeadline, setDisplayHeadline] = useState('');
  const [speed, setSpeed] = useState<number>(() => loadStoredSpeed());
  const [voicesByLang, setVoicesByLang] = useState<Record<Language, VoiceName>>(() => ({
    en: loadStoredVoice('en'),
    hi: loadStoredVoice('hi'),
  }));

  const activeVoice = voicesByLang[lang];

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobCacheRef = useRef<Map<string, { url: string; headline: string }>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<{ url: string; headline: string } | null>>>(new Map());
  const activeRunIdRef = useRef(0);
  const ttsCooldownUntilRef = useRef(0);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const queueRef = useRef<Story[]>(queue);
  const indexRef = useRef(index);

  queueRef.current = queue;
  indexRef.current = index;

  const copy = COPY[lang];
  const currentStory = listenCategory ? (queue[index] ?? null) : null;
  const currentVote = currentStory ? votes[currentStory.id] : undefined;
  const currentSaved = currentStory ? savedIds.has(currentStory.id) : false;
  const safeOriginalUrl = currentStory ? getSafeHref(currentStory.url) : null;

  const stopAllAudio = () => {
    activeRunIdRef.current += 1;
    utteranceRef.current = null;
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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const updateVoices = () => {
        voicesRef.current = window.speechSynthesis.getVoices();
      };
      updateVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', updateVoices);
      return () => {
        window.speechSynthesis.removeEventListener?.('voiceschanged', updateVoices);
        stopAllAudio();
        for (const entry of blobCacheRef.current.values()) {
          URL.revokeObjectURL(entry.url);
        }
        blobCacheRef.current.clear();
      };
    }
    return () => {
      stopAllAudio();
      for (const entry of blobCacheRef.current.values()) {
        URL.revokeObjectURL(entry.url);
      }
      blobCacheRef.current.clear();
    };
  }, []);

  // Apply speed changes immediately without reloading audio.
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = speed;
      if ('preservesPitch' in audio) {
        (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
      }
    }
  }, [speed]);

  useEffect(() => {
    if (!listenOpen || !listenCategory) {
      stopAllAudio();
      setIsPlaying(false);
      setIsLoading(false);
      setFinished(false);
      setAudioError(false);
      setIndex(0);
      setDisplayHeadline('');
      onActiveStoryChange?.(null);
      return;
    }
    const targetIdx = startStoryId ? queue.findIndex((s) => s.id === startStoryId) : -1;
    setIndex(targetIdx >= 0 ? targetIdx : 0);
    setFinished(false);
    setAudioError(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenOpen, listenCategory, startStoryId, playToken]);

  useEffect(() => {
    if (!listenOpen || !listenCategory) {
      onActiveStoryChange?.(null);
      return;
    }
    onActiveStoryChange?.(currentStory?.id ?? null);
  }, [listenOpen, listenCategory, currentStory?.id, onActiveStoryChange]);

  const handleSpeedChange = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    try {
      window.localStorage.setItem('newsroom-audio-speed', String(nextSpeed));
    } catch {
      // Ignore storage errors.
    }
  };

  const handleVoiceChange = (nextVoice: VoiceName) => {
    setVoicesByLang((prev) => ({ ...prev, [lang]: nextVoice }));
    try {
      window.localStorage.setItem(`newsroom-voice-${lang}`, nextVoice);
    } catch {
      // Ignore storage errors.
    }
  };

  const fetchClip = async (
    story: Story,
    clipLang: Language,
    clipVoice: VoiceName,
  ): Promise<{ url: string; headline: string } | null> => {
    const key = `${story.id}:${clipLang}:${clipVoice}`;
    const cached = blobCacheRef.current.get(key);
    if (cached) return cached;

    const existing = inFlightRef.current.get(key);
    if (existing) return existing;

    if (Date.now() < ttsCooldownUntilRef.current) {
      return null;
    }

    const promise = (async () => {
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: story.id, lang: clipLang, voice: clipVoice }),
        });
        if (res.status === 429) {
          ttsCooldownUntilRef.current = Date.now() + 15 * 1000;
          return null;
        }
        if (!res.ok) return null;
        const data = (await res.json()) as {
          audioBase64?: string;
          mimeType?: string;
          headline?: string;
        };
        if (!data.audioBase64) return null;
        const url = base64ToObjectUrl(data.audioBase64, data.mimeType || 'audio/mpeg');
        const headline =
          data.headline && (clipLang !== 'hi' || DEVANAGARI_RE.test(data.headline))
            ? data.headline
            : clipLang === 'hi' && DEVANAGARI_RE.test(story.headlineHi)
              ? story.headlineHi
              : story.headline;
        const entry = { url, headline };

        if (blobCacheRef.current.size >= 28) {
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

  const advanceToNextOrFinish = () => {
    const nextIdx = indexRef.current + 1;
    if (nextIdx < queueRef.current.length) {
      setIndex(nextIdx);
    } else {
      setIsPlaying(false);
      setFinished(true);
    }
  };

  const speakFallback = async (story: Story, clipLang: Language, runId: number) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      if (activeRunIdRef.current === runId) {
        setIsPlaying(false);
        setIsLoading(false);
        setAudioError(true);
      }
      return;
    }

    let headline =
      clipLang === 'hi' && DEVANAGARI_RE.test(story.headlineHi)
        ? story.headlineHi
        : story.headline;
    let summary =
      clipLang === 'hi' && DEVANAGARI_RE.test(story.summaryHi)
        ? story.summaryHi
        : story.summaryEn;

    if (
      clipLang === 'hi' &&
      (!DEVANAGARI_RE.test(headline) || (story.summaryEn.trim() && !DEVANAGARI_RE.test(summary)))
    ) {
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
        if (activeRunIdRef.current !== runId) return;
        if (res.ok) {
          const data = (await res.json()) as {
            translations?: Record<string, { headlineHi?: string; summaryHi?: string }>;
          };
          const translated = data.translations?.[story.id];
          if (translated?.headlineHi && DEVANAGARI_RE.test(translated.headlineHi)) {
            headline = translated.headlineHi;
          }
          if (translated?.summaryHi && DEVANAGARI_RE.test(translated.summaryHi)) {
            summary = translated.summaryHi;
          }
        }
      } catch {
        // Proceed with best available text.
      }
    }

    if (activeRunIdRef.current !== runId) return;
    setDisplayHeadline(headline);

    const hasHindiText = DEVANAGARI_RE.test(headline) || DEVANAGARI_RE.test(summary);
    const useHindiVoice = clipLang === 'hi' && hasHindiText;
    const separator = useHindiVoice ? '। ' : '. ';
    const cleanText = summary ? `${headline}${separator}${summary}` : headline;
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = useHindiVoice ? 'hi-IN' : 'en-IN';
    utterance.rate = speed;

    const loaded = voicesRef.current.length > 0 ? voicesRef.current : window.speechSynthesis.getVoices();
    const candidates = loaded
      .filter((v) =>
        useHindiVoice ? v.lang.toLowerCase().startsWith('hi') : v.lang.toLowerCase().startsWith('en'),
      )
      .sort((a, b) => {
        const score = (v: SpeechSynthesisVoice) => {
          const name = v.name.toLowerCase();
          let pts = 0;
          if (/natural|neural|online|premium|enhanced/i.test(name)) pts += 4;
          if (/google/i.test(name)) pts += 3;
          if (/samantha|daniel|lekha|rishi|heera|kalpana|swara|madhur|neerja/i.test(name)) pts += 2;
          if (!useHindiVoice && /en-(in|us|gb)/i.test(v.lang)) pts += 1;
          if (useHindiVoice && /hi-in/i.test(v.lang)) pts += 1;
          return pts;
        };
        return score(b) - score(a);
      });

    if (candidates.length > 0) {
      const voiceIdx = VOICE_OPTIONS.indexOf(activeVoice);
      const picked = candidates[Math.max(0, voiceIdx) % candidates.length];
      utterance.voice = picked;
    }

    utterance.onend = () => {
      if (activeRunIdRef.current !== runId) return;
      utteranceRef.current = null;
      advanceToNextOrFinish();
    };
    utterance.onerror = () => {
      if (activeRunIdRef.current !== runId) return;
      utteranceRef.current = null;
      setIsPlaying(false);
      setIsLoading(false);
      setAudioError(true);
    };

    try {
      window.speechSynthesis.cancel();
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      utteranceRef.current = utterance;
      setIsLoading(false);
      setAudioError(false);
      setIsPlaying(true);
      window.speechSynthesis.speak(utterance);
    } catch {
      setIsPlaying(false);
      setIsLoading(false);
      setAudioError(true);
    }
  };

  useEffect(() => {
    if (!listenOpen || !listenCategory || !currentStory || finished) return;

    stopAllAudio();
    const runId = activeRunIdRef.current;
    setIsLoading(true);
    setAudioError(false);
    setDisplayHeadline(
      lang === 'hi' && DEVANAGARI_RE.test(currentStory.headlineHi)
        ? currentStory.headlineHi
        : currentStory.headline,
    );

    void (async () => {
      const clip = await fetchClip(currentStory, lang, activeVoice);
      if (activeRunIdRef.current !== runId) return;

      if (!clip) {
        await speakFallback(currentStory, lang, runId);
        return;
      }

      setDisplayHeadline(clip.headline);
      const audio = audioRef.current;
      if (!audio) return;

      audio.src = clip.url;
      audio.playbackRate = speed;
      if ('preservesPitch' in audio) {
        (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
      }
      audio.onended = () => {
        if (activeRunIdRef.current !== runId) return;
        advanceToNextOrFinish();
      };
      audio.onerror = () => {
        if (activeRunIdRef.current !== runId) return;
        void speakFallback(currentStory, lang, runId);
      };

      try {
        await audio.play();
        if (activeRunIdRef.current !== runId) return;
        setIsPlaying(true);
        setAudioError(false);
      } catch {
        if (activeRunIdRef.current !== runId) return;
        setIsPlaying(false);
        setAudioError(true);
      } finally {
        if (activeRunIdRef.current === runId) {
          setIsLoading(false);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenOpen, listenCategory, index, lang, activeVoice, currentStory?.id, finished]);

  if (!listenOpen) return null;

  const pickerCategories: ListenCategory[] = [
    'All',
    ...CATEGORIES,
    ...(hasSaved ? (['Saved'] as ListenCategory[]) : []),
  ];

  const handleTogglePlayPause = () => {
    setAudioError(false);
    if (finished) {
      setIndex(0);
      setFinished(false);
      return;
    }

    const audio = audioRef.current;
    if (audio && audio.getAttribute('src')) {
      if (audio.paused) {
        void audio
          .play()
          .then(() => {
            setIsPlaying(true);
            setAudioError(false);
          })
          .catch(() => {
            setIsPlaying(false);
            if (currentStory) {
              const runId = ++activeRunIdRef.current;
              void speakFallback(currentStory, lang, runId);
            } else {
              setAudioError(true);
            }
          });
      } else {
        audio.pause();
        setIsPlaying(false);
      }
      return;
    }

    if ('speechSynthesis' in window) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setIsPlaying(true);
      } else if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
        setIsPlaying(false);
      } else if (currentStory) {
        const runId = ++activeRunIdRef.current;
        setIsLoading(true);
        void (async () => {
          ttsCooldownUntilRef.current = 0;
          const clip = await fetchClip(currentStory, lang, activeVoice);
          if (activeRunIdRef.current !== runId) return;
          if (clip && audioRef.current) {
            const el = audioRef.current;
            setDisplayHeadline(clip.headline);
            el.src = clip.url;
            el.playbackRate = speed;
            el.onended = () => {
              if (activeRunIdRef.current !== runId) return;
              advanceToNextOrFinish();
            };
            try {
              await el.play();
              if (activeRunIdRef.current !== runId) return;
              setIsPlaying(true);
              setIsLoading(false);
              return;
            } catch {
              // Fall back to speech synthesis below.
            }
          }
          await speakFallback(currentStory, lang, runId);
        })();
      }
    } else if (currentStory) {
      setAudioError(true);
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
        <div className="space-y-4">
          {/* Row 1: Status metadata & category/close actions */}
          <div className="flex items-center justify-between gap-4 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold text-neutral-950 dark:text-neutral-50">
                {tabLabels[listenCategory]}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {index + 1} / {queue.length}
              </span>
              {currentStory && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{currentStory.source}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              {isLoading ? (
                <span
                  role="status"
                  aria-label={copy.loadingAudio}
                  className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-neutral-300 border-t-blue-700 dark:border-neutral-700 dark:border-t-blue-400"
                />
              ) : (
                <span>
                  {finished
                    ? copy.finished
                    : isPlaying
                      ? copy.playing
                      : copy.paused}
                </span>
              )}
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
                className="flex items-center gap-1.5 text-neutral-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-400 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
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

          {/* Row 2: Now playing headline */}
          <p className="text-base font-semibold leading-snug text-neutral-950 dark:text-neutral-50 sm:text-lg [text-wrap:balance]">
            {displayHeadline}
          </p>

          {audioError && !isLoading && !isPlaying && (
            <p role="alert" className="text-xs text-blue-700 dark:text-blue-400">
              {copy.audioError}
            </p>
          )}

          {/* Row 3: Playback controls + Open article + Like / Dislike / Save */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handlePrev}
                disabled={index === 0}
                aria-label={copy.prev}
                title={copy.prev}
                className="flex h-9 w-9 items-center justify-center border border-neutral-300 text-neutral-800 hover:border-blue-700 hover:text-blue-700 disabled:opacity-35 disabled:hover:border-neutral-300 disabled:hover:text-neutral-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-blue-400 dark:hover:text-blue-400"
              >
                <SkipBack size={15} strokeWidth={1.75} />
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

          {/* Row 4: Voice & Speed selectors */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-neutral-100 pt-3 text-xs text-neutral-500 dark:border-neutral-800/80 dark:text-neutral-400">
            <label className="flex items-center gap-2 whitespace-nowrap">
              <span>{copy.voice}</span>
              <select
                value={activeVoice}
                onChange={(e) => handleVoiceChange(e.target.value as VoiceName)}
                className="border-b border-neutral-300 bg-transparent py-1 pr-1 text-xs font-medium text-neutral-950 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:focus:border-blue-400"
              >
                {VOICE_OPTIONS.map((v) => (
                  <option key={v} value={v} className="bg-white text-neutral-950 dark:bg-neutral-950 dark:text-neutral-50">
                    {VOICE_LABELS[lang][v]}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 whitespace-nowrap tabular-nums">
              <span>{copy.speed}</span>
              <select
                value={speed}
                onChange={(e) => handleSpeedChange(Number(e.target.value))}
                className="border-b border-neutral-300 bg-transparent py-1 pr-1 text-xs font-medium text-neutral-950 focus:border-blue-700 focus:outline-none dark:border-neutral-700 dark:text-neutral-50 dark:focus:border-blue-400"
              >
                {SPEED_OPTIONS.map((rate) => (
                  <option key={rate} value={rate} className="bg-white text-neutral-950 dark:bg-neutral-950 dark:text-neutral-50">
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
