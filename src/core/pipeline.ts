import type {
  AiMarkedRecord,
  DecisionBadge,
  DecisionMap,
  FeedItem,
  FilterCategory,
  FilterDecision,
  FilteredLog,
  LlmItemScore,
} from '../types/feed';
import type { AuthorProfile, DailyBudgetState, LocalSecrets, Settings } from '../types/settings';
import type { ProcessFeedResult } from '../types/messages';
import {
  extractFeedEntries,
  normalizeFeedEntry,
  rebuildFeedResponse,
} from './adapter/zhihuAdapter';
import { decisionToFilteredLog, runL1HardFilter } from './filter/l1HardFilter';
import { evaluateL2, ensureAuthorProfile, incrementAdStrike, incrementAiStrike } from './filter/l2AutoBan';
import { createAiMarkRecord } from './filter/aiDetector';
import type { TimeDecayResult } from './filter/timeDecay';
import { LlmClient } from './llm/client';
import { LocalServerClient } from './client/localServerClient';
import { scoreCandidates, scoreLocally, type ScoredCandidate } from './llm/scorer';
import { getDailyBudget, getSecrets, getSettings, incrementDailyBudget } from '../storage/settingsStore';
import { ensureDbReady, type SeenItem } from '../storage/db';
import {
  emptyCategoryCounts,
  incrementSessionStats,
  popReadyQueue,
  pushReadyQueue,
  setLlmDegraded,
  type ReadyQueueItem,
  type StatsDelta,
} from '../storage/sessionState';

export const DISPLAY_TARGET = 6;
export const SEEN_DEDUPE_DAYS = 7;
export const FALLBACK_COUNT = 2;

