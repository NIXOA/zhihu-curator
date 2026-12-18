import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Pipeline,
  createDefaultPipelineSession,
  type PipelineStore,
} from '../src/core/pipeline';
import { evaluateTimeDecay } from '../src/core/filter/timeDecay';
import { scoreCandidates, computeFinalScore, type ScoredCandidate } from '../src/core/llm/scorer';
import { LlmClient } from '../src/core/llm/client';
import type { FeedItem, FilteredLog, LlmItemScore } from '../src/types/feed';
import type { AuthorProfile } from '../src/types/settings';
import { createDefaultSettings, _resetMemorySettingsStore, saveSettings } from '../src/storage/settingsStore';
import {
  _resetMemorySessionState,
  getReadyQueue,
  getSessionStats,
  pushReadyQueue,
  getSessionState,
} from '../src/storage/sessionState';
import {
  DAY,
  fixtureEntries,
  itemByTargetId,
  loadFixture,
  makeAnswerEntry,
  NOW,
  NOW_SEC,
} from './helpers';

class MemoryStore implements PipelineStore {
  seen = new Map<string, number>();
  authors = new Map<string, AuthorProfile>();
  logs = new Map<string, FilteredLog>();
  cache = new Map<string, LlmItemScore>();

  async getSeenUids(uids: string[], sinceMs: number): Promise<Set<string>> {
    const out = new Set<string>();
    for (const uid of uids) {
      const at = this.seen.get(uid);
      if (at !== undefined && at >= sinceMs) out.add(uid);
    }
    return out;
  }
  async markSeen(items: Array<{ uid: string; seenAt: number }>): Promise<void> {
    for (const it of items) this.seen.set(it.uid, it.seenAt);
  }
  async getAuthorProfiles(ids: string[]): Promise<AuthorProfile[]> {
    return ids.map((id) => this.authors.get(id)).filter((p): p is AuthorProfile => Boolean(p));
  }
  async putAuthorProfile(profile: AuthorProfile): Promise<void> {
    this.authors.set(profile.authorId, { ...profile });
  }
  async addFilteredLog(log: FilteredLog): Promise<void> {
    this.logs.set(log.uid, log);
  }
  async removeFilteredLog(uid: string): Promise<void> {
    this.logs.delete(uid);
  }
  async getLlmCache(key: string): Promise<LlmItemScore | null> {
    return this.cache.get(key) ?? null;
  }
  async putLlmCache(key: string, score: LlmItemScore): Promise<void> {
    this.cache.set(key, score);
  }
}

function fixtureEntryByTargetId(id: number | string): Record<string, any> {
  const found = fixtureEntries().find((e) => String(e?.target?.id) === String(id));
  if (!found) throw new Error(`entry ${id} not found`);
  return found;
}

function fixtureEntryByCardId(cardId: string): Record<string, any> {
  const found = fixtureEntries().find((e) => e?.card_id === cardId);
  if (!found) throw new Error(`card ${cardId} not found`);
  return found;
}


function uidOfRawEntry(entry: Record<string, any>): string {
  if (entry?.card_id === 'broken_2') return 'unknown_broken_2';
  const t = entry?.target?.type || 'unknown';
  const id = entry?.target?.id;
  const type = entry?.type === 'feed_advert' || entry?.type === 'ad' ? 'ad' : t;
  return `${type}_${id}`;
}

function makeWhitelistedProfile(authorId: string): AuthorProfile {
  return {
    authorId,
    urlToken: authorId,
    name: '白名单作者',
    headline: '',
    status: 'whitelist',
    adStrikeCount: 0,
    createdAt: NOW - 10000,
    updatedAt: NOW - 10000,
    deletedAt: null,
  };
}

async function enableLlm(overrides: Record<string, unknown> = {}) {
  const base = createDefaultSettings(NOW);
  await saveSettings(
    {
      llm: {
        ...base.llm,
        enabled: true,
        baseUrl: 'https://mock.local/v1',
        model: 'mock-model',
        minScore: 55,
        batchSize: 12,
        ...overrides,
      },
      profile: {
        text: '用户关注分布式系统、AI 架构与数学科普，偏好硬核长文，反感软广与情绪故事。',
        profileVersion: 1,
        updatedAt: NOW - 1000,
      },
    },
    NOW,
  );
}

