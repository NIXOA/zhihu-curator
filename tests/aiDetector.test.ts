import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAiMarkRecord,
  createAiUnmarkTombstone,
  detectMarkdownLeak,
  detectNativeAiLabel,
  isAiMarkedActive,
} from '../src/core/filter/aiDetector';
import { runL1HardFilter } from '../src/core/filter/l1HardFilter';
import { decrementAiStrike, incrementAiStrike } from '../src/core/filter/l2AutoBan';
import { normalizeFeedEntry } from '../src/core/adapter/zhihuAdapter';
import { LlmClient, LlmError, parseLlmScores } from '../src/core/llm/client';
import { buildScoringSystemPrompt } from '../src/core/llm/prompts';
import { Pipeline, type PipelineStore } from '../src/core/pipeline';
import { mergeAiMarkedItems, mergeAuthorProfile } from '../src/storage/sync/mergeStrategy';
import {
  _resetMemorySettingsStore,
  createDefaultSettings,
  getDailyBudget,
  incrementDailyBudget,
  saveSettings,
} from '../src/storage/settingsStore';
import { _resetMemorySessionState } from '../src/storage/sessionState';
import type { AiMarkedRecord, FilteredLog, LlmItemScore } from '../src/types/feed';
import type { AuthorProfile, DailyBudgetState } from '../src/types/settings';
import { makeAnswerEntry, NOW } from './helpers';

function makeAuthor(overrides: Partial<AuthorProfile> = {}): AuthorProfile {
  return {
    authorId: 'author_ai_1',
    urlToken: 'author-ai-1',
    name: '批量AI答主',
    headline: '每日分享干货',
    status: 'normal',
    adStrikeCount: 0,
    aiStrikeCount: 0,
    createdAt: NOW - 10000,
    updatedAt: NOW - 10000,
    deletedAt: null,
    ...overrides,
  };
}

class AiTestStore implements PipelineStore {
  seen = new Map<string, number>();
  authors = new Map<string, AuthorProfile>();
  aiMarks = new Map<string, AiMarkedRecord>();
  logs = new Map<string, FilteredLog>();
  cache = new Map<string, LlmItemScore>();
  budget: DailyBudgetState = { date: '2026-12-18', calls: 0, estInputTokens: 0, estOutputTokens: 0 };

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
  async getAiMarkedMap(uids: string[]): Promise<Map<string, AiMarkedRecord>> {
    const out = new Map<string, AiMarkedRecord>();
    for (const uid of uids) {
      const rec = this.aiMarks.get(uid);
      if (isAiMarkedActive(rec)) out.set(uid, rec!);
    }
    return out;
  }
  async putAiMarked(record: AiMarkedRecord): Promise<void> {
    this.aiMarks.set(record.uid, { ...record });
  }
  async getDailyBudget(): Promise<DailyBudgetState> {
    return { ...this.budget };
  }
  async incrementDailyBudget(delta: {
    calls?: number;
    estInputTokens?: number;
    estOutputTokens?: number;
  }): Promise<DailyBudgetState> {
    this.budget = {
      ...this.budget,
      calls: this.budget.calls + (delta.calls || 0),
      estInputTokens: this.budget.estInputTokens + (delta.estInputTokens || 0),
      estOutputTokens: this.budget.estOutputTokens + (delta.estOutputTokens || 0),
    };
    return { ...this.budget };
  }
  async addFilteredLog(log: FilteredLog): Promise<void> {
    this.logs.set(log.uid, log);
  }
  async getLlmCache(key: string): Promise<LlmItemScore | null> {
    return this.cache.get(key) ?? null;
  }
  async putLlmCache(key: string, score: LlmItemScore): Promise<void> {
    this.cache.set(key, score);
  }
}

