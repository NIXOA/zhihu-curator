import type { DecisionMap } from '../types/feed';
import { setDecisions } from './cardEnhancer';
import { notifyStatsChanged } from './ui/events';
import { buildUidFromZop, parseDataZop, type DataZop } from './domUtils';

export type { DataZop };
export { buildUidFromZop, parseDataZop };

function parseCountText(text: string): number {
  const t = (text || '').trim();
  if (!t) return 0;
  const wan = t.match(/([\d.]+)\s*万/);
  if (wan) return Math.round(parseFloat(wan[1]) * 10000);
  const k = t.match(/([\d.]+)\s*[kK]/);
  if (k) return Math.round(parseFloat(k[1]) * 1000);
  const n = t.replace(/[^\d]/g, '');
  return n ? parseInt(n, 10) : 0;
}

function parseDateText(text: string): string {
  const m = (text || '').match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})/);
  if (!m) return '';
  const y = m[1];
  const mo = m[2].padStart(2, '0');
  const d = m[3].padStart(2, '0');
  return `${y}-${mo}-${d}T00:00:00`;
}

function firstNonEmpty(...vals: Array<string | null | undefined>): string {
  for (const v of vals) {
    if (v && v.trim()) return v.trim();
  }
  return '';
}

export function extractDomCard(cardEl: Element): Record<string, unknown> | null {
  const contentEl = cardEl.querySelector('.ContentItem[data-zop]') || cardEl.querySelector('[data-zop]');
  if (!contentEl) return null;
  const zop = parseDataZop(contentEl);
  if (!zop || zop.itemId === undefined) return null;
  const type = (zop.type || 'answer').toLowerCase();

  const questionHeaderTitle =
    typeof document !== 'undefined'
      ? document.querySelector('h1.QuestionHeader-title')?.textContent
      : '';
  const titleEl =
    contentEl.querySelector('.ContentItem-title') ||
    cardEl.querySelector('.ContentItem-title') ||
    cardEl.querySelector('h2');
  const title = firstNonEmpty(titleEl?.textContent, zop.title, questionHeaderTitle, '无标题');

  const richEl =
    contentEl.querySelector('.RichContent-inner') ||
    contentEl.querySelector('.RichText') ||
    contentEl.querySelector('.RichContent') ||
    contentEl.querySelector('.RichContent-inner--collapsed');
  const html = richEl?.innerHTML || '';
  const text = richEl?.textContent || '';

  const authorLink = cardEl.querySelector('a[href*="/people/"]') as HTMLAnchorElement | null;
  const authorHref = authorLink?.getAttribute('href') || '';
  const tokenMatch = authorHref.match(/\/people\/([^/?#]+)/);
  const authorToken = tokenMatch ? decodeURIComponent(tokenMatch[1]) : '';
  const authorName = firstNonEmpty(
    cardEl.querySelector('.AuthorInfo-name')?.textContent,
    authorLink?.textContent,
    '匿名用户',
  );
  const headline = firstNonEmpty(cardEl.querySelector('.AuthorInfo-badgeText')?.textContent, '');

  const voteEl = cardEl.querySelector('.VoteButton--up, button.VoteButton');
  const votes = parseCountText(voteEl?.textContent || '');
  const commentEl = cardEl.querySelector('.CommentButton, button[aria-label*="评论"]');
  const comments = parseCountText(commentEl?.textContent || '');

  let published = '';
  let modified = '';
  const metaPub = cardEl.querySelector('meta[itemprop="datePublished"]');
  const metaMod = cardEl.querySelector('meta[itemprop="dateModified"]');
  if (metaPub) published = metaPub.getAttribute('content') || '';
  if (metaMod) modified = metaMod.getAttribute('content') || '';
  const timeEl = cardEl.querySelector('.ContentItem-time');
  if (timeEl) {
    const timeText = timeEl.textContent || '';
    const parsed = parseDateText(timeText);
    if (parsed) {
      if (/编辑于|更新于/.test(timeText)) modified = modified || parsed;
      else published = published || parsed;
    }
  }
  if (!published && !modified) {
    const timeTag = cardEl.querySelector('time[datetime]');
    const dt = timeTag?.getAttribute('datetime') || '';
    if (dt) published = dt;
  }

  const directMetaUrl =
    (contentEl.querySelector(':scope > meta[itemprop="url"]') as HTMLMetaElement | null)?.content || '';
  const fallbackMetaUrl =
    (cardEl.querySelector('meta[itemprop="url"]') as HTMLMetaElement | null)?.content || '';
  const safeMetaUrl =
    directMetaUrl && !/\/people\//.test(directMetaUrl)
      ? directMetaUrl
      : fallbackMetaUrl && !/\/people\//.test(fallbackMetaUrl)
        ? fallbackMetaUrl
        : '';
  const linkEl = contentEl.querySelector('a.ContentItem-title, a[href*="/answer/"], a[href*="zhuanlan.zhihu.com/p/"]') as HTMLAnchorElement | null;
  const linkUrl = linkEl?.getAttribute('href') || '';
  let url = safeMetaUrl || linkUrl;
  if (!url && type === 'answer' && typeof location !== 'undefined') {
    const qMatch = location.pathname.match(/\/question\/(\d+)/);
    if (qMatch) url = `https://www.zhihu.com/question/${qMatch[1]}/answer/${zop.itemId}`;
  }
  if (url && url.startsWith('/')) url = `https://www.zhihu.com${url}`;

  const rawEntry: Record<string, unknown> = {
    type: 'feed',
    target: {
      type,
      id: zop.itemId,
      title,
      content: html || text,
      excerpt: text,
      url,
      author: {
        id: authorToken || `author_${authorName}`,
        url_token: authorToken,
        name: authorName,
        headline,
        is_org: false,
      },
      voteup_count: votes,
      comment_count: comments,
      created_time: published || undefined,
      updated_time: modified || published || undefined,
      question: { title },
    },
  };
  return rawEntry;
}

const processedUids = new Set<string>();

function hideCardElement(cardEl: Element): void {
  const container =
    cardEl.closest('.TopstoryItem') ||
    cardEl.closest('.List-item') ||
    cardEl.closest('.QuestionAnswer-content') ||
    cardEl;
  (container as HTMLElement).style.setProperty('display', 'none', 'important');
  container.setAttribute('data-zc-hidden', '1');
}

function querySsrCards(): Element[] {
  const topstory = Array.from(document.querySelectorAll('.TopstoryItem'));
  if (topstory.length > 0) return topstory;
  if (typeof location !== 'undefined' && /^\/question\/\d+/.test(location.pathname)) {
    const candidates = Array.from(
      document.querySelectorAll('.List-item, .QuestionAnswer-content'),
    );
    return candidates.filter((el) => {
      // 仅扫描包含回答实体 data-zop 的容器，排除评论项与嵌套重复
      if (el.matches('.List-item') && el.closest('.QuestionAnswer-content')) return false;
      const contentEl = el.querySelector('.AnswerItem[data-zop], .ContentItem[data-zop]');
      if (!contentEl) return false;
      const zop = parseDataZop(contentEl);
      return Boolean(zop && zop.itemId !== undefined);
    });
  }
  return [];
}

/** 首屏 SSR DOM 兜底扫描：提取 data-zop，交由后台执行 L1 过滤并隐藏被拦卡片（支持首页与问题详情页） */
export async function runSsrFallback(): Promise<{ decisions: DecisionMap; hidden: number }> {
  const cards = querySsrCards();
  const entries: Array<Record<string, unknown>> = [];
  const cardByUid = new Map<string, Element>();

  for (const card of cards) {
    if (card.getAttribute('data-zc-ssr-sent') === '1') continue;
    const contentEl = card.querySelector('.ContentItem[data-zop]') || card.querySelector('[data-zop]');
    if (!contentEl) continue;
    const zop = parseDataZop(contentEl);
    const uid = zop ? buildUidFromZop(zop) : null;
    if (!uid || processedUids.has(uid)) continue;
    const entry = extractDomCard(card);
    if (!entry) continue;
    processedUids.add(uid);
    card.setAttribute('data-zc-ssr-sent', '1');
    entries.push(entry);
    cardByUid.set(uid, card);
  }

  if (entries.length === 0) return { decisions: {}, hidden: 0 };
  let decisions: DecisionMap = {};
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const isQuestionPage =
        typeof location !== 'undefined' && /^\/question\/\d+/.test(location.pathname);
      const resp = await chrome.runtime.sendMessage({
        type: 'PROCESS_SSR_ITEMS',
        payload: { entries, isQuestionPage },
      });
      if (resp?.ok && resp.decisions) decisions = resp.decisions as DecisionMap;
    }
  } catch {
    return { decisions: {}, hidden: 0 };
  }

  setDecisions(decisions, { preserveScored: true });

  let hidden = 0;
  for (const [uid, decision] of Object.entries(decisions)) {
    if (!decision.passed) {
      const card = cardByUid.get(uid);
      if (card) {
        hideCardElement(card);
        hidden += 1;
      }
    }
  }
  if (hidden > 0 || Object.keys(decisions).length > 0) notifyStatsChanged();
  return { decisions, hidden };
}
