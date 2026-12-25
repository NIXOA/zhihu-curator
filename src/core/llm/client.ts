import type { LlmItemScore } from '../../types/feed';
import type { FeedItem } from '../../types/feed';
import { buildScoringMessages } from './prompts';

export class LlmError extends Error {
  code: 'TIMEOUT' | 'HTTP' | 'PARSE' | 'NETWORK' | 'CONFIG' | 'BUDGET';
  status?: number;
  constructor(code: LlmError['code'], message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.status = status;
  }
}

export interface ScoreBatchOptions {
  compactOutput?: boolean;
  budgetCheck?: () => Promise<{ allowed: boolean; used: number; limit: number }>;
  onUsage?: (usage: { estInputTokens: number; estOutputTokens: number }) => Promise<void>;
}

export const DEFAULT_LLM_TIMEOUT_MS = 8000;

export interface LlmClientOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

function resolveChatEndpoint(baseUrl: string): string {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

/** 容错 JSON 提取：剥离 Markdown 代码块包裹，定位最外层 JSON 对象/数组 */
export function extractJsonText(content: string): string {
  let text = (content || '').trim();
  // Strip ```json ... ``` or ``` ... ``` fences
  const fenceMatch = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }
  if (text.startsWith('{') || text.startsWith('[')) return text;
  // Find first { or [
  const objStart = text.indexOf('{');
  const arrStart = text.indexOf('[');
  let start = -1;
  if (objStart >= 0 && arrStart >= 0) start = Math.min(objStart, arrStart);
  else start = Math.max(objStart, arrStart);
  if (start < 0) return text;
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  const end = text.lastIndexOf(close);
  if (end > start) return text.slice(start, end + 1);
  return text.slice(start);
}

function braceScanObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inString = false;
  let escape = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1));
        start = -1;
      } else if (depth < 0) {
        depth = 0;
        start = -1;
      }
    }
  }
  return out;
}

function clampScore(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 5;
  return Math.min(10, Math.max(0, Math.round(n * 10) / 10));
}

function normalizeScoreRecord(raw: any): LlmItemScore | null {
  if (!raw || typeof raw !== 'object') return null;
  const uid = typeof raw.uid === 'string' ? raw.uid.trim() : '';
  if (!uid) return null;
  const tagsRaw = Array.isArray(raw.tags) ? raw.tags : [];
  const tags = tagsRaw
    .filter((t: unknown): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t: string) => t.trim().slice(0, 8))
    .slice(0, 2);
  const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 40) : '';
  return {
    uid,
    relevanceScore: clampScore(raw.relevanceScore ?? raw.relevance),
    qualityScore: clampScore(raw.qualityScore ?? raw.quality),
    isStealthAd: raw.isStealthAd === true || raw.isStealthAd === 'true',
    isOutdatedTutorial: raw.isOutdatedTutorial === true || raw.isOutdatedTutorial === 'true',
    isAiGeneratedSlop:
      raw.isAiGeneratedSlop === true ||
      raw.isAiGeneratedSlop === 'true' ||
      raw.isAiSlop === true ||
      raw.isAiSlop === 'true',
    isLowValueEmotion: raw.isLowValueEmotion === true || raw.isLowValueEmotion === 'true',
    source: 'llm_direct',
    tags,
    reason,
  };
}

/**
 * 解析 LLM 返回文本为 LlmItemScore[]：
 * - 自动剥离 Markdown 包裹；
 * - 整体 JSON 解析失败时，逐个对象扫描（brace matching）局部容错；
 * - 单条字段缺失/类型异常使用默认值，单条坏数据不影响同批其余条目。
 */
export function parseLlmScores(content: string): LlmItemScore[] {
  const text = extractJsonText(content || '');
  if (!text) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  const records: any[] = [];
  if (parsed) {
    if (Array.isArray(parsed)) {
      records.push(...parsed);
    } else if (parsed && Array.isArray(parsed.results)) {
      records.push(...parsed.results);
    } else if (parsed && typeof parsed === 'object' && parsed.uid) {
      records.push(parsed);
    } else if (parsed && typeof parsed === 'object') {
      // Maybe { "answer_1": {...}, ... } keyed by uid
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v === 'object' && !('uid' in (v as object))) {
          records.push({ ...(v as object), uid: k });
        } else {
          records.push(v);
        }
      }
    }
  } else {
    // Fallback: scan top-level brace blocks inside results array
    const inner = text.includes('"results"')
      ? text.slice(Math.max(0, text.indexOf('[')))
      : text;
    const blocks = braceScanObjects(inner);
    for (const block of blocks) {
      if (/"uid"\s*:/.test(block)) {
        try {
          records.push(JSON.parse(block));
        } catch {
          // skip broken entry
        }
      }
    }
  }

  const out: LlmItemScore[] = [];
  const seen = new Set<string>();
  for (const rec of records) {
    const norm = normalizeScoreRecord(rec);
    if (!norm) continue;
    if (seen.has(norm.uid)) continue;
    seen.add(norm.uid);
    out.push(norm);
  }
  return out;
}

