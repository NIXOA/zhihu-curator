import type { ContentType, FeedItem } from '../../types/feed';
import { detectMarkdownLeak, detectNativeAiLabel } from '../filter/aiDetector';

export const LLM_EXCERPT_HEAD = 250;
export const LLM_EXCERPT_TAIL = 150;
export const LLM_EXCERPT_SHORT_LIMIT = 420;
export const LLM_EXCERPT_MARKER = '\n...\n';

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  copy: '©',
  reg: '®',
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED_ENTITIES[name] ?? m);
}

export function stripHtml(html: string): string {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section|article)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeHtmlEntities(s);
  s = s.replace(/\u00a0/g, ' ');
  s = s.replace(/[ \t\f\v]+/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/** 同时保留完整正文首部与尾部，避免漏掉文末软广/引流 */
export function buildLlmExcerpt(plainText: string): string {
  const text = plainText || '';
  if (text.length <= LLM_EXCERPT_SHORT_LIMIT) return text;
  return `${text.slice(0, LLM_EXCERPT_HEAD)}${LLM_EXCERPT_MARKER}${text.slice(-LLM_EXCERPT_TAIL)}`;
}

/** 解析知乎时间字段为 Unix 秒，兼容秒/毫秒/ISO 字符串，非法值返回 0 */
export function parseZhihuTime(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value > 1e12 ? value / 1000 : value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return Math.round(n > 1e12 ? n / 1000 : n);
    }
    const ms = Date.parse(trimmed);
    if (Number.isNaN(ms) || ms <= 0) return 0;
    return Math.round(ms / 1000);
  }
  return 0;
}