describe('推荐管线 Pipeline', () => {
  beforeEach(() => {
    _resetMemorySessionState();
    _resetMemorySettingsStore();
  });

  it('默认模式：L1 拦截明广/好物/盐选/过时/引流，通过条目按分排序回填并记录日志、统计与已读', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const fixture = loadFixture();
    const result = await pipeline.processFeed(fixture, '/api/v3/feed/topstory/recommend');

    expect(result.ok).toBe(true);
    expect(result.fallbackUsed).toBe(false);
    expect(result.llmDegraded).toBe(false);

    const blockedExpected: Record<string, string> = {
      ad_3003: 'AD_EXPLICIT',
      answer_4004: 'AD_COMMERCE_CARD',
      answer_5005: 'YANXUAN_PAID',
      answer_6006: 'OUTDATED_TUTORIAL',
      answer_12012: 'AD_STEALTH',
    };
    for (const [uid, category] of Object.entries(blockedExpected)) {
      expect(result.decisions[uid].passed).toBe(false);
      expect(result.decisions[uid].category).toBe(category);
      expect(result.decisions[uid].stage).toBe('L1_HARD');
    }
    expect(result.blockedCount).toBe(5);
    expect(store.logs.size).toBe(5);
    expect(Array.from(store.logs.values()).map((l) => l.category).sort()).toEqual(
      Object.values(blockedExpected).sort(),
    );

    // 回填响应保留 paging 且只包含通过条目
    const response = result.response as any;
    expect(response.paging).toEqual(fixture.paging);
    expect(response.data).toHaveLength(6);
    expect(result.passedCount).toBe(6);
    // 所有回填条目都是 passed
    const shownDecisionUids = response.data.map((entry: any) => uidOfRawEntry(entry));
    expect(shownDecisionUids.every((uid: string) => result.decisions[uid]?.passed)).toBe(true);
    // 响应中不含被拦截条目
    const blockedTitles = new Set(
      Object.values(blockedExpected).map((_, i) => Object.keys(blockedExpected)[i]),
    );
    expect(blockedTitles.size).toBe(5);
    const rawBlockedIds = new Set([3003, 4004, 5005, 6006, 12012]);
    for (const entry of response.data) {
      expect(rawBlockedIds.has(Number(entry.target.id))).toBe(false);
    }

    // 溢出 1 条进入 readyQueue（共 7 条通过）
    const queue = await getReadyQueue(NOW);
    expect(queue).toHaveLength(1);
    expect(queue[0].decision.passed).toBe(true);

    // 已读只记录展示的 6 条，不记录溢出队列
    expect(store.seen.size).toBe(6);
    expect(store.seen.has(queue[0].uid)).toBe(false);

    // 2020 创建 2026 微调续命的旧帖：放行并挂警示角标
    const revived = result.decisions['answer_7007'];
    expect(revived.passed).toBe(true);
    expect(revived.badges.some((b) => b.text === '⚠️ 创建于 2020年 · 注意时效')).toBe(true);
    // 常青数学回答无警示角标
    const math = result.decisions['answer_8008'];
    expect(math.passed).toBe(true);
    expect(math.badges.some((b) => b.variant === 'warn_outdated')).toBe(false);

    // 营销号带货计数：MCN 卡片与引流各累计 1 次，未达阈值 2
    expect(store.authors.get('author_mcn')?.adStrikeCount).toBe(1);
    expect(store.authors.get('author_mcn')?.status).toBe('normal');
    expect(store.authors.get('author_stealth')?.adStrikeCount).toBe(1);
    expect(store.authors.get('author_stealth')?.status).toBe('normal');

    // 会话统计
    const stats = await getSessionStats(NOW);
    expect(stats.totalBlocked).toBe(5);
    expect(stats.totalPassed).toBe(6);
    expect(stats.byCategory.AD_EXPLICIT).toBe(1);
    expect(stats.byCategory.AD_COMMERCE_CARD).toBe(1);
    expect(stats.byCategory.YANXUAN_PAID).toBe(1);
    expect(stats.byCategory.OUTDATED_TUTORIAL).toBe(1);
    expect(stats.byCategory.AD_STEALTH).toBe(1);

    // 展示条目 finalScore 单调不增
    const shownScores = response.data.map((entry: any) => result.decisions[uidOfRawEntry(entry)].finalScore);
    for (let i = 1; i < shownScores.length; i++) {
      expect(shownScores[i]).toBeLessThanOrEqual(shownScores[i - 1]);
    }
  });

  it('同一批次重复条目按已读去重拦截', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const entry = fixtureEntryByTargetId(1001);
    const result = await pipeline.processFeed({ data: [entry, entry] });
    const resp = result.response as any;
    expect(resp.data).toHaveLength(1);
    expect(result.decisions['answer_1001']).toBeDefined();
    expect(store.logs.get('answer_1001')?.category).toBe('DUPLICATE_SEEN');
  });

  it('溢出缓冲队列：超过 6 条优质内容进入 readyQueue，下一批不足时自动补量消费', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const entries = Array.from({ length: 8 }, (_, i) =>
      makeAnswerEntry({
        id: 100 + i,
        title: `关于时间与记忆的随想 第${i + 1}篇`,
        content: '<p>这是一篇关于时间感知与记忆整理的随笔，讨论日常观察与思考方式，不涉及任何具体产品。</p>',
        created: NOW_SEC - 30 * DAY,
        updated: NOW_SEC - 30 * DAY,
        authorId: `author_mem_${i}`,
        votes: 100 + i * 10,
      }),
    );
    const first = await pipeline.processFeed({ data: entries });
    const firstResp = first.response as any;
    expect(firstResp.data).toHaveLength(6);
    expect(first.passedCount).toBe(6);
    expect(first.blockedCount).toBe(0);

    const queue = await getReadyQueue(NOW);
    expect(queue).toHaveLength(2);
    expect(queue[0].decision.finalScore).toBeGreaterThanOrEqual(queue[1].decision.finalScore);

    const newEntry = makeAnswerEntry({
      id: 201,
      title: '关于城市漫步的观察笔记',
      content: '<p>记录街巷里的光影与建筑细节，以及步行带来的节奏感。</p>',
      created: NOW_SEC - 10 * DAY,
      updated: NOW_SEC - 10 * DAY,
      authorId: 'author_walk',
    });
    const second = await pipeline.processFeed({ data: [newEntry] });
    const secondResp = second.response as any;
    expect(secondResp.data).toHaveLength(3); // 1 新通过 + 2 队列补量
    expect(second.passedCount).toBe(3);
    expect(second.fallbackUsed).toBe(false);
    expect(await getReadyQueue(NOW)).toHaveLength(0);
    const secondUids = secondResp.data.map((e: any) => `answer_${e.target.id}`);
    expect(secondUids).toContain('answer_201');
    expect(secondUids).toContain(queue[0].uid);
    expect(secondUids).toContain(queue[1].uid);
    expect(second.decisions[queue[0].uid].passed).toBe(true);
    expect(store.seen.has(queue[0].uid)).toBe(true);
  });

  it('全部被拦截且队列为空：从被拦条目中保底返回 2 条并打灰标', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const raw = {
      data: [3003, 4004, 5005, 6006].map((id) => fixtureEntryByTargetId(id)),
    };
    const result = await pipeline.processFeed(raw);
    expect(result.fallbackUsed).toBe(true);
    const resp = result.response as any;
    expect(resp.data).toHaveLength(2);
    const uids = resp.data.map((e: any) => `answer_${e.target.id}`).sort();
    expect(uids).toEqual(['answer_5005', 'answer_6006']);
    for (const uid of uids) {
      expect(result.decisions[uid].passed).toBe(true);
      expect(result.decisions[uid].stage).toBeUndefined();
      expect(result.decisions[uid].badges.some((b) => b.text === '⚠️ 保底展示')).toBe(true);
      expect(result.decisions[uid].reason).toContain('保底');
    }
    // 保底展示的条目不进入回收站日志，其余 2 条仍正常记录
    expect(result.blockedCount).toBe(2);
    expect(store.logs.size).toBe(2);
    expect(store.logs.has('answer_5005')).toBe(false);
    expect(store.logs.has('answer_6006')).toBe(false);
    expect(store.logs.has('ad_3003')).toBe(true);
    expect(store.logs.has('answer_4004')).toBe(true);
    expect(result.passedCount).toBe(2);
  });

  it('队列非空时优先消费 readyQueue，不触发保底展示', async () => {
    _resetMemorySessionState();
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    await pushReadyQueue([
      {
        uid: 'answer_queued',
        decision: {
          uid: 'answer_queued',
          passed: true,
          finalScore: 80,
          badges: [{ text: '⭐ 8.0', variant: 'score' }],
          meta: { title: '已排队内容' },
        },
        rawEntry: { type: 'feed', target: { type: 'answer', id: 777, title: '已排队内容' } },
        queuedAt: NOW,
      },
    ]);
    const raw = { data: [3003, 4004].map((id) => fixtureEntryByTargetId(id)) };
    const result = await pipeline.processFeed(raw);
    expect(result.fallbackUsed).toBe(false);
    const resp = result.response as any;
    expect(resp.data).toHaveLength(1);
    expect(resp.data[0].target.id).toBe(777);
    expect(result.decisions['answer_queued'].passed).toBe(true);
  });

  it('L3 LLM 精排：布尔拦截、综合公式、白名单加权、破圈微扰与阈值过滤', async () => {
    await enableLlm();
    const store = new MemoryStore();
    store.authors.set('author_li', makeWhitelistedProfile('author_li'));
    const pipeline = new Pipeline({ store, now: NOW });

    const coffeeEntry = makeAnswerEntry({
      id: 13013,
      title: '关于手冲咖啡水温的一些心得',
      content: '<p>水温与研磨度会显著影响萃取率，浅烘豆适合稍低水温与更细研磨，多试几次就能找到平衡。</p>',
      created: NOW_SEC - 10 * DAY,
      updated: NOW_SEC - 5 * DAY,
      authorId: 'author_coffee',
      votes: 300,
    });
    const emotionEntry = makeAnswerEntry({
      id: 14014,
      title: '深夜随笔：那些没说出口的话',
      content: '<p>那天夜里我删了又写，写了又删，最后只留下一句晚安。</p>',
      created: NOW_SEC - 10 * DAY,
      updated: NOW_SEC - 5 * DAY,
      authorId: 'author_emotion',
      votes: 50,
    });
    const raw = {
      data: [
        fixtureEntryByTargetId(1001),
        fixtureEntryByTargetId(2002),
        fixtureEntryByTargetId(7007),
        fixtureEntryByTargetId(8008),
        fixtureEntryByTargetId(9009),
        fixtureEntryByTargetId(9999),
        fixtureEntryByCardId('broken_2'),
        coffeeEntry,
        emotionEntry,
      ],
    };

    const scoreMap: Record<string, Partial<LlmItemScore>> = {
      answer_1001: { relevanceScore: 9, qualityScore: 9, tags: ['Raft', '架构'], reason: '硬核共识解析' },
      article_2002: { relevanceScore: 8, qualityScore: 7, tags: ['后端'], reason: '系统讲解日志复制' },
      answer_7007: { relevanceScore: 7, qualityScore: 6, tags: ['数码'], reason: '选购维度清晰' },
      answer_8008: { relevanceScore: 4, qualityScore: 9, tags: ['数学'], reason: '常青数学原理' },
      zvideo_9009: { relevanceScore: 6, qualityScore: 8, tags: ['科普'], reason: '直观科普' },
      unknown_9999: { relevanceScore: 3, qualityScore: 3, tags: [], reason: '信息量不足' },
      unknown_broken_2: { relevanceScore: 5, qualityScore: 5, tags: [], reason: '普通内容' },
      answer_13013: { relevanceScore: 7, qualityScore: 8, isStealthAd: true, tags: ['咖啡'], reason: '文末引流卖课' },
      answer_14014: { relevanceScore: 4, qualityScore: 3, isLowValueEmotion: true, tags: [], reason: '编造情绪故事' },
    };
    const scoreBatch = vi.fn(async (items: FeedItem[]) =>
      items.map((it) => ({
        uid: it.uid,
        relevanceScore: 5,
        qualityScore: 5,
        isStealthAd: false,
        isOutdatedTutorial: false,
        isLowValueEmotion: false,
        tags: [],
        reason: '',
        ...(scoreMap[it.uid] || {}),
      })),
    );
    const mockClient = { scoreBatch } as unknown as LlmClient;
    const pipelineLlm = new Pipeline({ store, now: NOW, llmClient: mockClient });
    const result = await pipelineLlm.processFeed(raw);

    expect(result.llmDegraded).toBe(false);
    expect(scoreBatch).toHaveBeenCalledTimes(1);
    expect(scoreBatch.mock.calls[0][0]).toHaveLength(9);

    // 通过排序：1001(90) > 2002(75.5+8=83.5) > 9009(69) > 8008(62.5+6=68.5) > 7007(65.5)
    const resp = result.response as any;
    const order = resp.data.map((e: any) => uidOfRawEntry(e));
    expect(resp.data).toHaveLength(5);
    expect(order).toEqual(['answer_1001', 'article_2002', 'zvideo_9009', 'answer_8008', 'answer_7007']);

    expect(result.decisions['answer_1001'].finalScore).toBe(90);
    expect(result.decisions['answer_1001'].llmScore?.tags).toEqual(['Raft', '架构']);
    expect(result.decisions['answer_1001'].badges.map((b) => b.text)).toEqual(
      expect.arrayContaining(['⭐ 9.0', '#Raft', '#架构']),
    );

    // 白名单 +8 分与 ✓ 关注 角标
    expect(result.decisions['article_2002'].finalScore).toBe(83.5);
    expect(result.decisions['article_2002'].badges.some((b) => b.text === '✓ 关注' && b.variant === 'whitelist')).toBe(true);

    // 破圈微扰：8008 (Q=9, R=4) 获得 +6；9009 (Q=8, R=6) 不重复奖励
    expect(result.decisions['answer_8008'].finalScore).toBe(68.5);
    expect(result.decisions['zvideo_9009'].finalScore).toBe(69);

    // 续命旧帖保留警示角标
    expect(result.decisions['answer_7007'].badges.map((b) => b.text)).toContain('⚠️ 创建于 2020年 · 注意时效');

    // L3 布尔拦截
    expect(result.decisions['answer_13013'].passed).toBe(false);
    expect(result.decisions['answer_13013'].category).toBe('AD_STEALTH');
    expect(result.decisions['answer_13013'].stage).toBe('L3_LLM');
    expect(result.decisions['answer_14014'].passed).toBe(false);
    expect(result.decisions['answer_14014'].category).toBe('LOW_QUALITY');

    // 低于最低阈值
    expect(result.decisions['unknown_9999'].passed).toBe(false);
    expect(result.decisions['unknown_9999'].category).toBe('LOW_QUALITY');
    expect(result.decisions['unknown_9999'].reason).toContain('低于最低分阈值');
    expect(result.decisions['unknown_broken_2'].passed).toBe(false);
    expect(result.decisions['unknown_broken_2'].finalScore).toBe(50);

    // L3 隐性软广触发作者带货计数 +1
    expect(store.authors.get('author_coffee')?.adStrikeCount).toBe(1);
    expect(store.authors.get('author_coffee')?.status).toBe('normal');

    // 4 条 L3 拦截写入回收站
    expect(store.logs.size).toBe(4);
    expect(store.logs.get('answer_13013')?.stage).toBe('L3_LLM');
    expect(store.logs.get('answer_13013')?.category).toBe('AD_STEALTH');
    expect(result.blockedCount).toBe(4);
  });

  it('同一作者第二次命中软广/带货后自动 Auto-Ban，后续内容在 L1 被拦截', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const first = makeAnswerEntry({
      id: 21001,
      title: '关于手冲咖啡水温的一些心得',
      content: '<p>水温与研磨度会显著影响萃取率，多试几次就能找到平衡。</p><p>关注公众号「咖啡笔记」回复「资料」领取完整冲煮手册。</p>',
      authorId: 'author_repeat',
      authorName: '重复营销号',
      votes: 80,
    });
    const second = makeAnswerEntry({
      id: 21002,
      title: '关于咖啡豆保存的一些心得',
      content: '<p>避光、密封、阴凉处保存即可。</p><p>关注公众号「咖啡笔记」回复「资料」领取保存指南。</p>',
      authorId: 'author_repeat',
      authorName: '重复营销号',
      votes: 90,
    });
    const third = makeAnswerEntry({
      id: 21003,
      title: '关于咖啡杯选择的日常观察',
      content: '<p>杯壁厚薄会影响入口温度与香气聚拢。</p>',
      authorId: 'author_repeat',
      authorName: '重复营销号',
      votes: 70,
    });

    const res1 = await pipeline.processFeed({ data: [first] });
    expect(res1.decisions['answer_21001'].category).toBe('AD_STEALTH');
    expect(store.authors.get('author_repeat')?.adStrikeCount).toBe(1);
    expect(store.authors.get('author_repeat')?.status).toBe('normal');

    const res2 = await pipeline.processFeed({ data: [second] });
    expect(res2.decisions['answer_21002'].category).toBe('AD_STEALTH');
    expect(store.authors.get('author_repeat')?.adStrikeCount).toBe(2);
    expect(store.authors.get('author_repeat')?.status).toBe('auto_banned');

    const filler = makeAnswerEntry({
      id: 21004,
      title: '关于雨天读书的日常随笔',
      content: '<p>雨声和翻页声混在一起，很适合慢慢读一本旧书。</p>',
      authorId: 'author_other',
      authorName: '普通读者',
      votes: 60,
    });
    const res3 = await pipeline.processFeed({ data: [third, filler] });
    expect(res3.fallbackUsed).toBe(false);
    expect(res3.decisions['answer_21004'].passed).toBe(true);
    expect(res3.decisions['answer_21003'].passed).toBe(false);
    expect(res3.decisions['answer_21003'].category).toBe('BLACKLIST_AUTHOR');
    expect(res3.decisions['answer_21003'].reason).toContain('Auto-Ban');
  });

  it('LLM 超时/失败自动熔断降级本地规则排序，不阻塞首屏', async () => {
    await enableLlm({ batchSize: 4 });
    const store = new MemoryStore();
    const scoreBatch = vi.fn(async () => {
      throw new Error('LLM 请求超时（8000ms）');
    });
    const mockClient = { scoreBatch } as unknown as LlmClient;
    const pipeline = new Pipeline({ store, now: NOW, llmClient: mockClient });
    const fixture = loadFixture();
    const result = await pipeline.processFeed(fixture);

    expect(result.ok).toBe(true);
    expect(result.llmDegraded).toBe(true);
    expect(result.llmDegradedReason).toContain('超时');
    expect(scoreBatch).toHaveBeenCalledTimes(1); // 首个子批次失败后熔断剩余批次
    const resp = result.response as any;
    expect(resp.data).toHaveLength(6);
    expect(result.passedCount).toBe(6);
    expect(result.fallbackUsed).toBe(false);
    expect(result.blockedCount).toBe(5);
    expect(store.logs.size).toBe(5);
    for (const entry of resp.data) {
      const dec = result.decisions[uidOfRawEntry(entry)];
      expect(dec).toBeDefined();
      expect(dec.passed).toBe(true);
      expect(dec.finalScore).toBeGreaterThan(0);
      expect(dec.badges.some((b) => b.variant === 'score')).toBe(true);
    }
    const state = await getSessionState(NOW);
    expect(state.sessionStats.llmDegraded).toBe(true);
    expect(state.sessionStats.llmDegradedReason).toContain('超时');
  });

  it('LLM 缓存命中时跳过重复请求并复用同一决策', async () => {
    const cacheMap = new Map<string, LlmItemScore>();
    const cache = {
      get: async (k: string) => cacheMap.get(k) ?? null,
      set: async (k: string, s: LlmItemScore) => {
        cacheMap.set(k, s);
      },
    };
    const scoreBatch = vi.fn(async (items: FeedItem[]) =>
      items.map((it) => ({
        uid: it.uid,
        relevanceScore: 8,
        qualityScore: 8,
        isStealthAd: false,
        isOutdatedTutorial: false,
        isLowValueEmotion: false,
        tags: ['测试'],
        reason: '高质量',
      })),
    );
    const client = { scoreBatch } as unknown as LlmClient;
    const settings = createDefaultSettings(NOW);
    const items = [itemByTargetId(1001), itemByTargetId(2002)];
    const candidates: ScoredCandidate[] = items.map((item) => ({
      item,
      timeDecay: evaluateTimeDecay(item, settings.rules, NOW),
      isWhitelisted: false,
    }));
    const opts = {
      client,
      profileText: '测试档案',
      profileVersion: 1,
      settings,
      now: NOW,
      cache,
    };
    const first = await scoreCandidates(candidates, opts);
    expect(first.llmCalls).toBe(1);
    expect(first.cacheHits).toBe(0);
    expect(scoreBatch).toHaveBeenCalledTimes(1);
    expect(first.decisions.every((d) => d.passed && d.finalScore === 80)).toBe(true);

    const second = await scoreCandidates(candidates, opts);
    expect(second.llmCalls).toBe(0);
    expect(second.cacheHits).toBe(2);
    expect(scoreBatch).toHaveBeenCalledTimes(1);
    expect(second.decisions).toEqual(first.decisions);
    expect(cacheMap.size).toBe(2);
    expect(Array.from(cacheMap.keys()).sort()).toEqual([
      `answer_1001_${items[0].timestamps.updatedTime}_1`,
      `article_2002_${items[1].timestamps.updatedTime}_1`,
    ]);
  });

  it('综合排序公式 computeFinalScore 边界与钳制', () => {
    expect(computeFinalScore({ relevanceScore: 10, qualityScore: 10, isWhitelisted: false, decayPenalty: 0 })).toBe(100);
    expect(computeFinalScore({ relevanceScore: 0, qualityScore: 0, isWhitelisted: false, decayPenalty: 0 })).toBe(0);
    expect(
      computeFinalScore({ relevanceScore: 8, qualityScore: 8, isWhitelisted: true, decayPenalty: 12 }),
    ).toBe(76);
    expect(
      computeFinalScore({ relevanceScore: 5, qualityScore: 5, isWhitelisted: false, decayPenalty: 0, exploreBonus: 6 }),
    ).toBe(56);
    expect(
      computeFinalScore({ relevanceScore: 10, qualityScore: 10, isWhitelisted: true, decayPenalty: 0, exploreBonus: 6 }),
    ).toBe(100);
  });

  it('全局开关关闭时直接透传原始响应，不产生日志与已读', async () => {
    await saveSettings({ enabled: false }, NOW);
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const raw = { data: [fixtureEntryByTargetId(3003)] };
    const result = await pipeline.processFeed(raw);
    expect(result.response).toBe(raw);
    expect(result.decisions).toEqual({});
    expect(result.blockedCount).toBe(0);
    expect(result.passedCount).toBe(0);
    expect(store.logs.size).toBe(0);
    expect(store.seen.size).toBe(0);
  });

  it('首屏 SSR 兜底：L1 过滤并隐藏，写入日志与统计但不写已读（避免与 API 首屏冲突）', async () => {
    const store = new MemoryStore();
    const pipeline = new Pipeline({ store, now: NOW });
    const entries = [1001, 4004, 6006, 7007].map((id) => fixtureEntryByTargetId(id));
    const { decisions } = await pipeline.processSsrEntries(entries);
    expect(decisions['answer_1001'].passed).toBe(true);
    expect(decisions['answer_4004'].passed).toBe(false);
    expect(decisions['answer_4004'].stage).toBe('L1_HARD');
    expect(decisions['answer_4004'].category).toBe('AD_COMMERCE_CARD');
    expect(decisions['answer_6006'].passed).toBe(false);
    expect(decisions['answer_6006'].category).toBe('OUTDATED_TUTORIAL');
    expect(decisions['answer_7007'].passed).toBe(true);
    expect(decisions['answer_7007'].badges.some((b) => b.text === '⚠️ 创建于 2020年 · 注意时效')).toBe(true);
    expect(store.logs.size).toBe(2);
    expect(store.seen.size).toBe(0);
    expect(store.authors.get('author_mcn')?.adStrikeCount).toBe(1);
    const stats = await getSessionStats(NOW);
    expect(stats.totalBlocked).toBe(2);
    expect(stats.totalPassed).toBe(2);

    // 关闭 SSR 兜底开关后返回空决策
    const base = createDefaultSettings(NOW);
    await saveSettings({ rules: { ...base.rules, enableSsrFallback: false } }, NOW);
    const disabled = await pipeline.processSsrEntries([fixtureEntryByTargetId(4004)]);
    expect(disabled.decisions).toEqual({});
  });

  it('问题详情页回答流：执行 L1/L2 过滤，跳过已读去重且不读写首页 readyQueue', async () => {
    _resetMemorySessionState();
    const store = new MemoryStore();
    // 预先把 answer_1001 标记为首页已读，并向首页 readyQueue 放一条无关内容
    store.seen.set('answer_1001', NOW - DAY * 1000);
    await pushReadyQueue([
      {
        uid: 'answer_home_only',
        decision: {
          uid: 'answer_home_only',
          passed: true,
          finalScore: 95,
          badges: [],
          meta: { title: '首页缓冲内容' },
        },
        rawEntry: { type: 'feed', target: { type: 'answer', id: 88888, title: '首页缓冲内容' } },
        queuedAt: NOW,
      },
    ]);

    const pipeline = new Pipeline({ store, now: NOW });
    const raw = {
      data: [
        fixtureEntryByTargetId(1001), // 首页已读，但在问题页不能被去重误杀
        fixtureEntryByTargetId(4004), // MCN 好物卡片，应拦截
        fixtureEntryByTargetId(5005), // 盐选，应拦截
      ],
    };
    const result = await pipeline.processFeed(
      raw,
      'https://www.zhihu.com/api/v4/questions/557238947/feeds?limit=5&offset=0',
    );
    const resp = result.response as any;
    // 只返回本问题的通过回答，绝不混入首页 readyQueue 的 answer_home_only
    expect(resp.data).toHaveLength(1);
    expect(resp.data[0].target.id).toBe(1001);
    expect(result.blockedCount).toBe(2);
    expect(result.decisions['answer_4004'].category).toBe('AD_COMMERCE_CARD');
    expect(result.decisions['answer_5005'].category).toBe('YANXUAN_PAID');
    // 首页 readyQueue 保持原样未被消费
    const remaining = await getReadyQueue();
    expect(remaining.map((q) => q.uid)).toEqual(['answer_home_only']);
  });

  it('问题详情页 L3 精排：拦截隐性软广，但豁免跨界高质回答的首页兴趣阈值', async () => {
    await enableLlm();
    const store = new MemoryStore();
    const client = new LlmClient({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'mock-model',
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  results: [
                    {
                      uid: 'answer_1001',
                      relevanceScore: 2.0, // 与首页兴趣档案无关，但回答质量高
                      qualityScore: 8.5,
                      isStealthAd: false,
                      isOutdatedTutorial: false,
                      isLowValueEmotion: false,
                      tags: ['深度'],
                      reason: '回答扎实，信息密度高',
                    },
                    {
                      uid: 'answer_8008',
                      relevanceScore: 8.0,
                      qualityScore: 6.0,
                      isStealthAd: true,
                      isOutdatedTutorial: false,
                      isLowValueEmotion: false,
                      tags: ['软广'],
                      reason: '隐性带货推广',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      })) as unknown as typeof fetch,
    });

    const pipeline = new Pipeline({ store, llmClient: client, now: NOW });
    const raw = {
      data: [fixtureEntryByTargetId(1001), fixtureEntryByTargetId(8008)],
    };
    const result = await pipeline.processFeed(
      raw,
      'https://www.zhihu.com/api/v4/questions/557238947/feeds?limit=5&offset=0',
    );
    const resp = result.response as any;
    expect(resp.data).toHaveLength(1);
    expect(resp.data[0].target.id).toBe(1001);
    expect(result.decisions['answer_1001'].passed).toBe(true);
    expect(result.decisions['answer_8008'].passed).toBe(false);
    expect(result.decisions['answer_8008'].category).toBe('AD_STEALTH');
  });
});
