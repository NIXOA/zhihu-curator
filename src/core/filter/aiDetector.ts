import type { AiMarkedRecord } from '../../types/feed';

/** 知乎原生 AI 创作声明文本模式 */
export const NATIVE_AI_LABEL_RE =
  /包含\s*AI\s*辅助创作|内容由\s*AI\s*生成|由\s*AI\s*生成|AI\s*辅助创作|疑似使用\s*AI\s*生成/i;

/**
 * 检测知乎原生 AI 创作声明（结构字段 + HTML 文本）
 */
export function detectNativeAiLabel(
  target: Record<string, any> | undefined,
  rawHtml: string = '',
  plainText: string = '',
): boolean {
  const t = target || {};
  if (t.is_ai_generated === true || t.ai_generated === true || t.has_ai_label === true) {
    return true;
  }
  const sign = t.content_sign || t.creative_declaration || t.copyright_info || t.label_info;
  if (sign && typeof sign === 'object') {
    const joined = JSON.stringify(sign);
    if (NATIVE_AI_LABEL_RE.test(joined) || /"ai_generated"\s*:\s*true/i.test(joined)) {
      return true;
    }
  } else if (typeof sign === 'string' && NATIVE_AI_LABEL_RE.test(sign)) {
    return true;
  }
  // 检查头部/尾部声明区域
  if (rawHtml && /content-sign|ContentItem-ai|ai-declaration/i.test(rawHtml) && NATIVE_AI_LABEL_RE.test(rawHtml)) {
    return true;
  }
  const headAndTail = `${(plainText || '').slice(0, 120)}\n${(plainText || '').slice(-120)}`;
  if (NATIVE_AI_LABEL_RE.test(headAndTail)) {
    return true;
  }
  return false;
}

/**
 * 检测直接从 ChatGPT/DeepSeek 等复制粘贴到知乎富文本后未渲染的 Markdown 源码残留：
 * - 成对的 **强调文本**（排除数学公式/代码中的单星号或乘法）
 * - 行首的 ### / #### 标题标记
 * 要求命中次数 >= 2（或行首 ### 标题 + 成对 ** 同时命中）以避免单次偶发误杀。
 */
export function detectMarkdownLeak(plainText: string): boolean {
  if (!plainText || plainText.length < 30) return false;
  // 去掉三反引号代码块，避免误伤程序员贴的 Markdown/代码教程
  const cleaned = plainText.replace(/```[\s\S]*?```/g, ' ');
  const boldMatches = cleaned.match(/\*\*[^*\n]{2,40}\*\*/g) || [];
  const headingMatches = cleaned.match(/(?:^|\n)\s*#{3,4}\s+[^\n]{2,50}/g) || [];
  if (boldMatches.length >= 2) return true;
  if (headingMatches.length >= 2) return true;
  if (boldMatches.length >= 1 && headingMatches.length >= 1) return true;
  return false;
}

export function isAiMarkedActive(record: AiMarkedRecord | undefined | null): boolean {
  if (!record || !record.uid) return false;
  return !(typeof record.deletedAt === 'number' && record.deletedAt > 0);
}

export function createAiMarkRecord(params: {
  uid: string;
  url?: string;
  title?: string;
  authorId: string;
  authorName?: string;
  authorUrlToken?: string;
  source?: AiMarkedRecord['source'];
  now?: number;
}): AiMarkedRecord {
  const now = params.now ?? Date.now();
  return {
    uid: params.uid,
    url: params.url || '',
    title: params.title || '',
    authorId: params.authorId || '',
    authorName: params.authorName || '',
    authorUrlToken: params.authorUrlToken || '',
    source: params.source || 'manual',
    markedAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/** 取消 AI 标记：写入软删除墓碑，防止旧设备同步复活 */
export function createAiUnmarkTombstone(
  existing: AiMarkedRecord | undefined,
  uid: string,
  now: number = Date.now(),
): AiMarkedRecord {
  return {
    uid,
    url: existing?.url || '',
    title: existing?.title || '',
    authorId: existing?.authorId || '',
    authorName: existing?.authorName || '',
    authorUrlToken: existing?.authorUrlToken || '',
    source: existing?.source || 'manual',
    markedAt: existing?.markedAt || now,
    updatedAt: now,
    deletedAt: now,
  };
}
