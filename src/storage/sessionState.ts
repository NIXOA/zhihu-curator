import type {
  DecisionBadge,
  FilterCategory,
  FilterDecision,
} from '../types/feed';

export interface ReadyQueueItem {
  uid: string;
  /** 通过的条目若来自 LLM/本地打分，保存完整决策以便回填时挂载角标 */
  decision: FilterDecision;
  /** 原始知乎 entry，用于回填 response.data */
  rawEntry: Record<string, unknown>;
  queuedAt: number;
}

export interface SessionStats {
  date: string;
  totalBlocked: number;
  totalPassed: number;
  byCategory: Record<FilterCategory, number>;
  llmDegraded: boolean;
  llmDegradedReason?: string;
  lastUpdated: number;
}

export interface SessionStateSnapshot {
  readyQueue: ReadyQueueItem[];
  cooldownUntil: number;
  cooldownReason?: string;
  sessionStats: SessionStats;
  lastRateLimitAt: number;
  /** 画像增量修订提示触发计数 */
  strongFeedbackCount: number;
  revisionPromptShown: boolean;
}

export const ALL_CATEGORIES: FilterCategory[] = [
  'AD_EXPLICIT',
  'AD_COMMERCE_CARD',
  'AD_STEALTH',
  'YANXUAN_PAID',
  'OUTDATED_TUTORIAL',
  'AI_GENERATED_SLOP',
  'LOW_QUALITY',
  'BLACKLIST_AUTHOR',
  'BLACKLIST_KEYWORD',
  'DUPLICATE_SEEN',
];

export function emptyCategoryCounts(): Record<FilterCategory, number> {
  const out = {} as Record<FilterCategory, number>;
  for (const c of ALL_CATEGORIES) out[c] = 0;
  return out;
}