export function isQuestionFeedUrl(url?: string): boolean {
  return typeof url === 'string' && /\/api\/v4\/questions\/\d+\/(?:feeds|answers)(?:[?#/]|$)/.test(url);
}

export interface PipelineStore {
  getSeenUids(uids: string[], sinceMs: number): Promise<Set<string>>;
  markSeen(items: SeenItem[]): Promise<void>;
  getAuthorProfiles(ids: string[]): Promise<AuthorProfile[]>;
  putAuthorProfile(profile: AuthorProfile): Promise<void>;
  getAiMarkedMap?(uids: string[]): Promise<Map<string, AiMarkedRecord>>;
  putAiMarked?(record: AiMarkedRecord): Promise<void>;
  getDailyBudget?(now: number): Promise<DailyBudgetState>;
  incrementDailyBudget?(
    delta: { calls?: number; estInputTokens?: number; estOutputTokens?: number },
    now: number,
  ): Promise<DailyBudgetState>;
  addFilteredLog(log: FilteredLog): Promise<void>;
  removeFilteredLog?(uid: string): Promise<unknown>;
  getLlmCache(key: string): Promise<LlmItemScore | null | undefined>;
  putLlmCache(
    key: string,
    score: LlmItemScore,
    meta: { uid: string; updatedTime: number; profileVersion: number; now: number },
  ): Promise<void>;
}

export interface PipelineSession {
  pushReadyQueue(items: ReadyQueueItem[], limit?: number, now?: number): Promise<ReadyQueueItem[]>;
  popReadyQueue(count: number, now?: number): Promise<ReadyQueueItem[]>;
  incrementSessionStats(delta: StatsDelta, now: number): Promise<unknown>;
  setLlmDegraded(degraded: boolean, reason: string | undefined, now: number): Promise<void>;
}

export interface PipelineDeps {
  store?: PipelineStore;
  session?: PipelineSession;
  /** 显式传入测试/自定义 LLM 客户端；传 null 表示强制无客户端 */
  llmClient?: LlmClient | null;
  /** 显式传入测试/自定义本机常驻服务客户端 */
  localServerClient?: LocalServerClient | null;
  now?: number | (() => number);
}

export function createDbPipelineStore(): PipelineStore {
  return {
    async getSeenUids(uids, sinceMs) {
      const db = await ensureDbReady();
      return db.getSeenUids(uids, sinceMs);
    },
    async markSeen(items) {
      const db = await ensureDbReady();
      await db.markSeen(items);
    },
    async getAuthorProfiles(ids) {
      const db = await ensureDbReady();
      return db.getAuthors(ids);
    },
    async putAuthorProfile(profile) {
      const db = await ensureDbReady();
      await db.putAuthor(profile);
    },
    async getAiMarkedMap(uids) {
      const db = await ensureDbReady();
      return db.getAiMarkedMap(uids);
    },
    async putAiMarked(record) {
      const db = await ensureDbReady();
      await db.putAiMarked(record);
    },
    async getDailyBudget(now) {
      return getDailyBudget(now);
    },
    async incrementDailyBudget(delta, now) {
      return incrementDailyBudget(delta, now);
    },
    async addFilteredLog(log) {
      const db = await ensureDbReady();
      await db.addFilteredLog(log);
    },
    async removeFilteredLog(uid) {
      const db = await ensureDbReady();
      return db.removeFilteredLog(uid);
    },
    async getLlmCache(key) {
      const db = await ensureDbReady();
      const entry = await db.getLlmCache(key);
      return entry?.score ?? null;
    },
    async putLlmCache(key, score, meta) {
      const db = await ensureDbReady();
      await db.putLlmCache({
        cacheKey: key,
        uid: meta.uid,
        updatedTime: meta.updatedTime,
        profileVersion: meta.profileVersion,
        score,
        cachedAt: meta.now,
      });
    },
  };
}

export function createDefaultPipelineSession(): PipelineSession {
  return {
    pushReadyQueue: (items, limit, now) => pushReadyQueue(items, limit, now),
    popReadyQueue: (count, now) => popReadyQueue(count, now),
    incrementSessionStats: (delta, now) => incrementSessionStats(delta, now),
    setLlmDegraded: (degraded, reason, now) => setLlmDegraded(degraded, reason, now),
  };
}

/** 保底展示优先级：优先低分水贴，其次过时内容，尽量避免把硬广放回信息流 */
const FALLBACK_PRIORITY: Record<FilterCategory, number> = {
  LOW_QUALITY: 0,
  OUTDATED_TUTORIAL: 1,
  AI_GENERATED_SLOP: 2,
  AD_STEALTH: 3,
  YANXUAN_PAID: 4,
  BLACKLIST_AUTHOR: 5,
  AD_EXPLICIT: 6,
  AD_COMMERCE_CARD: 7,
  BLACKLIST_KEYWORD: 8,
  DUPLICATE_SEEN: 9,
};

interface BlockedEntry {
  item: FeedItem;
  decision: FilterDecision;
  timeDecay: TimeDecayResult;
}

interface SelectedEntry {
  uid: string;
  rawEntry: Record<string, unknown>;
  decision: FilterDecision;
  finalScore: number;
}

export class Pipeline {
  private store: PipelineStore;
  private session: PipelineSession;
  private llmClientOverride: LlmClient | null | undefined;
  private localServerOverride: LocalServerClient | null | undefined;
  private nowFn: () => number;

  constructor(deps: PipelineDeps = {}) {
    this.store = deps.store || createDbPipelineStore();
    this.session = deps.session || createDefaultPipelineSession();
    this.llmClientOverride = deps.llmClient;
    this.localServerOverride = deps.localServerClient;
    if (typeof deps.now === 'function') this.nowFn = deps.now;
    else if (typeof deps.now === 'number') this.nowFn = () => deps.now as number;
    else this.nowFn = () => Date.now();
  }

  private resolveLocalServerClient(settings: Settings, secrets: LocalSecrets): LocalServerClient | null {
    if (settings.inferenceMode !== 'local_server') return null;
    if (this.localServerOverride !== undefined) return this.localServerOverride;
    if (!settings.localServer?.baseUrl) return null;
    return new LocalServerClient({
      baseUrl: settings.localServer.baseUrl,
      token: secrets.localServerToken || '',
      timeoutMs: settings.localServer.timeoutMs,
      healthTimeoutMs: settings.localServer.healthTimeoutMs,
    });
  }

  private resolveClient(settings: Settings, secrets: LocalSecrets): LlmClient | null {
    if (settings.inferenceMode === 'offline_only' || settings.inferenceMode === 'local_server') return null;
    if (!settings.llm.enabled) return null;
    if (this.llmClientOverride !== undefined) return this.llmClientOverride;
    if (!settings.llm.baseUrl || !settings.llm.model) return null;
    return new LlmClient({
      baseUrl: settings.llm.baseUrl,
      apiKey: secrets.llmApiKey || '',
      model: settings.llm.model,
    });
  }

  private async applyAuthorStrike(
    item: FeedItem,
    profiles: Map<string, AuthorProfile>,
    rules: Settings['rules'],
    now: number,
  ): Promise<void> {
    const existing = profiles.get(item.author.id);
    const base = ensureAuthorProfile(item, existing, now);
    const updated = incrementAdStrike(base, rules, now);
    profiles.set(updated.authorId, updated);
    await this.store.putAuthorProfile(updated);
  }

  private async applyAuthorAiStrike(
    item: FeedItem,
    profiles: Map<string, AuthorProfile>,
    rules: Settings['rules'],
    now: number,
  ): Promise<void> {
    const existing = profiles.get(item.author.id);
    const base = ensureAuthorProfile(item, existing, now);
    const updated = incrementAiStrike(base, rules, now);
    profiles.set(updated.authorId, updated);
    await this.store.putAuthorProfile(updated);
  }

  async processFeed(rawResponse: unknown, url?: string): Promise<ProcessFeedResult> {
    const now = this.nowFn();
    const isQuestionFeed = isQuestionFeedUrl(url);
    const settings = await getSettings(now);
    const rawEntries = extractFeedEntries(rawResponse);

    if (rawEntries.length === 0) {
      return {
        ok: true,
        response: rawResponse,
        decisions: {},
        blockedCount: 0,
        passedCount: 0,
        fallbackUsed: false,
        llmDegraded: false,
      };
    }

    if (!settings.enabled) {
      return {
        ok: true,
        response: rawResponse,
        decisions: {},
        blockedCount: 0,
        passedCount: 0,
        fallbackUsed: false,
        llmDegraded: false,
      };
    }

    const items: FeedItem[] = [];
    for (const entry of rawEntries) {
      try {
        items.push(normalizeFeedEntry(entry));
      } catch {
        // Malformed entry: skip it without breaking the whole feed
      }
    }
    if (items.length === 0) {
      return {
        ok: true,
        response: rawResponse,
        decisions: {},
        blockedCount: 0,
        passedCount: 0,
        fallbackUsed: false,
        llmDegraded: false,
      };
    }

    const rules = settings.rules;
    const uniqueAuthorIds = Array.from(new Set(items.map((i) => i.author.id)));
    const authorList = await this.store.getAuthorProfiles(uniqueAuthorIds);
    const profiles = new Map<string, AuthorProfile>(authorList.map((p) => [p.authorId, p]));
    const aiMarkedMap = this.store.getAiMarkedMap
      ? await this.store.getAiMarkedMap(items.map((i) => i.uid))
      : new Map<string, AiMarkedRecord>();

    const seenSet = isQuestionFeed
      ? new Set<string>()
      : await this.store.getSeenUids(
          items.map((i) => i.uid),
          now - SEEN_DEDUPE_DAYS * 86400 * 1000,
        );
    const batchSeen = new Set<string>(seenSet);
    const statusMap = new Map<string, AuthorProfile['status']>();
    for (const p of profiles.values()) statusMap.set(p.authorId, p.status);

    const blockedList: BlockedEntry[] = [];
    const l1Passed: Array<{
      item: FeedItem;
      timeDecay: TimeDecayResult;
      l1Badges: DecisionBadge[];
      l1AiCollapsible: boolean;
    }> = [];
    const allDecisions: DecisionMap = {};

    // ---------- L1 hard filter ----------
    for (const item of items) {
      const res = runL1HardFilter(item, {
        rules,
        authorStatuses: statusMap,
        aiMarkedMap,
        seenUids: batchSeen,
        isQuestionFeed,
        now,
      });
      allDecisions[item.uid] = res.decision;
      if (!res.decision.passed) {
        blockedList.push({ item, decision: res.decision, timeDecay: res.timeDecay });
        if (
          res.decision.category === 'AD_COMMERCE_CARD' ||
          res.decision.category === 'AD_STEALTH'
        ) {
          await this.applyAuthorStrike(item, profiles, rules, now);
          statusMap.set(item.author.id, profiles.get(item.author.id)?.status || 'normal');
        }
        continue;
      }
      batchSeen.add(item.uid);
      l1Passed.push({
        item,
        timeDecay: res.timeDecay,
        l1Badges: res.decision.badges,
        l1AiCollapsible: Boolean(res.decision.isAiCollapsible),
      });
    }

    // ---------- L2 author profile / auto-ban ----------
    const l2Passed: ScoredCandidate[] = [];
    for (const { item, timeDecay, l1Badges, l1AiCollapsible } of l1Passed) {
      const existing = profiles.get(item.author.id);
      const l2 = evaluateL2(item, existing, rules, now);
      profiles.set(l2.profile.authorId, l2.profile);
      statusMap.set(l2.profile.authorId, l2.profile.status);
      if (!existing || existing.status !== l2.profile.status || existing.adStrikeCount !== l2.profile.adStrikeCount) {
        await this.store.putAuthorProfile(l2.profile);
      }
      if (!l2.passed) {
        const decision: FilterDecision = {
          uid: item.uid,
          passed: false,
          finalScore: 0,
          stage: 'L2_AUTOBAN',
          category: l2.category || 'BLACKLIST_AUTHOR',
          reason: l2.reason || 'Auto-Ban 营销号',
          badges: [],
          authorId: item.author.id,
          authorName: item.author.name,
          authorUrlToken: item.author.urlToken,
          meta: {
            title: item.title,
            url: item.url,
            createdAt: item.timestamps.createdTime,
            updatedAt: item.timestamps.updatedTime,
          },
        };
        allDecisions[item.uid] = decision;
        blockedList.push({ item, decision, timeDecay });
        continue;
      }
      l2Passed.push({
        item,
        timeDecay,
        isWhitelisted: l2.isWhitelisted,
        l1Badges,
        l1AiCollapsible,
      });
    }

    // ---------- L2.5 Local Curator Server OR L3 LLM semantic ranking (or local fallback) ----------
    const secrets = await getSecrets();
    const localServer = this.resolveLocalServerClient(settings, secrets);
    const client = this.resolveClient(settings, secrets);
    const passedList: SelectedEntry[] = [];
    let llmDegraded = false;
    let llmDegradedReason: string | undefined;

    if (localServer && l2Passed.length > 0) {
      // Adapt localServer.scoreBatch into LlmClient-compatible scoreCandidates call for unified scoring formula
      const adapterClient = {
        scoreBatch: async (batchItems: FeedItem[]) => {
          const resp = await localServer.scoreBatch(batchItems, isQuestionFeed ? 'question' : 'feed');
          return resp.results;
        },
      } as unknown as LlmClient;
      const scored = await scoreCandidates(l2Passed, {
        client: adapterClient,
        profileText: settings.profile.text,
        profileVersion: settings.profile.profileVersion,
        settings,
        now,
        questionMode: isQuestionFeed,
      });
      llmDegraded = scored.degraded;
      llmDegradedReason = scored.degradedReason;
      await this.session.setLlmDegraded(llmDegraded, llmDegradedReason, now);

      for (let i = 0; i < l2Passed.length; i++) {
        const cand = l2Passed[i];
        const rawDecision = scored.decisions[i];
        const decision: FilterDecision =
          rawDecision.stage === 'L3_LLM' ? { ...rawDecision, stage: 'L2_LOCAL_ML' } : rawDecision;
        allDecisions[decision.uid] = decision;
        if (decision.llmScore?.isAiGeneratedSlop) {
          await this.applyAuthorAiStrike(cand.item, profiles, rules, now);
          statusMap.set(cand.item.author.id, profiles.get(cand.item.author.id)?.status || 'normal');
          if (this.store.putAiMarked && !aiMarkedMap.has(cand.item.uid)) {
            await this.store.putAiMarked(
              createAiMarkRecord({
                uid: cand.item.uid,
                url: cand.item.url,
                title: cand.item.title,
                authorId: cand.item.author.id,
                authorName: cand.item.author.name,
                authorUrlToken: cand.item.author.urlToken,
                source: 'local_ml',
                now,
              }),
            );
          }
        }
        if (decision.passed) {
          passedList.push({
            uid: cand.item.uid,
            rawEntry: cand.item.rawEntry,
            decision,
            finalScore: decision.finalScore,
          });
        } else {
          blockedList.push({ item: cand.item, decision, timeDecay: cand.timeDecay });
          if (decision.category === 'AD_STEALTH') {
            await this.applyAuthorStrike(cand.item, profiles, rules, now);
            statusMap.set(cand.item.author.id, profiles.get(cand.item.author.id)?.status || 'normal');
          }
        }
      }
    } else if (client && l2Passed.length > 0) {
      const cache = {
        get: (key: string) => this.store.getLlmCache(key),
        set: (
          key: string,
          score: LlmItemScore,
          meta: { uid: string; updatedTime: number; profileVersion: number },
        ) =>
          this.store.putLlmCache(key, score, {
            ...meta,
            now,
          }),
      };
      const dailyLimit = settings.llm.dailyCallLimit ?? 30;
      const budgetCheck =
        dailyLimit > 0 && this.store.getDailyBudget
          ? async () => {
              const b = await this.store.getDailyBudget!(now);
              return { allowed: b.calls < dailyLimit, used: b.calls, limit: dailyLimit };
            }
          : undefined;
      const onUsage = this.store.incrementDailyBudget
        ? async (usage: { estInputTokens: number; estOutputTokens: number }) => {
            await this.store.incrementDailyBudget!(
              { calls: 1, estInputTokens: usage.estInputTokens, estOutputTokens: usage.estOutputTokens },
              now,
            );
          }
        : undefined;

      const scored = await scoreCandidates(l2Passed, {
        client,
        profileText: settings.profile.text,
        profileVersion: settings.profile.profileVersion,
        settings,
        now,
        cache,
        questionMode: isQuestionFeed,
        budgetCheck,
        onUsage,
      });
      llmDegraded = scored.degraded;
      llmDegradedReason = scored.degradedReason;
      await this.session.setLlmDegraded(llmDegraded, llmDegradedReason, now);

      for (let i = 0; i < l2Passed.length; i++) {
        const cand = l2Passed[i];
        const decision = scored.decisions[i];
        allDecisions[decision.uid] = decision;
        if (decision.llmScore?.isAiGeneratedSlop) {
          await this.applyAuthorAiStrike(cand.item, profiles, rules, now);
          statusMap.set(cand.item.author.id, profiles.get(cand.item.author.id)?.status || 'normal');
          if (this.store.putAiMarked && !aiMarkedMap.has(cand.item.uid)) {
            await this.store.putAiMarked(
              createAiMarkRecord({
                uid: cand.item.uid,
                url: cand.item.url,
                title: cand.item.title,
                authorId: cand.item.author.id,
                authorName: cand.item.author.name,
                authorUrlToken: cand.item.author.urlToken,
                source: 'llm',
                now,
              }),
            );
          }
        }
        if (decision.passed) {
          passedList.push({
            uid: cand.item.uid,
            rawEntry: cand.item.rawEntry,
            decision,
            finalScore: decision.finalScore,
          });
        } else {
          blockedList.push({ item: cand.item, decision, timeDecay: cand.timeDecay });
          if (
            decision.stage === 'L3_LLM' &&
            decision.category === 'AD_STEALTH'
          ) {
            await this.applyAuthorStrike(cand.item, profiles, rules, now);
            statusMap.set(cand.item.author.id, profiles.get(cand.item.author.id)?.status || 'normal');
          }
        }
      }
    } else {
      if (settings.llm.enabled && !client) {
        llmDegraded = true;
        llmDegradedReason = 'LLM 未正确配置（缺少 Base URL 或 Model）';
        await this.session.setLlmDegraded(true, llmDegradedReason, now);
      } else {
        await this.session.setLlmDegraded(false, undefined, now);
      }
      for (const cand of l2Passed) {
        const decision = scoreLocally(cand.item, cand.timeDecay, cand.isWhitelisted, now, {
          l1Badges: cand.l1Badges,
          l1AiCollapsible: cand.l1AiCollapsible,
        });
        allDecisions[cand.item.uid] = decision;
        passedList.push({
          uid: cand.item.uid,
          rawEntry: cand.item.rawEntry,
          decision,
          finalScore: decision.finalScore,
        });
      }
    }

    // ---------- Fill target response, overflow buffer, fallback ----------
    let selected: SelectedEntry[];
    if (isQuestionFeed) {
      // 问题详情页：保持原顺序返回全部通过回答，严禁读写首页 readyQueue 造成跨题串流
      selected = [...passedList];
    } else {
      passedList.sort((a, b) => {
        if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
        return 0;
      });

      selected = passedList.slice(0, DISPLAY_TARGET);
      const overflow = passedList.slice(DISPLAY_TARGET);
      if (overflow.length > 0) {
        await this.session.pushReadyQueue(
          overflow.map((e) => ({
            uid: e.uid,
            decision: e.decision,
            rawEntry: e.rawEntry,
            queuedAt: now,
          })),
          undefined,
          now,
        );
      }

      if (selected.length < DISPLAY_TARGET) {
        let need = DISPLAY_TARGET - selected.length;
        const positioned = new Set(selected.map((s) => s.uid));
        let guard = 0;
        while (need > 0 && guard < 4) {
          guard += 1;
          const popped = await this.session.popReadyQueue(need, now);
          if (popped.length === 0) break;
          for (const q of popped) {
            if (positioned.has(q.uid)) continue;
            positioned.add(q.uid);
            selected.push({
              uid: q.uid,
              rawEntry: q.rawEntry,
              decision: q.decision,
              finalScore: q.decision.finalScore,
            });
            allDecisions[q.uid] = q.decision;
            need -= 1;
            if (need <= 0) break;
          }
          if (popped.length < need) break;
        }
      }
    }

    let fallbackUsed = false;
    const fallbackUids = new Set<string>();
    if (selected.length === 0 && blockedList.length > 0) {
      const sortedBlocked = [...blockedList].sort((a, b) => {
        const pa = FALLBACK_PRIORITY[a.decision.category || 'LOW_QUALITY'] ?? 9;
        const pb = FALLBACK_PRIORITY[b.decision.category || 'LOW_QUALITY'] ?? 9;
        if (pa !== pb) return pa - pb;
        if (b.decision.finalScore !== a.decision.finalScore) {
          return b.decision.finalScore - a.decision.finalScore;
        }
        return b.item.stats.voteupCount - a.item.stats.voteupCount;
      });
      const picks = sortedBlocked.slice(0, isQuestionFeed ? 1 : FALLBACK_COUNT);
      for (const pick of picks) {
        fallbackUsed = true;
        fallbackUids.add(pick.item.uid);
        const fbDecision: FilterDecision = {
          ...pick.decision,
          passed: true,
          stage: undefined,
          badges: [{ text: '⚠️ 保底展示', variant: 'warn_outdated' }],
          reason: '全部候选被过滤，保底展示',
        };
        allDecisions[pick.item.uid] = fbDecision;
        selected.push({
          uid: pick.item.uid,
          rawEntry: pick.item.rawEntry,
          decision: fbDecision,
          finalScore: fbDecision.finalScore,
        });
      }
    }

    // ---------- Persist logs / seen / stats ----------
    const loggedBlocked: BlockedEntry[] = blockedList.filter((b) => !fallbackUids.has(b.item.uid));
    for (const b of loggedBlocked) {
      await this.store.addFilteredLog(decisionToFilteredLog(b.item, b.decision, now));
    }

    const displayed = selected;
    if (!isQuestionFeed && displayed.length > 0) {
      await this.store.markSeen(displayed.map((d) => ({ uid: d.uid, seenAt: now })));
    }

    const blockedCounts = emptyCategoryCounts();
    for (const b of loggedBlocked) {
      const cat = b.decision.category || 'LOW_QUALITY';
      blockedCounts[cat] += 1;
    }
    const passedCount = displayed.length;
    await this.session.incrementSessionStats(
      { blocked: blockedCounts, passed: passedCount },
      now,
    );

    const orderedEntries = displayed.map((d) => d.rawEntry);
    const response = rebuildFeedResponse(rawResponse, orderedEntries);

    const decisionsOut: DecisionMap = { ...allDecisions };
    for (const d of displayed) decisionsOut[d.uid] = d.decision;

    return {
      ok: true,
      response,
      decisions: decisionsOut,
      blockedCount: loggedBlocked.length,
      passedCount,
      fallbackUsed,
      llmDegraded,
      llmDegradedReason,
    };
  }

  /**
   * 首屏 SSR DOM 兜底：仅执行 L1 硬过滤（+作者状态/时间衰减），
   * 不上报已读（避免与随后 API 首屏冲突），记录拦截日志与会话统计。
   */
  async processSsrEntries(
    rawEntries: Record<string, unknown>[],
    opts?: { isQuestionPage?: boolean },
  ): Promise<{ decisions: DecisionMap }> {
    const now = this.nowFn();
    const settings = await getSettings(now);
    const decisions: DecisionMap = {};
    if (!settings.enabled || !settings.rules.enableSsrFallback || !rawEntries.length) {
      return { decisions };
    }

    const items: FeedItem[] = [];
    for (const entry of rawEntries) {
      try {
        items.push(normalizeFeedEntry(entry));
      } catch {
        // skip malformed
      }
    }
    if (!items.length) return { decisions };

    const rules = settings.rules;
    const authorList = await this.store.getAuthorProfiles(
      Array.from(new Set(items.map((i) => i.author.id))),
    );
    const profiles = new Map(authorList.map((p) => [p.authorId, p]));
    const statusMap = new Map<string, AuthorProfile['status']>();
    for (const p of profiles.values()) statusMap.set(p.authorId, p.status);
    const aiMarkedMap = this.store.getAiMarkedMap
      ? await this.store.getAiMarkedMap(items.map((i) => i.uid))
      : new Map<string, AiMarkedRecord>();

    const blockedCounts = emptyCategoryCounts();
    let blockedTotal = 0;
    let passedTotal = 0;

    for (const item of items) {
      const res = runL1HardFilter(item, {
        rules,
        authorStatuses: statusMap,
        aiMarkedMap,
        seenUids: new Set(),
        isQuestionFeed: Boolean(opts?.isQuestionPage),
        now,
      });
      if (!res.decision.passed) {
        decisions[item.uid] = res.decision;
        await this.store.addFilteredLog(decisionToFilteredLog(item, res.decision, now));
        const cat = res.decision.category || 'LOW_QUALITY';
        blockedCounts[cat] += 1;
        blockedTotal += 1;
        if (
          res.decision.category === 'AD_COMMERCE_CARD' ||
          res.decision.category === 'AD_STEALTH'
        ) {
          await this.applyAuthorStrike(item, profiles, rules, now);
        }
      } else {
        const badges = [...res.decision.badges];
        if (statusMap.get(item.author.id) === 'whitelist') {
          badges.push({ text: '✓ 关注', variant: 'whitelist' });
        }
        decisions[item.uid] = { ...res.decision, badges };
        passedTotal += 1;
      }
    }

    await this.session.incrementSessionStats({ blocked: blockedCounts, passed: passedTotal }, now);
    void blockedTotal;
    return { decisions };
  }
}

let sharedPipeline: Pipeline | null = null;

export function getPipeline(): Pipeline {
  if (!sharedPipeline) sharedPipeline = new Pipeline();
  return sharedPipeline;
}
