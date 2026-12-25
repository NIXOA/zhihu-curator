import type { AiMarkedRecord } from '../../types/feed';
import type {
  AuthorProfile,
  AuthorStatus,
  SyncableSettings,
  UserInterestProfile,
} from '../../types/settings';
import type { ChromeSyncQuota } from '../../types/messages';
import { compactAuthorForSync } from './mergeStrategy';

export const SYNC_RULES_KEY = 'sync_rules_v1';
export const SYNC_PROFILE_KEY = 'sync_profile_v1';
export const SYNC_AUTHORS_PREFIX = 'sync_authors_';
export const SYNC_AI_MARKS_PREFIX = 'sync_ai_marks_';
export const SYNC_APIKEY_KEY = 'sync_apikey_v1';
export const SYNC_QUOTA_BYTES = 102400;
export const SYNC_CHUNK_LIMIT_BYTES = 6000; // leave margin under 8KB per-item limit
export const SYNC_ITEM_QUOTA_BYTES = 8192;

export interface ChromeSyncRemote {
  settings?: SyncableSettings;
  profile?: UserInterestProfile;
  authors?: AuthorProfile[];
  aiMarkedItems?: AiMarkedRecord[];
}

type SyncAreaLike = {
  get: (keys: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  getBytesInUse?: (keys: string | string[] | null) => Promise<number>;
};

function getSyncArea(): SyncAreaLike | null {
  try {
    const g = globalThis as any;
    if (g.chrome?.storage?.sync?.get) {
      return {
        get: (keys) =>
          new Promise((resolve) => {
            try {
              const maybe = g.chrome.storage.sync.get(keys, (res: Record<string, unknown>) => resolve(res || {}));
              if (maybe && typeof maybe.then === 'function') {
                maybe.then((res: Record<string, unknown>) => resolve(res || {})).catch(() => resolve({}));
              }
            } catch {
              resolve({});
            }
          }),
        set: (items) =>
          new Promise((resolve, reject) => {
            try {
              const maybe = g.chrome.storage.sync.set(items, () => {
                const err = g.chrome.runtime?.lastError;
                if (err) reject(new Error(err.message || 'chrome.storage.sync.set failed'));
                else resolve();
              });
              if (maybe && typeof maybe.then === 'function') {
                maybe.then(() => resolve()).catch((e: unknown) => reject(e));
              }
            } catch (e) {
              reject(e);
            }
          }),
        remove: (keys) =>
          new Promise((resolve) => {
            try {
              const maybe = g.chrome.storage.sync.remove(keys, () => resolve());
              if (maybe && typeof maybe.then === 'function') {
                maybe.then(() => resolve()).catch(() => resolve());
              }
            } catch {
              resolve();
            }
          }),
        getBytesInUse: g.chrome.storage.sync.getBytesInUse
          ? (keys) =>
              new Promise((resolve) => {
                try {
                  const maybe = g.chrome.storage.sync.getBytesInUse(keys, (bytes: number) => resolve(bytes || 0));
                  if (maybe && typeof maybe.then === 'function') {
                    maybe.then((b: number) => resolve(b || 0)).catch(() => resolve(0));
                  }
                } catch {
                  resolve(0);
                }
              })
          : undefined,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function byteLength(str: string): number {
  return new TextEncoder().encode(str).length;
}

type CompactAuthorTuple = [
  string,
  AuthorStatus,
  number,
  number,
  number,
  string,
  string,
  number?,
];

function encodeAuthor(a: AuthorProfile): CompactAuthorTuple {
  const c = compactAuthorForSync(a);
  const aiStrike = c.aiStrikeCount || 0;
  return aiStrike > 0
    ? [
        c.authorId,
        c.status,
        c.adStrikeCount,
        c.updatedAt,
        typeof c.deletedAt === 'number' ? c.deletedAt : 0,
        c.urlToken || '',
        c.name || '',
        aiStrike,
      ]
    : [
        c.authorId,
        c.status,
        c.adStrikeCount,
        c.updatedAt,
        typeof c.deletedAt === 'number' ? c.deletedAt : 0,
        c.urlToken || '',
        c.name || '',
      ];
}

function decodeAuthor(tuple: unknown): AuthorProfile | null {
  if (!Array.isArray(tuple) || tuple.length < 5) return null;
  const [authorId, status, strike, updatedAt, deletedAt, urlToken, name, aiStrike] = tuple;
  if (typeof authorId !== 'string' || !authorId) return null;
  const validStatus: AuthorStatus[] = ['normal', 'whitelist', 'blacklist', 'auto_banned', 'auto_banned_ai'];
  return {
    authorId,
    status: validStatus.includes(status) ? status : 'normal',
    adStrikeCount: typeof strike === 'number' ? strike : Number(strike) || 0,
    aiStrikeCount: typeof aiStrike === 'number' ? aiStrike : Number(aiStrike) || 0,
    updatedAt: typeof updatedAt === 'number' ? updatedAt : Number(updatedAt) || 0,
    deletedAt: typeof deletedAt === 'number' && deletedAt > 0 ? deletedAt : null,
    urlToken: typeof urlToken === 'string' ? urlToken : '',
    name: typeof name === 'string' ? name : '',
    headline: '',
    createdAt: 0,
  };
}

/** 需要进入 Chrome Sync 的作者：手动名单、白名单、Auto-Ban（带货/AI）、有命中计数或墓碑 */
export function filterAuthorsForChromeSync(authors: AuthorProfile[]): AuthorProfile[] {
  return authors.filter(
    (a) =>
      a.status !== 'normal' ||
      a.adStrikeCount > 0 ||
      (a.aiStrikeCount || 0) > 0 ||
      (typeof a.deletedAt === 'number' && a.deletedAt > 0),
  );
}

type CompactAiMarkTuple = [
  string, // uid
  string, // authorId
  string, // source
  number, // markedAt
  number, // updatedAt
  number, // deletedAt
  string, // authorName
];

function encodeAiMark(r: AiMarkedRecord): CompactAiMarkTuple {
  return [
    r.uid,
    r.authorId || '',
    r.source || 'manual',
    r.markedAt || 0,
    r.updatedAt || r.markedAt || 0,
    typeof r.deletedAt === 'number' ? r.deletedAt : 0,
    (r.authorName || '').slice(0, 24),
  ];
}

function decodeAiMark(tuple: unknown): AiMarkedRecord | null {
  if (!Array.isArray(tuple) || tuple.length < 6) return null;
  const [uid, authorId, source, markedAt, updatedAt, deletedAt, authorName] = tuple;
  if (typeof uid !== 'string' || !uid) return null;
  const validSource = source === 'manual' || source === 'local_ml' || source === 'llm' || source === 'native_label';
  return {
    uid,
    url: '',
    title: '',
    authorId: typeof authorId === 'string' ? authorId : '',
    authorName: typeof authorName === 'string' ? authorName : '',
    authorUrlToken: '',
    source: validSource ? source : 'manual',
    markedAt: typeof markedAt === 'number' ? markedAt : Number(markedAt) || 0,
    updatedAt: typeof updatedAt === 'number' ? updatedAt : Number(updatedAt) || 0,
    deletedAt: typeof deletedAt === 'number' && deletedAt > 0 ? deletedAt : null,
  };
}

/** 仅同步手动标记或墓碑（限制最多 300 条以保护 Chrome Sync 100KB 配额） */
export function buildAiMarkChunks(records: AiMarkedRecord[]): Array<{ key: string; value: string }> {
  const manual = records
    .filter((r) => r.source === 'manual' || (typeof r.deletedAt === 'number' && r.deletedAt > 0))
    .sort((a, b) => (b.updatedAt || b.markedAt) - (a.updatedAt || a.markedAt))
    .slice(0, 300);
  const tuples = manual.map(encodeAiMark);
  const chunks: string[] = [];
  let current: CompactAiMarkTuple[] = [];
  for (const tuple of tuples) {
    const candidate = [...current, tuple];
    if (current.length > 0 && byteLength(JSON.stringify(candidate)) > SYNC_CHUNK_LIMIT_BYTES) {
      chunks.push(JSON.stringify(current));
      current = [tuple];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(JSON.stringify(current));
  return chunks.slice(0, 3).map((value, index) => ({ key: `${SYNC_AI_MARKS_PREFIX}${index}`, value }));
}

/** 将作者记录按 6KB 分片；返回 {chunkKey -> string} */
export function buildAuthorChunks(authors: AuthorProfile[]): Array<{ key: string; value: string }> {
  const tuples = filterAuthorsForChromeSync(authors).map(encodeAuthor);
  const chunks: string[] = [];
  let current: CompactAuthorTuple[] = [];
  for (const tuple of tuples) {
    const candidate = [...current, tuple];
    if (current.length > 0 && byteLength(JSON.stringify(candidate)) > SYNC_CHUNK_LIMIT_BYTES) {
      chunks.push(JSON.stringify(current));
      current = [tuple];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(JSON.stringify(current));
  return chunks.map((value, index) => ({ key: `${SYNC_AUTHORS_PREFIX}${index}`, value }));
}

export async function pullRemoteSync(): Promise<ChromeSyncRemote> {
  const area = getSyncArea();
  if (!area) return {};
  const all = await area.get(null);
  const out: ChromeSyncRemote = {};

  const rulesRaw = all[SYNC_RULES_KEY];
  if (rulesRaw && typeof rulesRaw === 'object') {
    out.settings = rulesRaw as SyncableSettings;
  }

  const profileRaw = all[SYNC_PROFILE_KEY];
  if (profileRaw && typeof profileRaw === 'object') {
    out.profile = profileRaw as UserInterestProfile;
  }

  const authorKeys = Object.keys(all)
    .filter((k) => k.startsWith(SYNC_AUTHORS_PREFIX))
    .sort((a, b) => {
      const na = Number(a.slice(SYNC_AUTHORS_PREFIX.length));
      const nb = Number(b.slice(SYNC_AUTHORS_PREFIX.length));
      return na - nb;
    });
  const authors: AuthorProfile[] = [];
  for (const key of authorKeys) {
    try {
      const chunk = JSON.parse(all[key] as string);
      if (Array.isArray(chunk)) {
        for (const tuple of chunk) {
          const a = decodeAuthor(tuple);
          if (a) authors.push(a);
        }
      }
    } catch {
      // ignore corrupted chunk
    }
  }
  if (authors.length > 0) out.authors = authors;

  const aiMarkKeys = Object.keys(all)
    .filter((k) => k.startsWith(SYNC_AI_MARKS_PREFIX))
    .sort((a, b) => Number(a.slice(SYNC_AI_MARKS_PREFIX.length)) - Number(b.slice(SYNC_AI_MARKS_PREFIX.length)));
  const aiMarkedItems: AiMarkedRecord[] = [];
  for (const key of aiMarkKeys) {
    try {
      const chunk = JSON.parse(all[key] as string);
      if (Array.isArray(chunk)) {
        for (const tuple of chunk) {
          const item = decodeAiMark(tuple);
          if (item) aiMarkedItems.push(item);
        }
      }
    } catch {
      // ignore corrupted chunk
    }
  }
  if (aiMarkedItems.length > 0) out.aiMarkedItems = aiMarkedItems;
  return out;
}

export interface PushSyncParts {
  settings?: SyncableSettings;
  profile?: UserInterestProfile;
  authors?: AuthorProfile[];
  aiMarkedItems?: AiMarkedRecord[];
}

export async function pushToChromeSync(parts: PushSyncParts): Promise<ChromeSyncQuota> {
  const area = getSyncArea();
  if (!area) {
    return { bytesInUse: 0, quota: SYNC_QUOTA_BYTES, itemCount: 0, chunkCount: 0 };
  }
  const all = await area.get(null);
  const toSet: Record<string, unknown> = {};
  const oldAuthorKeys = Object.keys(all).filter((k) => k.startsWith(SYNC_AUTHORS_PREFIX));
  const oldAiMarkKeys = Object.keys(all).filter((k) => k.startsWith(SYNC_AI_MARKS_PREFIX));
  let newAuthorKeys: string[] = [];
  let newAiMarkKeys: string[] = [];

  if (parts.settings) {
    const json = JSON.stringify(parts.settings);
    if (byteLength(json) > SYNC_ITEM_QUOTA_BYTES) {
      throw new Error('规则配置超过 Chrome Sync 单项 8KB 限制，请减少自定义屏蔽词数量');
    }
    toSet[SYNC_RULES_KEY] = parts.settings;
  }
  if (parts.profile) {
    const json = JSON.stringify(parts.profile);
    if (byteLength(json) > SYNC_ITEM_QUOTA_BYTES) {
      throw new Error('兴趣档案超过 Chrome Sync 单项 8KB 限制，请精简档案文本');
    }
    toSet[SYNC_PROFILE_KEY] = parts.profile;
  }
  if (parts.authors) {
    const chunks = buildAuthorChunks(parts.authors);
    for (const c of chunks) {
      if (byteLength(c.value) > SYNC_ITEM_QUOTA_BYTES) {
        throw new Error('单个作者分片超过 Chrome Sync 8KB 限制');
      }
      toSet[c.key] = c.value;
    }
    newAuthorKeys = chunks.map((c) => c.key);
  }
  if (parts.aiMarkedItems) {
    const chunks = buildAiMarkChunks(parts.aiMarkedItems);
    for (const c of chunks) {
      if (byteLength(c.value) <= SYNC_ITEM_QUOTA_BYTES) {
        toSet[c.key] = c.value;
        newAiMarkKeys.push(c.key);
      }
    }
  }

  if (Object.keys(toSet).length > 0) {
    await area.set(toSet);
  }

  const staleKeys: string[] = [];
  if (parts.authors) {
    staleKeys.push(...oldAuthorKeys.filter((k) => !newAuthorKeys.includes(k)));
  }
  if (parts.aiMarkedItems) {
    staleKeys.push(...oldAiMarkKeys.filter((k) => !newAiMarkKeys.includes(k)));
  }
  if (staleKeys.length > 0) await area.remove(staleKeys);

  const refreshed = await area.get(null);
  const bytesInUse = area.getBytesInUse ? await area.getBytesInUse(null) : estimateBytes(refreshed);
  const itemCount = Object.keys(refreshed).length;
  return {
    bytesInUse,
    quota: SYNC_QUOTA_BYTES,
    itemCount,
    chunkCount: newAuthorKeys.length,
  };
}

function estimateBytes(obj: Record<string, unknown>): number {
  let total = 0;
  for (const [k, v] of Object.entries(obj)) {
    total += byteLength(k) + byteLength(JSON.stringify(v ?? null));
  }
  return total;
}

export async function getSyncQuota(): Promise<ChromeSyncQuota> {
  const area = getSyncArea();
  if (!area) return { bytesInUse: 0, quota: SYNC_QUOTA_BYTES, itemCount: 0, chunkCount: 0 };
  const all = await area.get(null);
  let bytes = 0;
  try {
    bytes = area.getBytesInUse ? await area.getBytesInUse(null) : estimateBytes(all);
  } catch {
    bytes = estimateBytes(all);
  }
  return {
    bytesInUse: bytes,
    quota: SYNC_QUOTA_BYTES,
    itemCount: Object.keys(all).length,
    chunkCount: Object.keys(all).filter((k) => k.startsWith(SYNC_AUTHORS_PREFIX)).length,
  };
}

export async function clearChromeSyncData(): Promise<void> {
  const area = getSyncArea();
  if (!area) return;
  const all = await area.get(null);
  const keys = Object.keys(all).filter(
    (k) =>
      k === SYNC_RULES_KEY ||
      k === SYNC_PROFILE_KEY ||
      k === SYNC_APIKEY_KEY ||
      k.startsWith(SYNC_AUTHORS_PREFIX) ||
      k.startsWith(SYNC_AI_MARKS_PREFIX),
  );
  if (keys.length) await area.remove(keys);
}

// ---------------- AES-GCM encrypted API key sync ----------------

export interface EncryptedBlob {
  v: 1;
  alg: 'AES-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  data: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('当前环境不支持 Web Crypto API');
  return subtle;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as unknown as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptApiKey(apiKey: string, passphrase: string): Promise<EncryptedBlob> {
  if (!passphrase) throw new Error('口令不能为空');
  const subtle = getSubtle();
  const iterations = 100000;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    new TextEncoder().encode(apiKey),
  );
  return {
    v: 1,
    alg: 'AES-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ct)),
  };
}

export async function decryptApiKey(blob: EncryptedBlob, passphrase: string): Promise<string> {
  const subtle = getSubtle();
  const salt = base64ToBytes(blob.salt);
  const iv = base64ToBytes(blob.iv);
  const data = base64ToBytes(blob.data);
  const key = await deriveKey(passphrase, salt, blob.iterations || 100000);
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    data as unknown as BufferSource,
  );
  return new TextDecoder().decode(pt);
}

export async function writeEncryptedApiKey(apiKey: string, passphrase: string): Promise<EncryptedBlob> {
  const area = getSyncArea();
  if (!area) throw new Error('chrome.storage.sync 不可用');
  const blob = await encryptApiKey(apiKey, passphrase);
  await area.set({ [SYNC_APIKEY_KEY]: blob });
  return blob;
}

export async function readEncryptedApiKey(): Promise<EncryptedBlob | null> {
  const area = getSyncArea();
  if (!area) return null;
  const all = await area.get(SYNC_APIKEY_KEY);
  const blob = all[SYNC_APIKEY_KEY] as EncryptedBlob | undefined;
  return blob && typeof blob === 'object' && blob.data ? blob : null;
}

export async function decryptSyncedApiKey(passphrase: string): Promise<string | null> {
  const blob = await readEncryptedApiKey();
  if (!blob) return null;
  return decryptApiKey(blob, passphrase);
}

export async function removeEncryptedApiKey(): Promise<void> {
  const area = getSyncArea();
  if (!area) return;
  await area.remove(SYNC_APIKEY_KEY);
}
