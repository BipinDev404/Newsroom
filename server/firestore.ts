import fs from 'node:fs';
import path from 'node:path';
import {
  CATEGORIES,
  type Category,
  type CategoryCounts,
  type CategorySignals,
  type Edition,
  type Story,
} from '../src/types.ts';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
}

const VALID_CATEGORIES = new Set<Category>(CATEGORIES);
const MAX_STORIES_PER_CATEGORY = 120;

function loadFirebaseConfig(): FirebaseAppletConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<FirebaseAppletConfig>;
  if (!parsed.projectId || !parsed.apiKey) {
    throw new Error('firebase-applet-config.json is missing projectId or apiKey');
  }
  return {
    projectId: parsed.projectId,
    firestoreDatabaseId: parsed.firestoreDatabaseId || '(default)',
    apiKey: parsed.apiKey,
  };
}

let cachedConfig: FirebaseAppletConfig | null = null;
function getConfig(): FirebaseAppletConfig {
  if (!cachedConfig) {
    cachedConfig = loadFirebaseConfig();
  }
  return cachedConfig;
}

function getBaseDocumentsUrl(): string {
  const { projectId, firestoreDatabaseId } = getConfig();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
}

function getDocumentResourceName(docPath: string): string {
  const { projectId, firestoreDatabaseId } = getConfig();
  return `projects/${projectId}/databases/${firestoreDatabaseId}/documents/${docPath}`;
}

function clampString(value: string, maxLen: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeId(value: string, fallbackIndex: number): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
  return cleaned.length > 0 ? cleaned : `story-${fallbackIndex}`;
}

function sanitizeUrl(value: string): string {
  const trimmed = value.trim().slice(0, 1000);
  if (/^https?:\/\/.+/.test(trimmed)) return trimmed;
  return '';
}

export function sanitizeStoryForRules(story: Story, index: number): Story | null {
  const url = sanitizeUrl(story.url);
  const headline = clampString(story.headline, 400);
  const source = clampString(story.source, 120);
  if (!url || !headline || !source) return null;

  const imageUrl = story.imageUrl ? sanitizeUrl(story.imageUrl) : '';
  const category: Category = VALID_CATEGORIES.has(story.category) ? story.category : 'World';
  return {
    id: sanitizeId(story.id, index),
    headline,
    headlineHi: clampString(story.headlineHi || '', 600),
    summaryEn: clampString(story.summaryEn || '', 800),
    summaryHi: clampString(story.summaryHi || '', 1200),
    source,
    url,
    publishedAt: clampString(story.publishedAt || new Date().toISOString(), 64),
    category,
    ...(imageUrl ? { imageUrl } : {}),
    isAiSummarized: Boolean(story.isAiSummarized),
  };
}

interface FirestoreValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

function encodeStory(story: Story): FirestoreValue {
  return {
    mapValue: {
      fields: {
        id: { stringValue: story.id },
        headline: { stringValue: story.headline },
        headlineHi: { stringValue: story.headlineHi },
        summaryEn: { stringValue: story.summaryEn },
        summaryHi: { stringValue: story.summaryHi },
        source: { stringValue: story.source },
        url: { stringValue: story.url },
        publishedAt: { stringValue: story.publishedAt },
        category: { stringValue: story.category },
        ...(story.imageUrl ? { imageUrl: { stringValue: story.imageUrl } } : {}),
        isAiSummarized: { booleanValue: Boolean(story.isAiSummarized) },
      },
    },
  };
}

function decodeStory(val: FirestoreValue, index: number): Story | null {
  const fields = val.mapValue?.fields;
  if (!fields) return null;
  const imageUrl = fields.imageUrl?.stringValue?.trim();
  return sanitizeStoryForRules(
    {
      id: fields.id?.stringValue ?? `story-${index}`,
      headline: fields.headline?.stringValue ?? '',
      headlineHi: fields.headlineHi?.stringValue ?? '',
      summaryEn: fields.summaryEn?.stringValue ?? '',
      summaryHi: fields.summaryHi?.stringValue ?? '',
      source: fields.source?.stringValue ?? '',
      url: fields.url?.stringValue ?? '',
      publishedAt: fields.publishedAt?.stringValue ?? '',
      category: (fields.category?.stringValue ?? 'World') as Category,
      ...(imageUrl ? { imageUrl } : {}),
      isAiSummarized: Boolean(fields.isAiSummarized?.booleanValue),
    },
    index,
  );
}

export function computeCategoryCounts(stories: Story[]): CategoryCounts {
  const counts: CategoryCounts = {
    World: 0,
    India: 0,
    Tech: 0,
    Business: 0,
    Science: 0,
    Sports: 0,
    Entertainment: 0,
    Health: 0,
  };
  for (const story of stories) {
    if (VALID_CATEGORIES.has(story.category)) {
      counts[story.category] += 1;
    }
  }
  return counts;
}

