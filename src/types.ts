export type Category = 'World' | 'India' | 'Tech';

export type TabFilter = 'All' | Category;

export type Language = 'en' | 'hi';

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
}

export interface Edition {
  stories: Story[];
  updatedAt: string;
  updatedAtMs: number;
  isAiGenerated: boolean;
  feedCount: number;
  fetchedCount: number;
}

export interface NewsApiResponse {
  stories: Story[];
  updatedAt: string;
  refreshing: boolean;
  isAiGenerated: boolean;
}
