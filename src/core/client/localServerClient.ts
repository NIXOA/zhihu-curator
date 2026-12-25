import type { AiMarkedRecord, FeedItem, LlmItemScore } from '../../types/feed';
import type { AccountSamples, AuthorProfile } from '../../types/settings';

export class LocalServerError extends Error {
  code: 'CIRCUIT_OPEN' | 'TIMEOUT' | 'AUTH' | 'HTTP' | 'NETWORK';
  status?: number;
  constructor(code: LocalServerError['code'], message: string, status?: number) {
    super(message);
    this.name = 'LocalServerError';
    this.code = code;
    this.status = status;
  }
}

export interface LocalServerHealth {
  status: 'ok';
  version: string;
  embedderBackend: string;
  modelsLoaded: boolean;
  syncVersion: number;
  centroidCount: number;
  aiModelTrained: boolean;
  adModelTrained: boolean;
  llmFallbackEnabled: boolean;
  llmBudgetRemaining: number;
}

export interface LocalServerScoreResponse {
  results: LlmItemScore[];
  syncVersion: number;
  latencyMs: number;
}

export interface LocalServerSyncState {
  syncVersion: number;
  aiMarked: AiMarkedRecord[];
  authors: AuthorProfile[];
}

export interface LocalServerClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  healthTimeoutMs?: number;
  circuitCooldownMs?: number;
  deviceId?: string;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
}

export const DEFAULT_LOCAL_SERVER_TIMEOUT_MS = 2500;
export const DEFAULT_LOCAL_HEALTH_TIMEOUT_MS = 500;
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000;

/** Shared in-process circuit breaker keyed by normalized baseUrl */
const circuitOpenUntilByHost = new Map<string, number>();

export function resetLocalServerCircuit(baseUrl?: string): void {
  if (!baseUrl) {
    circuitOpenUntilByHost.clear();
  } else {
    circuitOpenUntilByHost.delete(normalizeBase(baseUrl));
  }
}

function normalizeBase(url: string): string {
  return (url || '').trim().replace(/\/+$/, '');
}

export class LocalServerClient {
  private baseUrl: string;
  private token: string;
  private timeoutMs: number;
  private healthTimeoutMs: number;
  private circuitCooldownMs: number;
  private deviceId: string;
  private fetchImpl: typeof fetch;
  private nowFn: () => number;

  constructor(opts: LocalServerClientOptions) {
    this.baseUrl = normalizeBase(opts.baseUrl);
    this.token = (opts.token || '').trim();
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_LOCAL_SERVER_TIMEOUT_MS;
    this.healthTimeoutMs = opts.healthTimeoutMs ?? DEFAULT_LOCAL_HEALTH_TIMEOUT_MS;
    this.circuitCooldownMs = opts.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;
    this.deviceId = opts.deviceId || 'chrome-ext';
    this.fetchImpl = opts.fetchImpl || ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  isCircuitOpen(): boolean {
    const until = circuitOpenUntilByHost.get(this.baseUrl) || 0;
    return until > this.nowFn();
  }

  private tripCircuit(): void {
    circuitOpenUntilByHost.set(this.baseUrl, this.nowFn() + this.circuitCooldownMs);
  }

  private clearCircuit(): void {
    circuitOpenUntilByHost.delete(this.baseUrl);
  }

  private async requestJson<T>(
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number; skipAuth?: boolean; respectCircuit?: boolean } = {},
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new LocalServerError('NETWORK', '未配置本机常驻服务地址');
    }
    if (init.respectCircuit !== false && this.isCircuitOpen()) {
      throw new LocalServerError('CIRCUIT_OPEN', '本机服务熔断冷却中，已自动降级本地规则');
    }

