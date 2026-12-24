import { useEffect, useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';
import type { Language } from '../types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function PWAInstallButton({ lang }: { lang: Language }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  const label = lang === 'hi' ? 'ऐप इंस्टॉल करें' : 'Install';
  const iosTitle = lang === 'hi' ? 'होम स्क्रीन पर जोड़ें' : 'Add to Home Screen';
  const iosBody =
    lang === 'hi'
      ? 'Safari में Share बटन दबाएँ, फिर "Add to Home Screen" चुनें।'
      : 'Tap the Share button in Safari, then choose "Add to Home Screen".';
  const closeLabel = lang === 'hi' ? 'बंद करें' : 'Close';

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label={label}
        title={label}
        className="flex h-8 items-center justify-center gap-1 px-1.5 text-xs font-medium text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
      >
        <Download size={16} strokeWidth={1.75} />
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label={label}
          title={label}
          className="flex h-8 items-center justify-center px-1.5 text-neutral-700 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-neutral-300 dark:hover:text-blue-400 dark:focus-visible:outline-blue-400"
        >
          <Download size={16} strokeWidth={1.75} />
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm border-t border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-[#0a0a0a] sm:border"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-neutral-950 dark:text-neutral-50">
                  {iosTitle}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label={closeLabel}
                  className="p-1 text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-neutral-50"
                >
                  <X size={16} strokeWidth={1.75} />
                </button>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
                {iosBody}
              </p>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineBanner({ lang }: { lang: Language }) {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 border-b border-neutral-200 bg-neutral-100 px-4 py-2 text-xs text-neutral-800 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
    >
      <WifiOff size={14} strokeWidth={1.75} />
      <span>
        {lang === 'hi'
          ? 'ऑफ़लाइन — सहेजे गए समाचार दिखाए जा रहे हैं।'
          : 'Offline — showing cached news.'}
      </span>
    </div>
  );
}