export class LlmClient {
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(options: LlmClientOptions) {
    this.baseUrl = options.baseUrl || '';
    this.apiKey = options.apiKey || '';
    this.model = options.model || '';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl || ((...args: Parameters<typeof fetch>) => fetch(...args));
  }

  private async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const endpoint = resolveChatEndpoint(this.baseUrl);
    if (!endpoint) throw new LlmError('CONFIG', '未配置 LLM Base URL');
    if (!this.model) throw new LlmError('CONFIG', '未配置 LLM Model');

    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: options.temperature ?? 0.1,
      stream: false,
    };
    if (options.maxTokens) body.max_tokens = options.maxTokens;

    try {
      let res: Response;
      try {
        res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (e) {
        if (timedOut || (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError'))) {
          throw new LlmError('TIMEOUT', `LLM 请求超时（${timeoutMs}ms）`);
        }
        throw new LlmError('NETWORK', `LLM 网络请求失败: ${e instanceof Error ? e.message : String(e)}`);
      }

      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.text()).slice(0, 200);
        } catch {
          // ignore
        }
        if (res.status === 401 || res.status === 403) {
          throw new LlmError('HTTP', `LLM 鉴权失败（HTTP ${res.status}），请检查 API Key 或权限`, res.status);
        }
        throw new LlmError('HTTP', `LLM 请求失败（HTTP ${res.status}）${detail ? `: ${detail}` : ''}`, res.status);
      }

      let data: any;
      try {
        data = await res.json();
      } catch (e) {
        throw new LlmError('PARSE', `LLM 响应不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`);
      }

      const content =
        data?.choices?.[0]?.message?.content ??
        data?.choices?.[0]?.text ??
        data?.content ??
        data?.message?.content;
      if (typeof content !== 'string') {
        if (Array.isArray(content)) {
          const joined = content
            .map((part: any) => (typeof part === 'string' ? part : part?.text || ''))
            .join('');
          if (joined) return joined;
        }
        throw new LlmError('PARSE', 'LLM 响应缺少 choices[0].message.content');
      }
      return content;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 批量给候选条目打分；返回解析后的分数列表（可能少于输入条数，由调用方按 uid 对齐降级） */
  async scoreBatch(
    items: FeedItem[],
    profileText: string,
    now: number = Date.now(),
    options: ScoreBatchOptions = {},
  ): Promise<LlmItemScore[]> {
    if (items.length === 0) return [];
    if (options.budgetCheck) {
      const check = await options.budgetCheck();
      if (!check.allowed) {
        throw new LlmError(
          'BUDGET',
          `已达今日 LLM 调用上限（${check.used}/${check.limit}），已降级本地规则`,
        );
      }
    }
    const messages = buildScoringMessages(items, profileText, now, options.compactOutput ?? true);
    const content = await this.chat(messages, { temperature: 0.1 });
    if (options.onUsage) {
      const inputChars = messages.reduce((sum, m) => sum + m.content.length, 0);
      const outputChars = content.length;
      try {
        await options.onUsage({
          estInputTokens: Math.max(1, Math.round(inputChars * 0.8)),
          estOutputTokens: Math.max(1, Math.round(outputChars * 0.8)),
        });
      } catch {
        // budget accounting should never break scoring
      }
    }
    const scores = parseLlmScores(content);
    if (scores.length === 0) {
      throw new LlmError('PARSE', 'LLM 返回内容无法解析为评分 JSON');
    }
    return scores;
  }

  /** 通用文本补全（用于画像总结/增量修订） */
  async complete(systemPrompt: string, userPrompt: string, options: ChatOptions = {}): Promise<string> {
    return this.chat(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      { temperature: options.temperature ?? 0.3, ...options },
    );
  }

  async testConnection(): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
    const start = Date.now();
    try {
      const reply = await this.chat([{ role: 'user', content: '请只回复 OK 两个字母。' }], {
        timeoutMs: Math.min(this.timeoutMs, 10000),
        temperature: 0,
      });
      return {
        ok: true,
        message: `连接成功，模型回复：${reply.trim().slice(0, 40) || 'OK'}`,
        latencyMs: Date.now() - start,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const latencyMs = Date.now() - start;
      if (e instanceof LlmError && e.code === 'TIMEOUT') {
        return { ok: false, message: `连接超时（${latencyMs}ms），请检查 Base URL 或网络`, latencyMs };
      }
      return { ok: false, message: msg, latencyMs };
    }
  }
}
