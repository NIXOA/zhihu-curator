import {
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  type DailyBudgetState,
  type LocalSecrets,
  type Settings,
  type SyncableSettings,
} from '../types/settings';
import type { AiMarkedRecord } from '../types/feed';
import { todayKey } from './sessionState';

export const SETTINGS_KEY = 'zc_settings_v1';
export const SECRETS_KEY = 'zc_local_secrets_v1';
export const SYNC_META_KEY = 'zc_sync_meta_v1';
export const DAILY_BUDGET_KEY = 'zc_daily_budget_v1';

export function createDefaultSecrets(): LocalSecrets {
  return {
    llmApiKey: '',
    localServerToken: '',
    webdavPassword: '',
    gistToken: '',
    syncPassphrase: '',
  };
}

export function createDefaultSettings(now: number = Date.now()): Settings {
  return {
    enabled: true,
    inferenceMode: 'offline_only',
    localServer: {
      baseUrl: 'http://127.0.0.1:8765',
      timeoutMs: 2500,
      healthTimeoutMs: 500,
      syncIntervalSec: 60,
    },
    rules: {
      blockExplicitAds: true,
      blockCommerceCards: true,
      blockYanxuan: true,
      blockVideos: false,
      enableAutoBan: true,
      autoBanThreshold: 2,
      enableSsrFallback: true,
      timeDecayMonths: 24,
      timeDecayAction: 'block',
      blockStealthKeywords: true,
      customKeywords: [],
      blockNativeAiLabel: true,
      blockMarkdownLeak: false,
      enableAiAutoBan: true,
      aiAutoBanThreshold: 2,
      oneClickAiAction: 'collapse',
      aiSlopAction: 'block',
      autoCollapseAiOnQuestionPage: true,
    },
    llm: {
      enabled: false,
      baseUrl: DEFAULT_LLM_BASE_URL,
      model: DEFAULT_LLM_MODEL,
      minScore: 55,
      outdatedTutorialMode: 'block',
      batchSize: 12,
      dailyCallLimit: 30,
      compactOutput: true,
    },
    profile: {
      text: '',
      profileVersion: 1,
      updatedAt: 0,
    },
    sync: {
      chromeSyncEnabled: true,
      encryptApiKey: false,
      byos: {
        provider: 'none',
        autoSync: false,
        intervalMinutes: 30,
        webdav: {
          serverUrl: '',
          username: '',
          path: '/zhihu-curator-sync.json',
        },
        gist: {
          gistId: '',
          filename: 'zhihu-curator-sync.json',
        },
      },
    },
    updatedAt: now,
  };
}

