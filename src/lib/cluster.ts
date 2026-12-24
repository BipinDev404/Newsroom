import type { Story } from '../types';

const CLUSTER_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'all', 'can', 'will',
  'just', 'about', 'into', 'over', 'after', 'before', 'more', 'most', 'some',
  'out', 'now', 'new', 'one', 'two', 'three', 'its', 'their', 'they', 'them',
  'who', 'what', 'when', 'where', 'why', 'how', 'says', 'said', 'also', 'could',
  'would', 'should', 'may', 'might', 'than', 'then', 'only', 'even', 'been',
  'during', 'under', 'amid', 'via', 'per', 'off', 'top', 'live', 'news',
  'update', 'updates', 'report', 'reports', 'video', 'watch', 'today', 'year',
  'years', 'time', 'first', 'last', 'next', 'week', 'month', 'day', 'days',
  'india', 'world', 'global', 'breaking', 'latest',
]);

const CLUSTER_WINDOW_MS = 36 * 60 * 60 * 1000;

export interface StoryCluster {
  primary: Story;
  related: Story[];
}

function getHeadlineTokens(headline: string): Set<string> {
  const words = headline
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/);
  const tokens = new Set<string>();
  for (const w of words) {
    if (w.length < 3) continue;
    if (CLUSTER_STOPWORDS.has(w)) continue;
    const stemmed = w.length > 5 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
    tokens.add(stemmed);
    if (tokens.size >= 14) break;
  }
  return tokens;
}

function sharesEvent(a: Set<string>, b: Set<string>): boolean {
  if (a.size < 3 || b.size < 3) return false;
  let shared = 0;
  for (const tok of a) {
    if (b.has(tok)) shared += 1;
  }
  if (shared < 3) return false;
  const minSize = Math.min(a.size, b.size);
  return shared / minSize >= 0.58;
}

/**
 * Groups already-ranked stories that cover the same event across distinct publishers
 * while preserving the primary story's exact ranking position.
 */
export function clusterStories(stories: Story[]): StoryCluster[] {
  if (stories.length <= 1) {
    return stories.map((primary) => ({ primary, related: [] }));
  }

  const clusters: {
    primary: Story;
    primaryMs: number;
    tokens: Set<string>;
    sources: Set<string>;
    related: Story[];
  }[] = [];

  for (const story of stories) {
    const tokens = getHeadlineTokens(story.headline);
    const storyMs = Date.parse(story.publishedAt) || 0;
    const sourceKey = story.source.toLowerCase().trim();

    let matchedCluster: (typeof clusters)[number] | null = null;
    if (tokens.size >= 3) {
      // Scan only the most recent 120 clusters for crisp O(n) mobile speed.
      const startIdx = Math.max(0, clusters.length - 120);
      for (let i = clusters.length - 1; i >= startIdx; i -= 1) {
        const candidate = clusters[i];
        if (candidate.related.length >= 4) continue;
        if (candidate.sources.has(sourceKey)) continue;
        if (candidate.primaryMs > 0 && storyMs > 0 && Math.abs(candidate.primaryMs - storyMs) > CLUSTER_WINDOW_MS) {
          continue;
        }
        if (sharesEvent(candidate.tokens, tokens)) {
          matchedCluster = candidate;
          break;
        }
      }
    }

    if (matchedCluster) {
      matchedCluster.related.push(story);
      matchedCluster.sources.add(sourceKey);
    } else {
      clusters.push({
        primary: story,
        primaryMs: storyMs,
        tokens,
        sources: new Set([sourceKey]),
        related: [],
      });
    }
  }

  return clusters.map((c) => ({ primary: c.primary, related: c.related }));
}
