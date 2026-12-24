import { useEffect, useState } from 'react';

interface NewsImageProps {
  src?: string;
  alt: string;
  variant?: 'hero' | 'detail' | 'thumb';
  priority?: boolean;
  onClick?: () => void;
}

export function NewsImage({
  src,
  alt,
  variant = 'hero',
  priority = false,
  onClick,
}: NewsImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) return null;

  const isValidProtocol = /^https?:\/\//i.test(src);
  if (!isValidProtocol) return null;

  if (variant === 'thumb') {
    return (
      <span className="block h-14 w-20 shrink-0 overflow-hidden bg-neutral-100 dark:bg-neutral-900">
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth < 80 || img.naturalHeight < 50) {
              setFailed(true);
            }
          }}
          className="h-full w-full object-cover"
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
      src={src}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      onLoad={(e) => {
        const img = e.currentTarget;
        if (img.naturalWidth < 120 || img.naturalHeight < 80) {
          setFailed(true);
        }
      }}
      className="h-full w-full object-cover"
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