export function todayKey(now: number = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createEmptyStats(now: number = Date.now()): SessionStats {
  return {
    date: todayKey(now),
    totalBlocked: 0,
    totalPassed: 0,
    byCategory: emptyCategoryCounts(),
    llmDegraded: false,
    lastUpdated: now,
  };
}

export function createEmptyState(now: number = Date.now()): SessionStateSnapshot {
  return {
    readyQueue: [],
    cooldownUntil: 0,
    cooldownReason: undefined,
    sessionStats: createEmptyStats(now),
    lastRateLimitAt: 0,
    strongFeedbackCount: 0,
    revisionPromptShown: false,
  };
}

const STATE_KEY = 'zc_session_state_v1';

type StorageAreaLike = {
  get: (keys: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function getSessionArea(): StorageAreaLike | null {
  try {
    const g = globalThis as any;
    if (g.chrome?.storage?.session?.get) {
      return {
        get: (keys) =>
          new Promise((resolve) => {
            try {
              const maybe = g.chrome.storage.session.get(keys, (res: Record<string, unknown>) => resolve(res || {}));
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
              const maybe = g.chrome.storage.session.set(items, () => resolve());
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

// In-memory fallback (Node tests / environments without chrome.storage.session)
let fallbackState: SessionStateSnapshot | null = null;
// Serialize concurrent read-modify-write updates in the same SW/process
let updateChain: Promise<unknown> = Promise.resolve();

function cloneState(state: SessionStateSnapshot): SessionStateSnapshot {
  return JSON.parse(JSON.stringify(state)) as SessionStateSnapshot;
}

function normalizeState(raw: Partial<SessionStateSnapshot> | undefined, now: number): SessionStateSnapshot {
  const base = createEmptyState(now);
  if (!raw) return base;
  const stats = raw.sessionStats
    ? {
        ...base.sessionStats,
        ...raw.sessionStats,
        byCategory: { ...emptyCategoryCounts(), ...(raw.sessionStats.byCategory || {}) },
      }
    : base.sessionStats;
  return {
    ...base,
    ...raw,
    readyQueue: Array.isArray(raw.readyQueue) ? raw.readyQueue : [],
    cooldownUntil: typeof raw.cooldownUntil === 'number' ? raw.cooldownUntil : 0,
    sessionStats: stats,
    lastRateLimitAt: typeof raw.lastRateLimitAt === 'number' ? raw.lastRateLimitAt : 0,
    strongFeedbackCount: typeof raw.strongFeedbackCount === 'number' ? raw.strongFeedbackCount : 0,
    revisionPromptShown: Boolean(raw.revisionPromptShown),
  };
}

function maybeResetStatsForNewDay(state: SessionStateSnapshot, now: number): boolean {
  if (state.sessionStats.date !== todayKey(now)) {
    state.sessionStats = createEmptyStats(now);
    return true;
  }
  return false;
}

export async function getSessionState(now: number = Date.now()): Promise<SessionStateSnapshot> {
  const area = getSessionArea();
  let raw: Partial<SessionStateSnapshot> | undefined;
  if (area) {
    const res = await area.get(STATE_KEY);
    raw = res?.[STATE_KEY] as Partial<SessionStateSnapshot> | undefined;
  } else {
    raw = fallbackState ?? undefined;
  }
  const state = normalizeState(raw, now);
  if (maybeResetStatsForNewDay(state, now)) {
    await writeState(state);
  }
  return state;
}

async function writeState(state: SessionStateSnapshot): Promise<void> {
  const area = getSessionArea();
  if (area) {
    await area.set({ [STATE_KEY]: state });
  } else {
    fallbackState = cloneState(state);
  }
}

export async function updateSessionState(
  updater: (state: SessionStateSnapshot, now: number) => void | Promise<void>,
  now: number = Date.now(),
): Promise<SessionStateSnapshot> {
  const run = async (): Promise<SessionStateSnapshot> => {
    const state = await getSessionState(now);
    await updater(state, now);
    await writeState(state);
    return state;
  };
  const next = updateChain.then(run, run);
  updateChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function resetSessionState(): Promise<void> {
  const state = createEmptyState();
  await writeState(state);
}

/** For unit tests: clear in-memory fallback state */
export function _resetMemorySessionState(): void {
  fallbackState = null;
}

// ---- readyQueue ----

export const READY_QUEUE_LIMIT = 30;

export async function getReadyQueue(now: number = Date.now()): Promise<ReadyQueueItem[]> {
  const state = await getSessionState(now);
  return state.readyQueue;
}

export async function pushReadyQueue(
  items: ReadyQueueItem[],
  limit: number = READY_QUEUE_LIMIT,
  now: number = Date.now(),
): Promise<ReadyQueueItem[]> {
  if (items.length === 0) return getReadyQueue(now);
  const state = await updateSessionState((s) => {
    const existing = s.readyQueue.filter((q) => !items.some((i) => i.uid === q.uid));
    const merged = [...existing, ...items].sort((a, b) => b.decision.finalScore - a.decision.finalScore);
    s.readyQueue = merged.slice(0, limit);
  }, now);
  return state.readyQueue;
}

export async function popReadyQueue(count: number, now: number = Date.now()): Promise<ReadyQueueItem[]> {
  if (count <= 0) return [];
  let popped: ReadyQueueItem[] = [];
  await updateSessionState((s) => {
    const sorted = [...s.readyQueue].sort((a, b) => b.decision.finalScore - a.decision.finalScore);
    popped = sorted.slice(0, count);
    s.readyQueue = sorted.slice(count);
  }, now);
  return popped;
}

export async function clearReadyQueue(now: number = Date.now()): Promise<void> {
  await updateSessionState((s) => {
    s.readyQueue = [];
  }, now);
}

// ---- cooldown ----

export async function setCooldownUntil(until: number, reason?: string): Promise<void> {
  await updateSessionState((s) => {
    s.cooldownUntil = Math.max(s.cooldownUntil, until);
    s.cooldownReason = reason;
  });
}

export async function clearCooldown(): Promise<void> {
  await updateSessionState((s) => {
    s.cooldownUntil = 0;
    s.cooldownReason = undefined;
  });
}

export async function isInCooldown(now: number = Date.now()): Promise<boolean> {
  const state = await getSessionState(now);
  return state.cooldownUntil > now;
}

export async function getCooldownUntil(): Promise<number> {
  const state = await getSessionState();
  return state.cooldownUntil;
}

// ---- stats ----

export interface StatsDelta {
  blocked?: Partial<Record<FilterCategory, number>>;
  passed?: number;
}

export async function incrementSessionStats(delta: StatsDelta, now: number = Date.now()): Promise<SessionStats> {
  const state = await updateSessionState((s) => {
    const stats = s.sessionStats;
    if (delta.blocked) {
      for (const [cat, n] of Object.entries(delta.blocked)) {
        if (!n) continue;
        stats.byCategory[cat as FilterCategory] = (stats.byCategory[cat as FilterCategory] || 0) + n;
        stats.totalBlocked += n;
      }
    }
    if (delta.passed) stats.totalPassed += delta.passed;
    stats.lastUpdated = now;
  }, now);
  return state.sessionStats;
}

export async function setLlmDegraded(
  degraded: boolean,
  reason?: string,
  now: number = Date.now(),
): Promise<void> {
  await updateSessionState((s) => {
    s.sessionStats.llmDegraded = degraded;
    s.sessionStats.llmDegradedReason = degraded ? reason : undefined;
    s.sessionStats.lastUpdated = now;
  }, now);
}

export async function getSessionStats(now: number = Date.now()): Promise<SessionStats> {
  const state = await getSessionState(now);
  return state.sessionStats;
}

export async function markRateLimit(now: number = Date.now()): Promise<void> {
  await updateSessionState((s) => {
    s.lastRateLimitAt = now;
  }, now);
}

export async function getLastRateLimitAt(): Promise<number> {
  const state = await getSessionState();
  return state.lastRateLimitAt;
}

export async function bumpStrongFeedbackCount(): Promise<number> {
  let count = 0;
  await updateSessionState((s) => {
    s.strongFeedbackCount += 1;
    count = s.strongFeedbackCount;
  });
  return count;
}

export async function markRevisionPromptShown(): Promise<void> {
  await updateSessionState((s) => {
    s.revisionPromptShown = true;
  });
}

export async function resetRevisionFeedbackState(): Promise<void> {
  await updateSessionState((s) => {
    s.strongFeedbackCount = 0;
    s.revisionPromptShown = false;
  });
}

// ---- account sync progress ----

const PROGRESS_KEY = 'zc_account_sync_progress';

export async function setAccountSyncProgress(progress: import('../types/settings').AccountSyncProgress): Promise<void> {
  const area = getSessionArea();
  if (area) {
    await area.set({ [PROGRESS_KEY]: progress });
  } else {
    fallbackProgress = progress;
  }
}

let fallbackProgress: import('../types/settings').AccountSyncProgress | null = null;

export async function getAccountSyncProgress(): Promise<import('../types/settings').AccountSyncProgress> {
  const area = getSessionArea();
  let raw: any;
  if (area) {
    const res = await area.get(PROGRESS_KEY);
    raw = res?.[PROGRESS_KEY];
  } else {
    raw = fallbackProgress;
  }
  return (
    raw || {
      running: false,
      stage: 'idle',
      current: 0,
      total: 0,
      message: '尚未同步',
    }
  );
}

export type { FilterDecision, DecisionBadge };