type StorageAreaLike = {
  get: (keys: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function getLocalArea(): StorageAreaLike | null {
  try {
    const g = globalThis as any;
    if (g.chrome?.storage?.local?.get) {
      return {
        get: (keys) =>
          new Promise((resolve) => {
            try {
              const maybe = g.chrome.storage.local.get(keys, (res: Record<string, unknown>) => resolve(res || {}));
              if (maybe && typeof maybe.then === 'function') {
                maybe.then((res: Record<string, unknown>) => resolve(res || {})).catch(() => resolve({}));
              }
            } catch {
              resolve({});
            }
          }),
        set: (items) =>
          new Promise((resolve) => {
            try {
              const maybe = g.chrome.storage.local.set(items, () => resolve());
              if (maybe && typeof maybe.then === 'function') {
                maybe.then(() => resolve()).catch(() => resolve());
              }
            } catch {
              resolve();
            }
          }),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

const memoryStore: Record<string, unknown> = {};

async function localGet<T>(key: string): Promise<T | undefined> {
  const area = getLocalArea();
  if (area) {
    const res = await area.get(key);
    return res?.[key] as T | undefined;
  }
  return memoryStore[key] as T | undefined;
}

async function localSet(key: string, value: unknown): Promise<void> {
  const area = getLocalArea();
  if (area) {
    await area.set({ [key]: value });
  } else {
    memoryStore[key] = JSON.parse(JSON.stringify(value));
  }
}

export function normalizeSettings(raw: Partial<Settings> | undefined, now: number = Date.now()): Settings {
  const base = createDefaultSettings(now);
  if (!raw) return base;
  const rules = {
    ...base.rules,
    ...(raw.rules || {}),
    customKeywords: Array.isArray(raw.rules?.customKeywords) ? raw.rules!.customKeywords : [],
  };
  rules.autoBanThreshold = clampNumber(rules.autoBanThreshold, 1, 5, 2);
  rules.aiAutoBanThreshold = clampNumber(rules.aiAutoBanThreshold, 1, 5, 2);
  rules.timeDecayMonths = clampNumber(rules.timeDecayMonths, 6, 36, 24);
  if (rules.oneClickAiAction !== 'collapse' && rules.oneClickAiAction !== 'hide' && rules.oneClickAiAction !== 'badge') {
    rules.oneClickAiAction = 'collapse';
  }
  if (rules.aiSlopAction !== 'block' && rules.aiSlopAction !== 'warn') {
    rules.aiSlopAction = 'block';
  }
  const llm = {
    ...base.llm,
    ...(raw.llm || {}),
  };
  llm.minScore = clampNumber(llm.minScore, 0, 90, 55);
  llm.batchSize = clampNumber(llm.batchSize, 4, 20, 12);
  llm.dailyCallLimit = clampNumber(llm.dailyCallLimit, 0, 500, 30);
  llm.compactOutput = llm.compactOutput !== undefined ? Boolean(llm.compactOutput) : true;
  const profile = {
    ...base.profile,
    ...(raw.profile || {}),
  };
  const sync = {
    ...base.sync,
    ...(raw.sync || {}),
    byos: {
      ...base.sync.byos,
      ...(raw.sync?.byos || {}),
      webdav: { ...base.sync.byos.webdav, ...(raw.sync?.byos?.webdav || {}) },
      gist: { ...base.sync.byos.gist, ...(raw.sync?.byos?.gist || {}) },
    },
  };
  const localServer = {
    ...base.localServer,
    ...(raw.localServer || {}),
  };
  localServer.timeoutMs = clampNumber(localServer.timeoutMs, 500, 10000, 2500);
  localServer.healthTimeoutMs = clampNumber(localServer.healthTimeoutMs, 200, 3000, 500);
  localServer.syncIntervalSec = clampNumber(localServer.syncIntervalSec, 15, 600, 60);

  let inferenceMode = raw.inferenceMode;
  if (
    inferenceMode !== 'local_server' &&
    inferenceMode !== 'openai_direct' &&
    inferenceMode !== 'offline_only'
  ) {
    inferenceMode = llm.enabled ? 'openai_direct' : 'offline_only';
  }

  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    inferenceMode,
    localServer,
    rules,
    llm,
    profile,
    sync,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : base.updatedAt,
  };
}

function clampNumber(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export async function getSettings(now: number = Date.now()): Promise<Settings> {
  const raw = await localGet<Partial<Settings>>(SETTINGS_KEY);
  return normalizeSettings(raw, now);
}

export async function saveSettings(partial: Partial<Settings>, now: number = Date.now()): Promise<Settings> {
  const current = await getSettings(now);
  let nextMode = partial.inferenceMode ?? current.inferenceMode;
  if (partial.inferenceMode === undefined && partial.llm?.enabled !== undefined) {
    if (partial.llm.enabled && nextMode === 'offline_only') nextMode = 'openai_direct';
    else if (!partial.llm.enabled && nextMode === 'openai_direct') nextMode = 'offline_only';
  }
  const merged: Settings = {
    ...current,
    ...partial,
    inferenceMode: nextMode,
    localServer: { ...current.localServer, ...(partial.localServer || {}) },
    rules: { ...current.rules, ...(partial.rules || {}) },
    llm: { ...current.llm, ...(partial.llm || {}) },
    profile: { ...current.profile, ...(partial.profile || {}) },
    sync: {
      ...current.sync,
      ...(partial.sync || {}),
      byos: {
        ...current.sync.byos,
        ...(partial.sync?.byos || {}),
        webdav: { ...current.sync.byos.webdav, ...(partial.sync?.byos?.webdav || {}) },
        gist: { ...current.sync.byos.gist, ...(partial.sync?.byos?.gist || {}) },
      },
    },
    updatedAt: now,
  };
  const normalized = normalizeSettings(merged, now);
  await localSet(SETTINGS_KEY, normalized);
  return normalized;
}

export async function replaceSettings(next: Partial<Settings>, now: number = Date.now()): Promise<Settings> {
  const normalized = normalizeSettings(next, now);
  await localSet(SETTINGS_KEY, normalized);
  return normalized;
}

export async function getSecrets(): Promise<LocalSecrets> {
  const raw = await localGet<Partial<LocalSecrets>>(SECRETS_KEY);
  return { ...createDefaultSecrets(), ...(raw || {}) };
}

export async function saveSecrets(partial: Partial<LocalSecrets>): Promise<LocalSecrets> {
  const current = await getSecrets();
  const next = { ...current, ...partial };
  await localSet(SECRETS_KEY, next);
  return next;
}

export function extractSyncableSettings(settings: Settings): SyncableSettings {
  return {
    inferenceMode: settings.inferenceMode,
    localServer: JSON.parse(JSON.stringify(settings.localServer)),
    rules: JSON.parse(JSON.stringify(settings.rules)),
    llm: JSON.parse(JSON.stringify(settings.llm)),
    updatedAt: settings.updatedAt,
  };
}

export async function getSyncMeta(): Promise<{
  lastSyncAt: number;
  lastByosAt: number;
  lastError?: string;
  pendingPushAt?: number;
  localServerSyncVersion?: number;
}> {
  const raw = await localGet<{
    lastSyncAt: number;
    lastByosAt: number;
    lastError?: string;
    pendingPushAt?: number;
    localServerSyncVersion?: number;
  }>(SYNC_META_KEY);
  return {
    lastSyncAt: raw?.lastSyncAt || 0,
    lastByosAt: raw?.lastByosAt || 0,
    lastError: raw?.lastError,
    pendingPushAt: raw?.pendingPushAt,
    localServerSyncVersion: raw?.localServerSyncVersion || 0,
  };
}

export async function setSyncMeta(partial: {
  lastSyncAt?: number;
  lastByosAt?: number;
  lastError?: string;
  pendingPushAt?: number;
  localServerSyncVersion?: number;
}): Promise<void> {
  const current = await getSyncMeta();
  await localSet(SYNC_META_KEY, { ...current, ...partial });
}

export async function getDailyBudget(now: number = Date.now()): Promise<DailyBudgetState> {
  const today = todayKey(now);
  const raw = await localGet<Partial<DailyBudgetState>>(DAILY_BUDGET_KEY);
  if (!raw || raw.date !== today) {
    return { date: today, calls: 0, estInputTokens: 0, estOutputTokens: 0 };
  }
  return {
    date: today,
    calls: typeof raw.calls === 'number' && Number.isFinite(raw.calls) ? Math.max(0, raw.calls) : 0,
    estInputTokens: typeof raw.estInputTokens === 'number' ? Math.max(0, raw.estInputTokens) : 0,
    estOutputTokens: typeof raw.estOutputTokens === 'number' ? Math.max(0, raw.estOutputTokens) : 0,
  };
}

export async function incrementDailyBudget(
  delta: { calls?: number; estInputTokens?: number; estOutputTokens?: number },
  now: number = Date.now(),
): Promise<DailyBudgetState> {
  const cur = await getDailyBudget(now);
  const next: DailyBudgetState = {
    date: cur.date,
    calls: cur.calls + (delta.calls || 0),
    estInputTokens: cur.estInputTokens + (delta.estInputTokens || 0),
    estOutputTokens: cur.estOutputTokens + (delta.estOutputTokens || 0),
  };
  await localSet(DAILY_BUDGET_KEY, next);
  return next;
}

export const EXPORT_VERSION = 1;

export interface OfflineBackup {
  version: number;
  exportedAt: number;
  settings: Settings;
  authors: import('../types/settings').AuthorProfile[];
  seenItems: Array<{ uid: string; seenAt: number }>;
  aiMarkedItems?: AiMarkedRecord[];
  encryptedApiKey?: string;
}

export function parseOfflineBackup(jsonText: string): OfflineBackup {
  const data = JSON.parse(jsonText);
  if (!data || typeof data !== 'object') throw new Error('备份文件格式无效');
  if (data.version !== 1) throw new Error(`不支持的备份版本: ${String(data.version)}`);
  if (!data.settings || typeof data.settings !== 'object') throw new Error('备份缺少 settings 配置');
  return {
    version: 1,
    exportedAt: typeof data.exportedAt === 'number' ? data.exportedAt : Date.now(),
    settings: normalizeSettings(data.settings),
    authors: Array.isArray(data.authors) ? data.authors : [],
    seenItems: Array.isArray(data.seenItems) ? data.seenItems : [],
    aiMarkedItems: Array.isArray(data.aiMarkedItems) ? data.aiMarkedItems : [],
    encryptedApiKey: typeof data.encryptedApiKey === 'string' ? data.encryptedApiKey : undefined,
  };
}

/** For unit tests: clear in-memory fallback store */
export function _resetMemorySettingsStore(): void {
  for (const k of Object.keys(memoryStore)) delete memoryStore[k];
}