    const controller = new AbortController();
    const timeoutMs = init.timeoutMs ?? this.timeoutMs;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (!init.skipAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method: init.method || 'GET',
          headers,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: controller.signal,
        });
      } catch (e) {
        this.tripCircuit();
        if (timedOut || (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError'))) {
          throw new LocalServerError('TIMEOUT', `本机服务响应超时（${timeoutMs}ms），已降级本地规则`);
        }
        throw new LocalServerError('NETWORK', `无法连接本机服务（可能休眠或离线），已降级本地规则`);
      }

      if (res.status === 401 || res.status === 403) {
        throw new LocalServerError('AUTH', '本机服务 Bearer Token 鉴权失败，请检查配置', res.status);
      }
      if (!res.ok) {
        if (res.status >= 500) this.tripCircuit();
        throw new LocalServerError('HTTP', `本机服务异常（HTTP ${res.status}）`, res.status);
      }
      this.clearCircuit();
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<LocalServerHealth> {
    return this.requestJson<LocalServerHealth>('/v1/health', {
      method: 'GET',
      timeoutMs: this.healthTimeoutMs,
      skipAuth: true,
      respectCircuit: false,
    });
  }

  async testConnection(): Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    health?: LocalServerHealth;
  }> {
    const start = this.nowFn();
    try {
      const h = await this.health();
      // Verify Bearer token using lightweight delta sync check
      await this.requestJson<LocalServerSyncState>('/v1/sync/state?since=999999999', {
        method: 'GET',
        timeoutMs: Math.max(this.healthTimeoutMs, 1500),
        respectCircuit: false,
      });
      const latencyMs = this.nowFn() - start;
      return {
        ok: true,
        latencyMs,
        health: h,
        message: `连接成功（${latencyMs}ms）· 后端 ${h.embedderBackend} · 兴趣簇 ${h.centroidCount} · 同步版本 v${h.syncVersion}`,
      };
    } catch (e) {
      return {
        ok: false,
        latencyMs: this.nowFn() - start,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async scoreBatch(
    items: FeedItem[],
    pageContext: 'feed' | 'question' | 'search' = 'feed',
  ): Promise<LocalServerScoreResponse> {
    if (items.length === 0) {
      return { results: [], syncVersion: 0, latencyMs: 0 };
    }
    const body = {
      deviceId: this.deviceId,
      pageContext,
      items: items.map((it) => ({
        uid: it.uid,
        title: it.title,
        excerpt: it.llmExcerpt || it.plainText.slice(0, 350),
        authorId: it.author.id,
        authorName: it.author.name,
        authorHeadline: it.author.headline,
        createdTime: it.timestamps.createdTime,
        updatedTime: it.timestamps.updatedTime,
        voteupCount: it.stats.voteupCount,
        commentCount: it.stats.commentCount,
        hasNativeAiLabel: Boolean(it.flags.hasNativeAiLabel),
        hasMarkdownLeak: Boolean(it.flags.hasMarkdownLeak),
      })),
    };
    return this.requestJson<LocalServerScoreResponse>('/v1/score', {
      method: 'POST',
      body,
      timeoutMs: this.timeoutMs,
    });
  }

  async sendFeedback(payload: {
    action:
      | 'mark_ai'
      | 'unmark_ai'
      | 'ban_author'
      | 'unban_author'
      | 'whitelist_author'
      | 'mark_ad'
      | 'unfilter'
      | 'positive';
    item?: { uid: string; url?: string; title?: string; excerpt?: string; updatedTime?: number };
    author?: { authorId: string; urlToken?: string; name?: string; headline?: string };
    rollbackStrike?: boolean;
  }): Promise<{ ok: boolean; syncVersion: number; retrained?: boolean } | null> {
    try {
      return await this.requestJson('/v1/feedback', {
        method: 'POST',
        body: { deviceId: this.deviceId, ...payload },
        timeoutMs: 2000,
      });
    } catch {
      return null;
    }
  }

  async pullSyncState(sinceVersion = 0): Promise<LocalServerSyncState> {
    return this.requestJson<LocalServerSyncState>(`/v1/sync/state?since=${Math.max(0, sinceVersion)}`, {
      method: 'GET',
      timeoutMs: 2500,
    });
  }

  async syncProfile(samples: AccountSamples): Promise<{
    ok: boolean;
    centroidCount: number;
    whitelistCount: number;
    profileVersion: number;
  }> {
    return this.requestJson('/v1/profile/sync', {
      method: 'POST',
      body: {
        collections: samples.collections,
        votes: samples.votes,
        followees: samples.followees,
      },
      timeoutMs: 8000,
    });
  }

  async retrain(): Promise<{
    ok: boolean;
    aiSamples: number;
    adSamples: number;
    aiModelTrained: boolean;
    adModelTrained: boolean;
    durationMs: number;
  }> {
    return this.requestJson('/v1/retrain', {
      method: 'POST',
      body: {},
      timeoutMs: 6000,
      respectCircuit: false,
    });
  }
}