describe('v2-Phase 1：AI 回答检测、一键标 AI 与双通道连坐', () => {
  beforeEach(() => {
    _resetMemorySettingsStore();
    _resetMemorySessionState();
  });

  it('detectNativeAiLabel 识别知乎原生 AI 创作声明与结构字段', () => {
    expect(detectNativeAiLabel({ is_ai_generated: true }, '', '')).toBe(true);
    expect(detectNativeAiLabel({ content_sign: { text: '包含 AI 辅助创作' } }, '', '')).toBe(true);
    expect(detectNativeAiLabel({}, '<div class="ContentItem-ai">内容由 AI 生成</div>', '')).toBe(true);
    expect(detectNativeAiLabel({}, '', '普通原创技术分享，讨论 AI 大模型原理与实践。')).toBe(false);
  });

  it('detectMarkdownLeak 识别未清理的 Markdown 残留并豁免代码块', () => {
    const slop = '### 核心原因分析\n**第一点**：值得注意的是...\n**第二点**：总而言之...';
    expect(detectMarkdownLeak(slop)).toBe(true);

    const normalCode = '下面是一段 Markdown 示例：\n```md\n### 标题\n**粗体**\n```\n正文不包含残留语法。';
    expect(detectMarkdownLeak(normalCode)).toBe(false);

    const normalProse = '这是一个很普通的回答，讨论了 2 * 3 = 6 的计算过程。';
    expect(detectMarkdownLeak(normalProse)).toBe(false);
  });

  it('AI 起号作者连坐与撤销回滚（白名单豁免）', () => {
    const rules = createDefaultSettings(NOW).rules;
    const base = makeAuthor();
    const s1 = incrementAiStrike(base, rules, NOW + 100);
    expect(s1.aiStrikeCount).toBe(1);
    expect(s1.status).toBe('normal');

    const s2 = incrementAiStrike(s1, rules, NOW + 200);
    expect(s2.aiStrikeCount).toBe(2);
    expect(s2.status).toBe('auto_banned_ai');

    // 撤销后降回阈值以下自动恢复 normal
    const rolled = decrementAiStrike(s2, rules, NOW + 300);
    expect(rolled.aiStrikeCount).toBe(1);
    expect(rolled.status).toBe('normal');

    // 白名单作者永不自动触发 auto_banned_ai
    const wl = makeAuthor({ status: 'whitelist', aiStrikeCount: 5 });
    const wlNext = incrementAiStrike(wl, rules, NOW + 400);
    expect(wlNext.status).toBe('whitelist');
  });

  it('L1 对已标 AI / 高频 AI 作者在首页拦截、在问题详情页放行并标可折叠', () => {
    const rules = createDefaultSettings(NOW).rules;
    const raw = makeAnswerEntry({
      id: 9001,
      title: '如何看待某框架？',
      content: '<p>这是一个回答正文内容。</p>',
      authorId: 'author_ai_1',
    });
    const item = normalizeFeedEntry(raw);
    const aiMarkedMap = new Map<string, AiMarkedRecord>([
      [item.uid, createAiMarkRecord({ uid: item.uid, authorId: 'author_ai_1', source: 'manual', now: NOW })],
    ]);

    // 首页：直接拦截
    const homeRes = runL1HardFilter(item, { rules, aiMarkedMap, now: NOW, isQuestionFeed: false });
    expect(homeRes.decision.passed).toBe(false);
    expect(homeRes.decision.category).toBe('AI_GENERATED_SLOP');
    expect(homeRes.decision.stage).toBe('USER_MANUAL');

    // 问题详情页：放行并标记 isAiCollapsible 供防跳屏安全折叠
    const qRes = runL1HardFilter(item, { rules, aiMarkedMap, now: NOW, isQuestionFeed: true });
    expect(qRes.decision.passed).toBe(true);
    expect(qRes.decision.isAiCollapsible).toBe(true);
    expect(qRes.decision.badges.some((b) => b.variant === 'warn_ai')).toBe(true);

    // 高频 AI 作者：首页拦截，问题详情页放行折叠
    const statuses = new Map([['author_ai_1', 'auto_banned_ai' as const]]);
    const homeAuthorRes = runL1HardFilter(item, { rules, authorStatuses: statuses, now: NOW, isQuestionFeed: false });
    expect(homeAuthorRes.decision.passed).toBe(false);
    expect(homeAuthorRes.decision.category).toBe('BLACKLIST_AUTHOR');

    const qAuthorRes = runL1HardFilter(item, { rules, authorStatuses: statuses, now: NOW, isQuestionFeed: true });
    expect(qAuthorRes.decision.passed).toBe(true);
    expect(qAuthorRes.decision.isAiCollapsible).toBe(true);
  });

  it('多端同步合并：ai_marked_items 软删除墓碑防复活，aiStrikeCount 取较大值', () => {
    const localMark = createAiMarkRecord({ uid: 'answer_1', authorId: 'a1', now: 1000 });
    const remoteUnmark = createAiUnmarkTombstone(localMark, 'answer_1', 2000);
    const merged = mergeAiMarkedItems([localMark], [remoteUnmark]);
    expect(merged).toHaveLength(1);
    expect(isAiMarkedActive(merged[0])).toBe(false);
    expect(merged[0].deletedAt).toBe(2000);

    const aLocal = makeAuthor({ aiStrikeCount: 1, updatedAt: 3000 });
    const aRemote = makeAuthor({ aiStrikeCount: 3, status: 'auto_banned_ai', updatedAt: 2000 });
    const mergedAuthor = mergeAuthorProfile(aLocal, aRemote);
    expect(mergedAuthor.aiStrikeCount).toBe(3);
  });

  it('LLM Prompt 含 isAiGeneratedSlop 维度，且每日调用预算硬熔断生效', async () => {
    const prompt = buildScoringSystemPrompt('偏好深度技术', NOW, true);
    expect(prompt).toContain('isAiGeneratedSlop');

    const parsed = parseLlmScores(
      JSON.stringify({
        results: [
          {
            uid: 'answer_77',
            relevanceScore: 6,
            qualityScore: 4,
            isStealthAd: false,
            isOutdatedTutorial: false,
            isAiGeneratedSlop: true,
            isLowValueEmotion: false,
            tags: ['套话'],
            reason: '空洞分点八股文',
          },
        ],
      }),
    );
    expect(parsed[0].isAiGeneratedSlop).toBe(true);

    // 每日预算硬熔断：calls 已达上限时不再发出真实 fetch，直接抛 BUDGET 并降级
    const fetchMock = vi.fn();
    const client = new LlmClient({
      baseUrl: 'https://mock.local/v1',
      apiKey: 'k',
      model: 'm',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const item = normalizeFeedEntry(makeAnswerEntry({ id: 9101, title: '测试预算', content: '<p>正文内容很长很详细</p>' }));
    await expect(
      client.scoreBatch([item], '', NOW, {
        budgetCheck: async () => ({ allowed: false, used: 30, limit: 30 }),
      }),
    ).rejects.toMatchObject({ code: 'BUDGET' } satisfies Partial<LlmError>);
    expect(fetchMock).not.toHaveBeenCalled();

    // settingsStore 预算账本按日递增与跨日重置
    const b1 = await incrementDailyBudget({ calls: 1, estInputTokens: 1200, estOutputTokens: 300 }, NOW);
    expect(b1.calls).toBe(1);
    const nextDay = await getDailyBudget(NOW + 2 * 86400 * 1000);
    expect(nextDay.calls).toBe(0);
  });

  it('Pipeline 端到端：LLM 判定 AI 水贴触发作者 aiStrikeCount 连坐，超预算时平滑降级', async () => {
    const store = new AiTestStore();
    const base = createDefaultSettings(NOW);
    await saveSettings(
      {
        llm: { ...base.llm, enabled: true, baseUrl: 'https://mock.local/v1', model: 'mock', dailyCallLimit: 1 },
      },
      NOW,
    );

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                results: [
                  {
                    uid: 'answer_9201',
                    relevanceScore: 7,
                    qualityScore: 5,
                    isStealthAd: false,
                    isOutdatedTutorial: false,
                    isAiGeneratedSlop: true,
                    isLowValueEmotion: false,
                    tags: ['八股'],
                    reason: '模板化 AI 回答',
                  },
                ],
              }),
            },
          },
        ],
      }),
    }));

    const client = new LlmClient({
      baseUrl: 'https://mock.local/v1',
      apiKey: 'k',
      model: 'mock',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const pipeline = new Pipeline({ store, llmClient: client, now: NOW });

    const entry1 = makeAnswerEntry({
      id: 9201,
      title: '第一篇AI水贴',
      content: '<p>总而言之，值得注意的是，这是一个复杂的话题。</p>',
      authorId: 'slop_author',
    });
    const r1 = await pipeline.processFeed({ data: [entry1] }, '/api/v3/feed/topstory/recommend');
    expect(r1.llmDegraded).toBe(false);
    expect(store.authors.get('slop_author')?.aiStrikeCount).toBe(1);
    expect(store.aiMarks.get('answer_9201')?.source).toBe('llm');
    expect(store.budget.calls).toBe(1);

    // 第 2 次调用：超出 dailyCallLimit = 1，自动降级为本地规则且不再触发 fetch
    const entry2 = makeAnswerEntry({
      id: 9202,
      title: '第二篇正常技术文章',
      content: '<p>真实压测数据与源码分析。</p>',
      authorId: 'real_author',
    });
    const r2 = await pipeline.processFeed({ data: [entry2] }, '/api/v3/feed/topstory/recommend');
    expect(r2.llmDegraded).toBe(true);
    expect(r2.llmDegradedReason).toContain('今日 LLM 调用上限');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
