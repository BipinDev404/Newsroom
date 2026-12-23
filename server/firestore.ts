import fs from 'node:fs';
import path from 'node:path';
import type { Category, Edition, Story } from '../src/types.ts';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
}

const VALID_CATEGORIES = new Set<Category>(['World', 'India', 'Tech']);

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
      },
    },
  };
}

function decodeStory(val: FirestoreValue, index: number): Story | null {
  const fields = val.mapValue?.fields;
  if (!fields) return null;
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
    },
    index,
  );
}

export async function loadLatestEditionFromFirestore(): Promise<Edition | null> {
  const { apiKey } = getConfig();
  const url = `${getBaseDocumentsUrl()}/editions/latest?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(8000),
  });

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Firestore read failed (${response.status}): ${body.slice(0, 200)}`);
  }

  const doc = (await response.json()) as { fields?: Record<string, FirestoreValue> };
  const fields = doc.fields;
  if (!fields) return null;

  const rawStories = fields.stories?.arrayValue?.values ?? [];
  const stories = rawStories
    .map((entry, idx) => decodeStory(entry, idx))
    .filter((s): s is Story => s !== null);

  if (stories.length === 0) return null;

  const updatedAtIso = fields.updatedAt?.timestampValue ?? new Date().toISOString();
  const updatedAtMs = Date.parse(updatedAtIso);

  return {
    stories,
    updatedAt: Number.isNaN(updatedAtMs) ? new Date().toISOString() : updatedAtIso,
    updatedAtMs: Number.isNaN(updatedAtMs) ? 0 : updatedAtMs,
    isAiGenerated: Boolean(fields.isAiGenerated?.booleanValue),
    feedCount: Number.parseInt(fields.feedCount?.integerValue ?? '0', 10) || 0,
    fetchedCount: Number.parseInt(fields.fetchedCount?.integerValue ?? '0', 10) || 0,
  };
}

export async function saveLatestEditionToFirestore(input: {
  stories: Story[];
  isAiGenerated: boolean;
  feedCount: number;
  fetchedCount: number;
}): Promise<boolean> {
  const { apiKey } = getConfig();
  const sanitized = input.stories
    .map((s, idx) => sanitizeStoryForRules(s, idx))
    .filter((s): s is Story => s !== null)
    .slice(0, 18);

  if (sanitized.length === 0) {
    return false;
  }

  const feedCount = Math.max(0, Math.min(25, Math.trunc(input.feedCount)));
  const fetchedCount = Math.max(0, Math.min(250, Math.trunc(input.fetchedCount)));
  const commitUrl = `${getBaseDocumentsUrl()}:commit?key=${encodeURIComponent(apiKey)}`;
  const docName = getDocumentResourceName('editions/latest');

  const body = {
    writes: [
      {
        update: {
          name: docName,
          fields: {
            stories: {
              arrayValue: {
                values: sanitized.map(encodeStory),
              },
            },
            isAiGenerated: {
              booleanValue: Boolean(input.isAiGenerated),
            },
            feedCount: {
              integerValue: String(feedCount),
            },
            fetchedCount: {
              integerValue: String(fetchedCount),
            },
          },
        },
        updateTransforms: [
          {
            fieldPath: 'updatedAt',
            setToServerValue: 'REQUEST_TIME',
          },
        ],
      },
    ],
  };

  const response = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.warn(`[firestore] Write rejected (${response.status}): ${errText.slice(0, 260)}`);
    return false;
  }

  return true;
}
