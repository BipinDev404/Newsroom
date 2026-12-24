import type { Category, Language } from '../types';
import type { ReadingStats } from '../lib/personalize';

const TEXT = {
  en: {
    heading: 'Reading stats',
    today: 'Today',
    totalRead: 'Stories read',
    currentStreak: 'Current streak',
    bestStreak: 'Best streak',
    day: 'day',
    days: 'days',
    last7: 'Last 7 days',
    preferred: 'Preferred categories',
    emptyCategories: 'Open a story to see your preferred categories.',
  },
  hi: {
    heading: 'पढ़ने के आँकड़े',
    today: 'आज',
    totalRead: 'पढ़े गए समाचार',
    currentStreak: 'वर्तमान स्ट्रीक',
    bestStreak: 'सर्वश्रेष्ठ स्ट्रीक',
    day: 'दिन',
    days: 'दिन',
    last7: 'पिछले 7 दिन',
    preferred: 'पसंदीदा श्रेणियाँ',
    emptyCategories: 'अपनी पसंदीदा श्रेणियाँ देखने के लिए कोई समाचार खोलें।',
  },
};

export function ReadingStatsCard({
  stats,
  lang,
  categoryLabels,
}: {
  stats: ReadingStats;
  lang: Language;
  categoryLabels: Record<Category, string>;
}) {
  const copy = TEXT[lang];
  const currentUnit = stats.currentStreak === 1 ? copy.day : copy.days;
  const bestUnit = stats.longestStreak === 1 ? copy.day : copy.days;

  return (
    <section
      aria-label={copy.heading}
      className="my-5 border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-[#0a0a0a]"
    >
      <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 sm:px-5 dark:border-neutral-800">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-950 dark:text-neutral-50">
          {copy.heading}
        </h2>
        <span className="text-xs text-neutral-500 tabular-nums dark:text-neutral-400">
          {copy.today}: {stats.readToday}
        </span>
      </div>

      <div className="grid grid-cols-3 divide-x divide-neutral-200 dark:divide-neutral-800">
        <div className="px-3.5 py-4 sm:px-5">
          <div className="text-2xl font-bold leading-none tracking-tight text-neutral-950 tabular-nums sm:text-3xl dark:text-neutral-50">
            {stats.totalRead}
          </div>
          <div className="mt-1.5 text-[11px] leading-tight text-neutral-500 sm:text-xs dark:text-neutral-400">
            {copy.totalRead}
          </div>
        </div>

        <div className="px-3.5 py-4 sm:px-5">
          <div className="flex items-baseline gap-1">
            <span className="text-2xl font-bold leading-none tracking-tight text-blue-700 tabular-nums sm:text-3xl dark:text-blue-400">
              {stats.currentStreak}
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {currentUnit}
            </span>
          </div>
          <div className="mt-1.5 text-[11px] leading-tight text-neutral-500 sm:text-xs dark:text-neutral-400">
            {copy.currentStreak}
          </div>
        </div>

        <div className="px-3.5 py-4 sm:px-5">
          <div className="flex items-baseline gap-1">
            <span className="text-2xl font-bold leading-none tracking-tight text-neutral-950 tabular-nums sm:text-3xl dark:text-neutral-50">
              {stats.longestStreak}
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {bestUnit}
            </span>
          </div>
          <div className="mt-1.5 text-[11px] leading-tight text-neutral-500 sm:text-xs dark:text-neutral-400">
            {copy.bestStreak}
          </div>
        </div>
      </div>

      <div className="border-t border-neutral-200 px-4 py-3.5 sm:px-5 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-4">
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            {copy.last7}
          </span>
          <div
            className="flex items-center gap-1.5"
            aria-label={copy.last7}
          >
            {stats.last7Days.map((day) => (
              <div key={day.dateKey} className="flex flex-col items-center gap-1">
                <span
                  aria-label={`${day.dateKey}: ${
                    day.active
                      ? lang === 'hi'
                        ? 'सक्रिय'
                        : 'active'
                      : lang === 'hi'
                        ? 'निष्क्रिय'
                        : 'inactive'
                  }`}
                  className={
                    day.active
                      ? 'block h-3.5 w-3.5 bg-blue-700 dark:bg-blue-400'
                      : day.isToday
                        ? 'block h-3.5 w-3.5 border border-neutral-400 bg-transparent dark:border-neutral-600'
                        : 'block h-3.5 w-3.5 bg-neutral-200 dark:bg-neutral-800'
                  }
                />
                <span
                  className={
                    day.isToday
                      ? 'text-[10px] font-semibold leading-none text-neutral-950 dark:text-neutral-50'
                      : 'text-[10px] leading-none text-neutral-400 dark:text-neutral-500'
                  }
                >
                  {day.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="border-t border-neutral-200 px-4 py-3.5 sm:px-5 dark:border-neutral-800">
        <h3 className="text-xs text-neutral-500 dark:text-neutral-400">
          {copy.preferred}
        </h3>

        {stats.preferredCategories.length === 0 ? (
          <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
            {copy.emptyCategories}
          </p>
        ) : (
          <ul className="mt-2.5 space-y-2.5">
            {stats.preferredCategories.map((item) => (
              <li key={item.category}>
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="font-medium text-neutral-950 dark:text-neutral-50">
                    {categoryLabels[item.category]}
                  </span>
                  <span className="text-neutral-500 tabular-nums dark:text-neutral-400">
                    {item.count} · {item.percent}%
                  </span>
                </div>
                <svg
                  viewBox="0 0 100 4"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="mt-1.5 block h-1.5 w-full"
                >
                  <rect
                    x="0"
                    y="0"
                    width="100"
                    height="4"
                    className="fill-neutral-200 dark:fill-neutral-800"
                  />
                  <rect
                    x="0"
                    y="0"
                    width={Math.max(4, Math.min(100, item.percent))}
                    height="4"
                    className="fill-blue-700 dark:fill-blue-400"
                  />
                </svg>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
