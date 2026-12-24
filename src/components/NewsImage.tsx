import { useEffect, useMemo, useState } from 'react';

interface NewsImageProps {
  src?: string;
  alt: string;
  variant?: 'hero' | 'detail' | 'thumb';
  priority?: boolean;
  onClick?: () => void;
}

function buildImageCandidates(rawSrc: string | undefined): string[] {
  if (!rawSrc || !/^https?:\/\//i.test(rawSrc)) return [];
  const candidates: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  let host = '';
  try {
    host = new URL(rawSrc).hostname.toLowerCase();
  } catch {
    return [];
  }

  const proxyUrl = `/api/image-proxy?url=${encodeURIComponent(rawSrc)}`;
  const prefersProxy =
    host === 'ndtvimg.com' ||
    host.endsWith('.ndtvimg.com');

  if (prefersProxy) {
    pushUnique(proxyUrl);
    pushUnique(rawSrc);
    return candidates;
  }

  pushUnique(rawSrc);

  // If a Phys.org high-res photo isn't published for an older article, fall back to its RSS thumbnail.
  if (/^https?:\/\/scx2\.b-cdn\.net\/gfx\/news\/hires\//i.test(rawSrc)) {
    const tmb = rawSrc.replace(/^https?:\/\/scx2\.b-cdn\.net\/gfx\/news\/hires\//i, 'https://scx1.b-cdn.net/csz/news/tmb/');
    pushUnique(tmb);
  }

  // If BBC 800px isn't available for an item, fall back to 624px.
  if (/^https?:\/\/ichef\.bbci\.co\.uk\/(?:ace\/standard|news)\/800\//i.test(rawSrc)) {
    pushUnique(rawSrc.replace('/800/', '/624/'));
  }

  pushUnique(proxyUrl);
  return candidates;
}

export function NewsImage({
  src,
  alt,
  variant = 'hero',
  priority = false,
  onClick,
}: NewsImageProps) {
  const candidates = useMemo(() => buildImageCandidates(src), [src]);
  const [attemptIdx, setAttemptIdx] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setAttemptIdx(0);
    setLoaded(false);
  }, [src]);

  const activeSrc = candidates[attemptIdx];
  if (!activeSrc) return null;

  const advanceOrHide = () => {
    setLoaded(false);
    setAttemptIdx((prev) => prev + 1);
  };

  if (variant === 'thumb') {
    return (
      <span className="block h-14 w-20 shrink-0 overflow-hidden bg-neutral-100 dark:bg-neutral-900">
        <img
          src={activeSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={advanceOrHide}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth < 70 || img.naturalHeight < 45) {
              advanceOrHide();
              return;
            }
            setLoaded(true);
          }}
          className={
            loaded
              ? 'h-full w-full object-cover opacity-100 transition-opacity duration-150'
              : 'h-full w-full object-cover opacity-0'
          }
        />
      </span>
    );
  }

  const wrapperClass =
    variant === 'detail'
      ? 'mb-6 block w-full overflow-hidden bg-neutral-100 aspect-[16/9] max-h-[460px] dark:bg-neutral-900'
      : 'mb-4 block w-full overflow-hidden bg-neutral-100 aspect-[16/9] max-h-[420px] dark:bg-neutral-900';

  const imgEl = (
    <img
      src={activeSrc}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={advanceOrHide}
      onLoad={(e) => {
        const img = e.currentTarget;
        if (img.naturalWidth < 120 || img.naturalHeight < 80) {
          // Allow small Phys.org thumbnail only when it is the explicit fallback URL.
          const isPhysThumb = activeSrc.includes('scx1.b-cdn.net/csz/news/tmb/');
          if (!isPhysThumb || img.naturalWidth < 70) {
            advanceOrHide();
            return;
          }
        }
        setLoaded(true);
      }}
      className={
        loaded
          ? 'h-full w-full object-cover opacity-100 transition-opacity duration-150'
          : 'h-full w-full object-cover opacity-0'
      }
    />
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={alt}
        className={`${wrapperClass} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:focus-visible:outline-blue-400`}
      >
        {imgEl}
      </button>
    );
  }

  return <div className={wrapperClass}>{imgEl}</div>;
}
