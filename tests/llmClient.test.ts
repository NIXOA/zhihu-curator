import { describe, expect, it, vi } from 'vitest';
import {
  extractJsonText,
  LlmClient,
  LlmError,
  parseLlmScores,
} from '../src/core/llm/client';
import { buildScoringSystemPrompt } from '../src/core/llm/prompts';
import { itemByTargetId } from './helpers';

function mockJsonResponse(content: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({
      choices: [{ message: { role: 'assistant', content } }],
    }),
    text: async () => content,
  } as unknown as Response;
}

describe('LLM 客户端与容错解析', () => {
  it('extractJsonText 剥离 Markdown 代码块并提取 JSON', () => {
    expect(extractJsonText('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonText('```\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonText('说明文字\n{"a":1}\n结尾')).toBe('{"a":1}');
    expect(extractJsonText('前缀 [1,2,3] 后缀')).toBe('[1,2,3]');
  });

  it('解析正常 JSON 结果并裁剪字段', () => {
    const content = JSON.stringify({
      results: [
        {
          uid: 'answer_1',
          relevanceScore: 8.6,
          qualityScore: 9,
          isStealthAd: false,
          isOutdatedTutorial: false,
          isLowValueEmotion: false,
          tags: ['端侧AI', '架构', '多余标签'],
          reason: '深度剖析端侧推理优化，时效性新',
        },
      ],
    });
    const scores = parseLlmScores(content);
    expect(scores).toHaveLength(1);
    expect(scores[0].uid).toBe('answer_1');
    expect(scores[0].relevanceScore).toBe(8.6);
    expect(scores[0].tags).toEqual(['端侧AI', '架构']);
  });

  it('解析 Markdown 代码块包裹的 JSON', () => {
    const content = '```json\n' + JSON.stringify({
      results: [
        { uid: 'article_2', relevanceScore: 7, qualityScore: 6.5, isStealthAd: false, isOutdatedTutorial: true, isLowValueEmotion: false, tags: ['后端'], reason: '框架版本已过时' },
      ],
    }) + '\n```';
    const scores = parseLlmScores(content);
    expect(scores).toHaveLength(1);
    expect(scores[0].uid).toBe('article_2');
    expect(scores[0].isOutdatedTutorial).toBe(true);
  });

  it('部分字段缺失 / 非法值容错，不拖累同批其他条目', () => {
    const content = JSON.stringify({
      results: [
        { uid: 'a' },
        { uid: 'b', relevanceScore: 99, qualityScore: -3, tags: 'not-array', reason: 123 },
        { relevanceScore: 8, qualityScore: 8 }, // 缺 uid -> 丢弃
        { uid: 'c', relevanceScore: '7.5', qualityScore: '6', isStealthAd: 'true', tags: ['  ', '标签'], reason: 'ok' },
      ],
    });
    const scores = parseLlmScores(content);
    expect(scores.map((s) => s.uid)).toEqual(['a', 'b', 'c']);
    expect(scores[0].relevanceScore).toBe(5);
    expect(scores[0].qualityScore).toBe(5);
    expect(scores[0].tags).toEqual([]);
    expect(scores[0].reason).toBe('');
    expect(scores[1].relevanceScore).toBe(10);
    expect(scores[1].qualityScore).toBe(0);
    expect(scores[1].tags).toEqual([]);
    expect(scores[2].relevanceScore).toBe(7.5);
    expect(scores[2].isStealthAd).toBe(true);
    expect(scores[2].tags).toEqual(['标签']);
  });

  it('整体 JSON 截断/损坏时按对象局部扫描容错', () => {
    const content =
      '```json\n{"results": [ {"uid":"ok_1","relevanceScore":8,"qualityScore":9,"isStealthAd":false,"isOutdatedTutorial":false,"isLowValueEmotion":false,"tags":["AI"],"reason":"好"}, THIS_IS_BROKEN, {"uid":"ok_3","relevanceScore":6,"qualityScore":7,"isStealthAd":false,"isOutdatedTutorial":false,"isLowValueEmotion":false,"tags":[],"reason":"普通"} ] }\n```';
    const scores = parseLlmScores(content);
    expect(scores.map((s) => s.uid)).toEqual(['ok_1', 'ok_3']);
  });

  it('解析空内容 / 非法内容返回空数组', () => {
    expect(parseLlmScores('')).toEqual([]);
    expect(parseLlmScores('抱歉，我无法完成')).toEqual([]);
    expect(parseLlmScores('{}')).toEqual([]);
  });

  it('LlmClient.scoreBatch 构造 OpenAI 兼容请求并解析响应', async () => {
    const fetchImpl = vi.fn(async () =>
      mockJsonResponse(
        JSON.stringify({
          results: [
            {
              uid: 'answer_1001',
              relevanceScore: 9,
              qualityScore: 8.5,
              isStealthAd: false,
              isOutdatedTutorial: false,
              isLowValueEmotion: false,
              tags: ['架构'],
              reason: '硬核',
            },
          ],
        }),
      ),
    );
    const client = new LlmClient({
      baseUrl: 'https://api.deepseek.com/v1/',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const item = itemByTargetId(1001);
    const scores = await client.scoreBatch([item], '喜欢分布式系统');
    expect(scores).toHaveLength(1);
    expect(scores[0].relevanceScore).toBe(9);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('deepseek-chat');
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('喜欢分布式系统');
    expect(body.messages[0].content).toContain('末尾部分');
    expect(body.messages[1].content).toContain('answer_1001');
    expect(body.messages[1].content).toContain('"created"');
    expect(body.messages[1].content).toContain('"updated"');
  });

  it('Base URL 已包含 /chat/completions 时不重复拼接', async () => {
    const fetchImpl = vi.fn(async () =>
      mockJsonResponse('{"results":[{"uid":"a","relevanceScore":5,"qualityScore":5,"isStealthAd":false,"isOutdatedTutorial":false,"isLowValueEmotion":false,"tags":[],"reason":""}]}'),
    );
    const client = new LlmClient({
      baseUrl: 'http://localhost:11434/v1/chat/completions',
      apiKey: '',
      model: 'qwen2.5:7b',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.scoreBatch([itemByTargetId(1001)], '');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('网络超时触发 AbortController 熔断并抛出 TIMEOUT', async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
      });
    });
    const client = new LlmClient({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'm',
      timeoutMs: 30,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.scoreBatch([itemByTargetId(1001)], '')).rejects.toMatchObject({
      name: 'LlmError',
      code: 'TIMEOUT',
    });
    const testRes = await client.testConnection();
    expect(testRes.ok).toBe(false);
    expect(testRes.message).toContain('超时');
  });

  it('HTTP 401 / 500 抛出带状态码的 LlmError', async () => {
    const unauthorized = new LlmClient({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'bad',
      model: 'm',
      fetchImpl: (async () => mockJsonResponse('invalid key', 401)) as unknown as typeof fetch,
    });
    await expect(unauthorized.scoreBatch([itemByTargetId(1001)], '')).rejects.toMatchObject({
      code: 'HTTP',
      status: 401,
    });

    const serverError = new LlmClient({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'm',
      fetchImpl: (async () => mockJsonResponse('boom', 500)) as unknown as typeof fetch,
    });
    try {
      await serverError.scoreBatch([itemByTargetId(1001)], '');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LlmError);
      expect((e as LlmError).code).toBe('HTTP');
      expect((e as LlmError).status).toBe(500);
    }
  });

  it('返回内容无法解析为评分 JSON 时抛出 PARSE', async () => {
    const client = new LlmClient({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'm',
      fetchImpl: (async () => mockJsonResponse('我是一个模型，不想输出 JSON')) as unknown as typeof fetch,
    });
    await expect(client.scoreBatch([itemByTargetId(1001)], '')).rejects.toMatchObject({ code: 'PARSE' });
  });

  it('testConnection 成功返回延迟与模型回复', async () => {
    const fetchImpl = vi.fn(async () => mockJsonResponse('OK'));
    const client = new LlmClient({
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: 'qwen2.5:7b',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const res = await client.testConnection();
    expect(res.ok).toBe(true);
    expect(res.message).toContain('OK');
    expect(typeof res.latencyMs).toBe('number');
  });

  it('缺少 Base URL 或 Model 时快速失败', async () => {
    const noUrl = new LlmClient({ baseUrl: '', apiKey: '', model: 'm' });
    await expect(noUrl.scoreBatch([itemByTargetId(1001)], '')).rejects.toMatchObject({ code: 'CONFIG' });
    const noModel = new LlmClient({ baseUrl: 'https://x/v1', apiKey: '', model: '' });
    await expect(noModel.scoreBatch([itemByTargetId(1001)], '')).rejects.toMatchObject({ code: 'CONFIG' });
  });

  it('内置 System Prompt 包含当前年月、用户档案与评估标准', () => {
    const prompt = buildScoringSystemPrompt('我关注分布式系统与 AI 架构', Date.UTC(2026, 11, 18));
    expect(prompt).toContain('2026-12');
    expect(prompt).toContain('我关注分布式系统与 AI 架构');
    expect(prompt).toContain('isStealthAd');
    expect(prompt).toContain('relevanceScore');
    expect(prompt).toContain('qualityScore');
    expect(prompt).toContain('isOutdatedTutorial');
    expect(prompt).toContain('isLowValueEmotion');
    expect(prompt).toContain('"results"');
    const empty = buildScoringSystemPrompt('', Date.UTC(2026, 11, 18));
    expect(empty).toContain('用户尚未生成兴趣档案');
  });
});
