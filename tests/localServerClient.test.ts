import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LocalServerClient,
  LocalServerError,
  resetLocalServerCircuit,
} from '../src/core/client/localServerClient';
import { Pipeline, type PipelineStore } from '../src/core/pipeline';
import { normalizeFeedEntry } from '../src/core/adapter/zhihuAdapter';
import {
  _resetMemorySettingsStore,
  createDefaultSettings,
  saveSettings,
} from '../src/storage/settingsStore';
import { _resetMemorySessionState } from '../src/storage/sessionState';
import type { AiMarkedRecord, FilteredLog, LlmItemScore } from '../src/types/feed';
import type { AuthorProfile } from '../src/types/settings';
import { makeAnswerEntry, NOW } from './helpers';

class SimpleStore implements PipelineStore {
  seen = new Map<string, number>();
  authors = new Map<string, AuthorProfile>();
  aiMarks = new Map<string, AiMarkedRecord>();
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
  async getAiMarkedMap(uids: string[]): Promise<Map<string, AiMarkedRecord>> {
    const out = new Map<string, AiMarkedRecord>();
    for (const uid of uids) {
      const r = this.aiMarks.get(uid);
      if (r && !r.deletedAt) out.set(uid, r);
    }
    return out;
  }
  async putAiMarked(record: AiMarkedRecord): Promise<void> {
    this.aiMarks.set(record.uid, { ...record });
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

describe('LocalServerClient 与 500ms 断线熔断降级', () => {
  beforeEach(() => {
    resetLocalServerCircuit();
    _resetMemorySettingsStore();
    _resetMemorySessionState();
  });

  it('发送 Bearer Token 鉴权头并解析批量推理响应', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('http://100.64.0.2:8765/v1/score');
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-xyz');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          syncVersion: 12,
          latencyMs: 42,
          results: [
            {
              uid: 'answer_501',
              relevanceScore: 8.8,
              qualityScore: 8.5,
              aiSlopProb: 0.08,
              stealthAdProb: 0.05,
              isStealthAd: false,
              isAiGeneratedSlop: false,
              isOutdatedTutorial: false,
              isLowValueEmotion: false,
              tags: ['架构'],
              reason: '',
              source: 'local_ml',
            },
          ],
        }),
      } as unknown as Response;
    });

    const client = new LocalServerClient({
      baseUrl: 'http://100.64.0.2:8765/',
      token: 'secret-xyz',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const item = normalizeFeedEntry(makeAnswerEntry({ id: 501, title: '架构分享', content: '<p>压测实录</p>' }));
    const res = await client.scoreBatch([item], 'feed');
    expect(res.latencyMs).toBe(42);
    expect(res.results[0].relevanceScore).toBe(8.8);
  });

  it('断网/超时立即触发 60 秒熔断冷却，冷却期内直接跳过网络请求，冷却结束后自动恢复', async () => {
    let clock = 1_000_000;
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ results: [], syncVersion: 1, latencyMs: 10 }),
      });

    const client = new LocalServerClient({
      baseUrl: 'http://127.0.0.1:8765',
      token: 'tok',
      circuitCooldownMs: 60_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowFn: () => clock,
    });
    const item = normalizeFeedEntry(makeAnswerEntry({ id: 502, title: '测试断网', content: '<p>正文</p>' }));

    await expect(client.scoreBatch([item])).rejects.toMatchObject({
      code: 'NETWORK',
    } satisfies Partial<LocalServerError>);
    expect(client.isCircuitOpen()).toBe(true);

    // 冷却期内不再打真实网络
    clock += 10_000;
    await expect(client.scoreBatch([item])).rejects.toMatchObject({
      code: 'CIRCUIT_OPEN',
    } satisfies Partial<LocalServerError>);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 60 秒后冷却期满自动恢复
    clock += 60_000;
    expect(client.isCircuitOpen()).toBe(false);
    const recovered = await client.scoreBatch([item]);
    expect(recovered.syncVersion).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('Pipeline 接入 local_server 模式：AI 水贴标记 L2_LOCAL_ML 拦截，服务离线时无缝降级本地规则', async () => {
    const store = new SimpleStore();
    const base = createDefaultSettings(NOW);
    await saveSettings(
      {
        inferenceMode: 'local_server',
        localServer: { ...base.localServer, baseUrl: 'http://127.0.0.1:8765' },
      },
      NOW,
    );

    const onlineClient = new LocalServerClient({
      baseUrl: 'http://127.0.0.1:8765',
      token: 'tok',
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          syncVersion: 5,
          latencyMs: 35,
          results: [
            {
              uid: 'answer_601',
              relevanceScore: 9.0,
              qualityScore: 8.8,
              aiSlopProb: 0.06,
              stealthAdProb: 0.04,
              isStealthAd: false,
              isAiGeneratedSlop: false,
              isOutdatedTutorial: false,
              isLowValueEmotion: false,
              tags: ['AI'],
              reason: '',
              source: 'local_ml',
            },
            {
              uid: 'answer_602',
              relevanceScore: 5.0,
              qualityScore: 3.5,
              aiSlopProb: 0.91,
              stealthAdProb: 0.05,
              isStealthAd: false,
              isAiGeneratedSlop: true,
              isOutdatedTutorial: false,
              isLowValueEmotion: false,
              tags: ['套话'],
              reason: '本机判别疑似 AI 生成 (91%)',
              source: 'local_ml',
            },
          ],
        }),
      })) as unknown as typeof fetch,
    });

    const p1 = new Pipeline({ store, localServerClient: onlineClient, now: NOW });
    const e1 = makeAnswerEntry({ id: 601, title: '端侧模型优化', content: '<p>实测数据</p>', authorId: 'real_1' });
    const e2 = makeAnswerEntry({ id: 602, title: '套话回答', content: '<p>总而言之</p>', authorId: 'ai_bot' });
    const r1 = await p1.processFeed({ data: [e1, e2] }, '/api/v3/feed/topstory/recommend');

    expect(r1.llmDegraded).toBe(false);
    expect(r1.decisions['answer_601'].passed).toBe(true);
    expect(r1.decisions['answer_602'].passed).toBe(false);
    expect(r1.decisions['answer_602'].stage).toBe('L2_LOCAL_ML');
    expect(r1.decisions['answer_602'].category).toBe('AI_GENERATED_SLOP');
    expect(store.authors.get('ai_bot')?.aiStrikeCount).toBe(1);

    // 离线降级验证
    const offlineClient = new LocalServerClient({
      baseUrl: 'http://127.0.0.1:8766',
      token: 'tok',
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    const p2 = new Pipeline({ store, localServerClient: offlineClient, now: NOW });
    const e3 = makeAnswerEntry({ id: 603, title: '离线降级文章', content: '<p>内容</p>', authorId: 'real_2' });
    const r2 = await p2.processFeed({ data: [e3] }, '/api/v3/feed/topstory/recommend');
    expect(r2.llmDegraded).toBe(true);
    expect(r2.decisions['answer_603'].passed).toBe(true);
  });
});
