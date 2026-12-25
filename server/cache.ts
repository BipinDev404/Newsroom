import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CACHE_ROOT = path.resolve(process.env.VERCEL ? '/tmp' : process.cwd(), '.cache');
const TTS_DIR = path.resolve(CACHE_ROOT, 'tts');
const MAX_TTS_FILES = 120;

function ensureDir(dir: string) {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {
    // Ignore filesystem errors on restricted environments.
  }
}

function resolveInside(baseDir: string, filename: string): string | null {
  const safeBase = path.resolve(baseDir);
  const resolved = path.resolve(safeBase, filename);
  if (!resolved.startsWith(safeBase + path.sep)) {
    return null;
  }
  return resolved;
}

export function loadJsonCache<T>(filename: string, fallback: T): T {
  const filePath = resolveInside(CACHE_ROOT, filename);
  if (!filePath) return fallback;
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveJsonCache(filename: string, data: unknown): void {
  ensureDir(CACHE_ROOT);
  const filePath = resolveInside(CACHE_ROOT, filename);
  if (!filePath) return;
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function ttsFilenameForKey(key: string): string {
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  return `${hash}.b64`;
}

export function readTtsCache(key: string): string | null {
  const filePath = resolveInside(TTS_DIR, ttsFilenameForKey(key));
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const data = fs.readFileSync(filePath, 'utf8');
    if (!data) return null;
    // Touch mtime lightly so frequently played audio stays cached longer.
    const now = new Date();
    try {
      fs.utimesSync(filePath, now, now);
    } catch {
      // Ignore utimes failure.
    }
    return data;
  } catch {
    return null;
  }
}

export function writeTtsCache(key: string, base64Wav: string): void {
  if (!base64Wav) return;
  ensureDir(TTS_DIR);
  const filePath = resolveInside(TTS_DIR, ttsFilenameForKey(key));
  if (!filePath) return;
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, base64Wav, 'utf8');
    fs.renameSync(tmpPath, filePath);
    pruneTtsCache();
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function pruneTtsCache(): void {
  try {
    const entries = fs
      .readdirSync(TTS_DIR)
      .filter((name) => name.endsWith('.b64'))
      .map((name) => {
        const full = resolveInside(TTS_DIR, name);
        if (!full) return null;
        try {
          const stat = fs.statSync(full);
          return { full, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((item): item is { full: string; mtimeMs: number } => item !== null);

    if (entries.length <= MAX_TTS_FILES) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const removeCount = entries.length - MAX_TTS_FILES;
    for (let i = 0; i < removeCount; i += 1) {
      try {
        fs.unlinkSync(entries[i].full);
      } catch {
        // Ignore individual unlink failures.
      }
    }
  } catch {
    // Ignore directory read failures.
  }
}