export const MCN_CARD_RE = /data-draft-type=["']?mcn-link-card|mcn-link-card|zhihu\.com\/mcn/i;
export const COMMERCE_LINK_RE =
  /(?:u\.jd\.com|item\.jd\.com|jd\.com|s\.click\.taobao\.com|taobao\.com|tmall\.com|pinduoduo\.com|yangkeduo\.com|suning\.com)/i;
export const ZHIHU_COMMERCE_RE =
  /zhihu\.com\/xen\/|zhihu\.com\/education\/|知学堂|付费咨询/;
export const YANXUAN_TEXT_RE = /盐选专栏|盐选故事|盐选会员|盐选付费|盐选内容|盐选小说|盐选盐/;
export const PAID_WALL_RE = /data-za-detail-view-path-module=["']?paid|付费墙|开通会员|升级盐选/;

export function hasMcnCardHtml(rawHtml: string): boolean {
  return MCN_CARD_RE.test(rawHtml || '');
}

export function hasCommerceSignals(rawHtml: string, plainText: string): boolean {
  const html = rawHtml || '';
  const text = plainText || '';
  if (hasMcnCardHtml(html)) return true;
  if (COMMERCE_LINK_RE.test(html)) return true;
  if (ZHIHU_COMMERCE_RE.test(html)) return true;
  if (COMMERCE_LINK_RE.test(text)) return true;
  if (/知学堂/.test(text)) return true;
  return false;
}

export function isAdEntry(entry: Record<string, any>, target: Record<string, any>): boolean {
  if (entry.type === 'feed_advert' || entry.type === 'ad') return true;
  if (entry.card_type === 'ad') return true;
  if (entry.ad_info != null && entry.ad_info !== false) return true;
  if (entry.promotion_extra != null && entry.promotion_extra !== false) return true;
  if (target.promotion_extra != null && target.promotion_extra !== false) return true;
  if (target.type === 'ad' || target.type === 'feed_advert') return true;
  return false;
}

export function isYanxuanPaid(target: Record<string, any>, rawHtml: string, plainText: string, author: Record<string, any>): boolean {
  if (target.paid_info != null && target.paid_info !== false) return true;
  if (target.is_paid === true || target.paid === true) return true;
  if (target.is_yanxuan === true) return true;
  const authorName = String(author?.name || '');
  const authorToken = String(author?.url_token || '');
  const columnName = String(target.column?.title || target.column_info?.title || '');
  if (/盐选/.test(authorName) || /yanxuan/i.test(authorToken) || /盐选/.test(columnName)) return true;
  if (target.is_labeled === true) {
    const labelText = `${target.label_info?.text || ''}\n${target.label_info?.type || ''}\n${target.label_info?.foreground || ''}`.trim();
    if (labelText && (YANXUAN_TEXT_RE.test(labelText) || /故事|专栏|付费/.test(labelText))) return true;
  }
  if (YANXUAN_TEXT_RE.test(rawHtml || '') || PAID_WALL_RE.test(rawHtml || '')) return true;
  return false;
}

function hashString(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function safeString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function safeNumber(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function normalizeContentType(raw: unknown, isAd: boolean): ContentType {
  if (isAd) return 'ad';
  const t = safeString(raw).toLowerCase();
  if (t === 'answer') return 'answer';
  if (t === 'article' || t === 'post') return 'article';
  if (t === 'zvideo' || t === 'video') return 'zvideo';
  if (t === 'pin' || t === 'pins') return 'pin';
  return 'unknown';
}

interface AdMeta {
  title: string;
  brandName: string;
  landingUrl: string;
}

function parseAdMeta(entry: Record<string, any>): AdMeta {
  const empty: AdMeta = { title: '', brandName: '', landingUrl: '' };
  const raw = entry.ad_json ?? entry.ad_info ?? entry.ad;
  if (!raw) return empty;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return empty;
    }
  }
  if (!obj || typeof obj !== 'object') return empty;
  const ad = obj.ad && typeof obj.ad === 'object' ? obj.ad : obj;
  const creative =
    (Array.isArray(ad.creatives) && ad.creatives[0] && typeof ad.creatives[0] === 'object'
      ? ad.creatives[0]
      : null) ||
    (Array.isArray(obj.creatives) && obj.creatives[0] && typeof obj.creatives[0] === 'object'
      ? obj.creatives[0]
      : null) ||
    {};
  const title =
    safeString(creative.title) ||
    safeString(creative.description) ||
    safeString(ad.title) ||
    safeString(obj.title);
  const brandName =
    safeString(ad.brand?.name) ||
    safeString(creative.brand?.name) ||
    safeString(obj.brand?.name) ||
    safeString(ad.sponsor?.name) ||
    safeString(creative.footer?.name);
  const landingUrl =
    safeString(creative.landing_url) ||
    safeString(creative.target_url) ||
    safeString(ad.landing_url) ||
    safeString(obj.landing_url);
  return {
    title: title.replace(/\s+/g, ' ').trim(),
    brandName: brandName.replace(/\s+/g, ' ').trim(),
    landingUrl: landingUrl.trim(),
  };
}

function extractQuestionId(question: Record<string, any>, target: Record<string, any>): string {
  const direct = safeString(question.id) || safeString(target.question_id);
  if (direct) return direct;
  const qUrl = safeString(question.url);
  const match = qUrl.match(/\/questions?\/(\d+)/i);
  return match ? match[1] : '';
}

function normalizeWebUrl(rawUrl: string, qid: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let full = trimmed;
  if (full.startsWith('//')) full = `https:${full}`;
  else if (full.startsWith('/')) full = `https://www.zhihu.com${full}`;
  else if (!/^https?:\/\//i.test(full)) full = `https://www.zhihu.com/${full}`;

  // 知乎 API 返回的 target.url 常为 https://api.zhihu.com/... 或 https://www.zhihu.com/api/v4/answers|articles|zvideos|pins/{id}
  if (/^https?:\/\/(?:api\.zhihu\.com|www\.zhihu\.com\/api\/v\d+)\//i.test(full)) {
    const ansMatch = full.match(/\/answers\/([^/?#]+)/i);
    if (ansMatch) {
      return qid
        ? `https://www.zhihu.com/question/${qid}/answer/${ansMatch[1]}`
        : `https://www.zhihu.com/answer/${ansMatch[1]}`;
    }
    const artMatch = full.match(/\/articles\/([^/?#]+)/i);
    if (artMatch) return `https://zhuanlan.zhihu.com/p/${artMatch[1]}`;
    const vidMatch = full.match(/\/zvideos?\/([^/?#]+)/i);
    if (vidMatch) return `https://www.zhihu.com/zvideo/${vidMatch[1]}`;
    const pinMatch = full.match(/\/pins\/([^/?#]+)/i);
    if (pinMatch) return `https://www.zhihu.com/pin/${pinMatch[1]}`;
    const qMatch = full.match(/\/questions\/([^/?#]+)/i);
    if (qMatch) return `https://www.zhihu.com/question/${qMatch[1]}`;
    return '';
  }
  return full;
}

function buildUrl(
  type: ContentType,
  id: string,
  target: Record<string, any>,
  question: Record<string, any>,
  adMeta?: AdMeta,
): string {
  const qid = extractQuestionId(question, target);
  const rawUrl = safeString(target.url) || safeString(target.share_url);
  if (rawUrl) {
    const normalized = normalizeWebUrl(rawUrl, qid);
    if (normalized) return normalized;
  }
  const questionUrl = safeString(question.url);
  if (type === 'answer') {
    if (qid) return `https://www.zhihu.com/question/${qid}/answer/${id}`;
    if (questionUrl) {
      const normalizedQ = normalizeWebUrl(questionUrl, qid);
      if (normalizedQ) return `${normalizedQ.replace(/\/+$/, '')}/answer/${id}`;
    }
    return `https://www.zhihu.com/answer/${id}`;
  }
  if (type === 'article') return `https://zhuanlan.zhihu.com/p/${id}`;
  if (type === 'zvideo') return `https://www.zhihu.com/zvideo/${id}`;
  if (type === 'pin') return `https://www.zhihu.com/pin/${id}`;
  if (type === 'ad' && adMeta?.landingUrl && /^https?:\/\//i.test(adMeta.landingUrl)) {
    return adMeta.landingUrl;
  }
  return '';
}

function extractRawContent(target: Record<string, any>, type: ContentType): string {
  if (typeof target.content === 'string' && target.content.trim()) return target.content;
  if (Array.isArray(target.content)) {
    // pin content blocks
    const parts = target.content
      .map((block: any) => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object') {
          if (typeof block.content === 'string') return block.content;
          if (typeof block.text === 'string') return block.text;
          if (typeof block.own_text === 'string') return block.own_text;
        }
        return '';
      })
      .filter(Boolean);
    if (parts.length) return parts.join('\n');
  }
  if (typeof target.content_html === 'string' && target.content_html.trim()) return target.content_html;
  if (typeof target.excerpt === 'string' && target.excerpt.trim()) return target.excerpt;
  if (typeof target.excerpt_new === 'string' && target.excerpt_new.trim()) return target.excerpt_new;
  if (type === 'zvideo') {
    return safeString(target.video?.description) || safeString(target.description) || safeString(target.title);
  }
  return '';
}

/**
 * 将知乎推荐流单个 entry 归一化为 FeedItem。
 * 任何字段缺失/类型异常均提供安全默认值，绝不抛出异常。
 */
export function normalizeFeedEntry(input: unknown): FeedItem {
  const entry: Record<string, any> =
    input && typeof input === 'object' ? (input as Record<string, any>) : {};
  const targetRaw = entry.target;
  const target: Record<string, any> =
    targetRaw && typeof targetRaw === 'object' ? (targetRaw as Record<string, any>) : entry;

  const isAd = isAdEntry(entry, target);
  const rawType = target.type ?? entry.content_type ?? entry.target_type ?? entry.type;
  const type = normalizeContentType(rawType, isAd);

  const rawHtml = extractRawContent(target, type);
  const plainText = stripHtml(rawHtml);

  const question: Record<string, any> =
    target.question && typeof target.question === 'object' ? target.question : {};
  const authorRaw: Record<string, any> = (() => {
    if (target.author && typeof target.author === 'object') return target.author;
    if (entry.author && typeof entry.author === 'object') return entry.author;
    if (Array.isArray(entry.author_list) && entry.author_list[0]) return entry.author_list[0];
    return {};
  })();

  const adMeta = isAd ? parseAdMeta(entry) : undefined;
  const titleCandidate =
    safeString(target.title) ||
    safeString(question.title) ||
    safeString(target.question_title) ||
    safeString(entry.title) ||
    safeString(target.video?.title) ||
    (adMeta?.title || (isAd && adMeta?.brandName ? `${adMeta.brandName} · 商业推广` : '')) ||
    (type === 'pin' || type === 'zvideo' ? plainText.slice(0, 48) : '') ||
    (isAd ? '知乎商业推广' : '无标题');
  const title = titleCandidate.replace(/\s+/g, ' ').trim() || (isAd ? '知乎商业推广' : '无标题');

  const idRaw =
    target.id ??
    target.token ??
    entry.target_id ??
    entry.id ??
    entry.card_id ??
    '';
  let id = safeString(idRaw);
  if (!id) {
    const seed = `${title}|${safeString(authorRaw.name)}|${safeString(target.created_time)}|${rawHtml.slice(0, 120)}`;
    id = `anon_${hashString(seed)}`;
  }

  const uid = `${type}_${id}`;

  const rawAuthorName = safeString(authorRaw.name);
  const authorName = rawAuthorName || (isAd ? adMeta?.brandName || '广告推广' : '匿名用户');
  const author: FeedItem['author'] = {
    id:
      safeString(authorRaw.id) ||
      safeString(authorRaw.url_token) ||
      (isAd ? `ad_brand_${hashString(authorName)}` : `author_${hashString(authorName)}`),
    urlToken: safeString(authorRaw.url_token),
    name: authorName,
    headline: safeString(authorRaw.headline).replace(/\s+/g, ' ').trim(),
    isOrg: Boolean(authorRaw.is_org),
  };

  const createdTime = parseZhihuTime(
    target.created_time ?? target.created ?? target.publish_time ?? entry.created_time ?? target.updated_time ?? target.updated,
  );
  const updatedTime = parseZhihuTime(
    target.updated_time ?? target.updated ?? target.modified_time ?? target.created_time ?? target.created ?? entry.updated_time,
  );

  const voteupCount = safeNumber(
    target.voteup_count ?? target.vote_count ?? target.stats?.voteup_count ?? entry.voteup_count ?? 0,
  );
  const commentCount = safeNumber(
    target.comment_count ?? target.stats?.comment_count ?? entry.comment_count ?? 0,
  );
  const thanksRaw = target.thanks_count ?? target.stats?.thanks_count;
  const stats: FeedItem['stats'] = {
    voteupCount,
    commentCount,
    ...(thanksRaw !== undefined ? { thanksCount: safeNumber(thanksRaw) } : {}),
  };

  const hasNativeAiLabel = detectNativeAiLabel(target, rawHtml, plainText);
  const hasMarkdownLeak = detectMarkdownLeak(plainText);
  const flags: FeedItem['flags'] = {
    isAd,
    isPaidOrYanxuan: isYanxuanPaid(target, rawHtml, plainText, authorRaw),
    hasMcnCard: hasMcnCardHtml(rawHtml),
    hasCommerceLink: hasCommerceSignals(rawHtml, plainText),
    ...(hasNativeAiLabel ? { hasNativeAiLabel: true } : {}),
    ...(hasMarkdownLeak ? { hasMarkdownLeak: true } : {}),
  };

  const url = buildUrl(type, id, target, question, adMeta);

  return {
    uid,
    id,
    type,
    title,
    plainText,
    llmExcerpt: buildLlmExcerpt(plainText),
    rawHtml,
    url,
    author,
    stats,
    timestamps: { createdTime, updatedTime },
    flags,
    rawEntry: entry,
  };
}

/** 从推荐流响应（字符串或对象）中提取 entries 数组 */
export function extractFeedEntries(rawResponse: unknown): Record<string, unknown>[] {
  let data: any = rawResponse;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return [];
    }
  }
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data)) return data.filter((x: unknown) => Boolean(x && typeof x === 'object'));
  if (Array.isArray(data.data)) return data.data.filter((x: unknown) => Boolean(x && typeof x === 'object'));
  if (Array.isArray(data.entries)) return data.entries.filter((x: unknown) => Boolean(x && typeof x === 'object'));
  if (data.data && typeof data.data === 'object' && Array.isArray(data.data.data)) {
    return data.data.data.filter((x: unknown) => Boolean(x && typeof x === 'object'));
  }
  return [];
}

/** 用重排后的 rawEntry 列表回填原始响应结构，保留 paging 等其它字段 */
export function rebuildFeedResponse(rawResponse: unknown, orderedEntries: Record<string, unknown>[]): unknown {
  if (typeof rawResponse === 'string') {
    let parsed: any;
    try {
      parsed = JSON.parse(rawResponse);
    } catch {
      return rawResponse;
    }
    return JSON.stringify(rebuildFeedResponse(parsed, orderedEntries));
  }
  if (!rawResponse || typeof rawResponse !== 'object') return rawResponse;
  const clone: any = { ...(rawResponse as Record<string, unknown>) };
  if (Array.isArray(clone.data)) {
    clone.data = orderedEntries;
    return clone;
  }
  if (Array.isArray(clone.entries)) {
    clone.entries = orderedEntries;
    return clone;
  }
  if (clone.data && typeof clone.data === 'object' && Array.isArray(clone.data.data)) {
    clone.data = { ...clone.data, data: orderedEntries };
    return clone;
  }
  clone.data = orderedEntries;
  return clone;
}