function sortStoriesForDisplay(stories: Story[]): Story[] {
  return [...stories].sort((a, b) => {
    const msA = Date.parse(a.publishedAt) || 0;
    const msB = Date.parse(b.publishedAt) || 0;
    return msB - msA;
  });
}

async function fetchCategoryShard(category: Category): Promise<Story[]> {
  const { apiKey } = getConfig();
  const url = `${getBaseDocumentsUrl()}/editions/cat_${encodeURIComponent(category)}?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return [];
  if (!response.ok) return [];
  const doc = (await response.json()) as { fields?: Record<string, FirestoreValue> };
  const rawStories = doc.fields?.stories?.arrayValue?.values ?? [];
  return rawStories
    .map((entry, idx) => decodeStory(entry, idx))
    .filter((s): s is Story => s !== null);
}

export async function loadEditionFromFirestore(): Promise<Edition | null> {
  const { apiKey } = getConfig();
  const metaUrl = `${getBaseDocumentsUrl()}/editions/meta?key=${encodeURIComponent(apiKey)}`;

  const metaRes = await fetch(metaUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(8000),
  });

  if (metaRes.status === 404) {
    return null;
  }
  if (!metaRes.ok) {
    const body = await metaRes.text().catch(() => '');
    throw new Error(`Firestore meta read failed (${metaRes.status}): ${body.slice(0, 200)}`);
  }

  const metaDoc = (await metaRes.json()) as { fields?: Record<string, FirestoreValue> };
  const metaFields = metaDoc.fields;
  if (!metaFields) return null;

  const shardResults = await Promise.all(CATEGORIES.map((cat) => fetchCategoryShard(cat)));
  const allStories = sortStoriesForDisplay(shardResults.flat());
  if (allStories.length === 0) return null;

  const updatedAtIso = metaFields.updatedAt?.timestampValue ?? new Date().toISOString();
  const updatedAtMs = Date.parse(updatedAtIso);
  const categoryCounts = computeCategoryCounts(allStories);

  return {
    stories: allStories,
    updatedAt: Number.isNaN(updatedAtMs) ? new Date().toISOString() : updatedAtIso,
    updatedAtMs: Number.isNaN(updatedAtMs) ? 0 : updatedAtMs,
    isAiGenerated: Boolean(metaFields.isAiGenerated?.booleanValue),
    feedCount: Number.parseInt(metaFields.feedCount?.integerValue ?? '0', 10) || 0,
    fetchedCount: Number.parseInt(metaFields.fetchedCount?.integerValue ?? '0', 10) || 0,
    totalCount: allStories.length,
    categoryCounts,
  };
}

export async function saveEditionToFirestore(input: {
  stories: Story[];
  isAiGenerated: boolean;
  feedCount: number;
  fetchedCount: number;
}): Promise<boolean> {
  const { apiKey } = getConfig();
  const byCategory: Record<Category, Story[]> = {
    World: [],
    India: [],
    Tech: [],
    Business: [],
    Science: [],
    Sports: [],
    Entertainment: [],
    Health: [],
  };

  input.stories.forEach((rawStory, idx) => {
    const sanitized = sanitizeStoryForRules(rawStory, idx);
    if (!sanitized) return;
    if (byCategory[sanitized.category].length < MAX_STORIES_PER_CATEGORY) {
      byCategory[sanitized.category].push(sanitized);
    }
  });

  const MAX_SHARD_BYTES = 850 * 1024;
  const encodedByCategory: Record<Category, FirestoreValue[]> = {
    World: [],
    India: [],
    Tech: [],
    Business: [],
    Science: [],
    Sports: [],
    Entertainment: [],
    Health: [],
  };

  for (const cat of CATEGORIES) {
    const sorted = sortStoriesForDisplay(byCategory[cat]);
    const trimmed = sorted.slice(0, MAX_STORIES_PER_CATEGORY);
    let encoded = trimmed.map(encodeStory);
    while (encoded.length > 1 && Buffer.byteLength(JSON.stringify(encoded), 'utf8') > MAX_SHARD_BYTES) {
      encoded = encoded.slice(0, encoded.length - 1);
    }
    byCategory[cat] = trimmed.slice(0, encoded.length);
    encodedByCategory[cat] = encoded;
  }

  const categoryCounts: CategoryCounts = {
    World: byCategory.World.length,
    India: byCategory.India.length,
    Tech: byCategory.Tech.length,
    Business: byCategory.Business.length,
    Science: byCategory.Science.length,
    Sports: byCategory.Sports.length,
    Entertainment: byCategory.Entertainment.length,
    Health: byCategory.Health.length,
  };

  const totalCount = Object.values(categoryCounts).reduce((sum, n) => sum + n, 0);
  if (totalCount === 0) return false;

  const feedCount = Math.max(0, Math.min(100, Math.trunc(input.feedCount)));
  const fetchedCount = Math.max(0, Math.min(2000, Math.trunc(input.fetchedCount)));
  const commitUrl = `${getBaseDocumentsUrl()}:commit?key=${encodeURIComponent(apiKey)}`;

  const categoryCountsFields: Record<string, FirestoreValue> = {};
  for (const cat of CATEGORIES) {
    categoryCountsFields[cat] = { integerValue: String(categoryCounts[cat]) };
  }

  const writes = [
    {
      update: {
        name: getDocumentResourceName('editions/meta'),
        fields: {
          isAiGenerated: { booleanValue: Boolean(input.isAiGenerated) },
          feedCount: { integerValue: String(feedCount) },
          fetchedCount: { integerValue: String(fetchedCount) },
          totalCount: { integerValue: String(Math.min(1000, totalCount)) },
          categoryCounts: { mapValue: { fields: categoryCountsFields } },
        },
      },
      updateTransforms: [
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
    },
    ...CATEGORIES.map((cat) => ({
      update: {
        name: getDocumentResourceName(`editions/cat_${cat}`),
        fields: {
          category: { stringValue: cat },
          stories: {
            arrayValue: {
              values: encodedByCategory[cat],
            },
          },
          isAiGenerated: { booleanValue: Boolean(input.isAiGenerated) },
        },
      },
      updateTransforms: [
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
    })),
  ];

  const response = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.warn(`[firestore] Sharded write rejected (${response.status}): ${errText.slice(0, 320)}`);
    return false;
  }

  return true;
}

export function createEmptySignals(): CategorySignals {
  return {
    World: 0,
    India: 0,
    Tech: 0,
    Business: 0,
    Science: 0,
    Sports: 0,
    Entertainment: 0,
    Health: 0,
  };
}

export async function loadSignalsFromFirestore(): Promise<CategorySignals> {
  const { apiKey } = getConfig();
  const url = `${getBaseDocumentsUrl()}/editions/signals?key=${encodeURIComponent(apiKey)}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      return createEmptySignals();
    }
    const doc = (await response.json()) as { fields?: Record<string, FirestoreValue> };
    const fields = doc.fields;
    if (!fields) return createEmptySignals();
    const result = createEmptySignals();
    for (const cat of CATEGORIES) {
      result[cat] = Number.parseInt(fields[cat]?.integerValue ?? '0', 10) || 0;
    }
    return result;
  } catch {
    return createEmptySignals();
  }
}

