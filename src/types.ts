export const CATEGORIES = [
  'World',
  'India',
  'Tech',
  'Business',
  'Science',
  'Sports',
  'Entertainment',
  'Health',
] as const;

export type Category = (typeof CATEGORIES)[number];

export type TabFilter = 'All' | Category;

export type Language = 'en' | 'hi';

export type SignalAction = 'like' | 'unlike' | 'dislike' | 'undislike' | 'save' | 'unsave';

export interface Story {
  id: string;
  headline: string;
  headlineHi: string;
  summaryEn: string;
  summaryHi: string;
  source: string;
  url: string;
  publishedAt: string;
  category: Category;
  imageUrl?: string;
  isAiSummarized?: boolean;
}

export type CategoryCounts = Record<Category, number>;

export type CategorySignals = Record<Category, number>;

export interface Edition {
  stories: Story[];
  updatedAt: string;
  updatedAtMs: number;
  isAiGenerated: boolean;
  feedCount: number;
  fetchedCount: number;
  totalCount: number;
  categoryCounts: CategoryCounts;
}

export interface NewsApiResponse {
  stories: Story[];
  updatedAt: string;
  refreshing: boolean;
  isAiGenerated: boolean;
  totalCount: number;
  categoryCounts: CategoryCounts;
  globalSignals: CategorySignals;
}