export async function incrementCategorySignal(category: Category, delta: number): Promise<CategorySignals | null> {
  if (!VALID_CATEGORIES.has(category)) return null;
  const clampedDelta = Math.max(-2, Math.min(2, Math.trunc(delta)));
  if (clampedDelta === 0) return null;

  const { apiKey } = getConfig();
  const docUrl = `${getBaseDocumentsUrl()}/editions/signals?key=${encodeURIComponent(apiKey)}`;
  const commitUrl = `${getBaseDocumentsUrl()}:commit?key=${encodeURIComponent(apiKey)}`;
  const docName = getDocumentResourceName('editions/signals');

  const checkRes = await fetch(docUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(6000),
  });

  if (checkRes.status === 404) {
    const initial = createEmptySignals();
    initial[category] = clampedDelta;
    const fields: Record<string, FirestoreValue> = {};
    for (const cat of CATEGORIES) {
      fields[cat] = { integerValue: String(initial[cat]) };
    }

    const createRes = await fetch(commitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        writes: [
          {
            update: { name: docName, fields },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
          },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (createRes.ok) {
      return initial;
    }
    const createErr = await createRes.text().catch(() => '');
    // If another concurrent request just created it, fall through to transform.
    if (!createErr.includes('ALREADY_EXISTS') && createRes.status !== 409) {
      console.warn('[firestore] Signals create rejected:', createRes.status, createErr.slice(0, 200));
      return null;
    }
  }

  const transformRes = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          transform: {
            document: docName,
            fieldTransforms: [
              { fieldPath: category, increment: { integerValue: String(clampedDelta) } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        },
      ],
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (transformRes.ok) {
    return loadSignalsFromFirestore();
  }

  const errText = await transformRes.text().catch(() => '');
  console.warn('[firestore] Signals increment rejected:', transformRes.status, errText.slice(0, 200));
  return null;
}

