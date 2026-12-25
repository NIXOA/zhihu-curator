import type { DecisionBadge, DecisionMap, FilterDecision } from '../types/feed';
import type { OneClickAiAction } from '../types/settings';
import { getCardUid, parseDataZop } from './domUtils';
import {
  isZhihuDarkTheme,
  notifyAiFoldStateChanged,
  notifyStatsChanged,
  onAiReleasedFromDrawer,
} from './ui/events';

const STYLE_ID = 'zc-card-style-v3';

export interface AiPageInitState {
  markedUids: string[];
  manualMarkedUids: string[];
  autoBannedAiAuthors: string[];
  oneClickAiAction: OneClickAiAction;
  autoCollapseAiOnQuestionPage: boolean;
}

const decisions = new Map<string, FilterDecision>();
const markedAiUids = new Set<string>();
const manualAiUids = new Set<string>();
const autoBannedAiAuthors = new Set<string>();
const manuallyExpandedUids = new Set<string>();
const userForcedCollapsedUids = new Set<string>();

let oneClickAiAction: OneClickAiAction = 'collapse';
let aiFoldAllEnabled = true;
let aiFoldUserToggled = false;
let observer: MutationObserver | null = null;
let enhanceTimer: ReturnType<typeof setTimeout> | null = null;
let themeObserver: MutationObserver | null = null;

function isQuestionPage(): boolean {
  return typeof location !== 'undefined' && /^\/question\/\d+/.test(location.pathname);
}

export function initAiPageState(state: AiPageInitState): void {
  markedAiUids.clear();
  manualAiUids.clear();
  autoBannedAiAuthors.clear();
  for (const uid of state.markedUids || []) markedAiUids.add(uid);
  for (const uid of state.manualMarkedUids || []) manualAiUids.add(uid);
  for (const id of state.autoBannedAiAuthors || []) autoBannedAiAuthors.add(id);
  oneClickAiAction = state.oneClickAiAction || 'collapse';
  if (!aiFoldUserToggled) {
    aiFoldAllEnabled = state.autoCollapseAiOnQuestionPage !== false;
  }
  scheduleEnhance();
}

export function setDecisions(map: DecisionMap, opts: { preserveScored?: boolean } = {}): void {
  for (const [uid, decision] of Object.entries(map)) {
    const existing = decisions.get(uid);
    if (opts.preserveScored && existing && existing.finalScore > 0 && decision.finalScore === 0) {
      continue;
    }
    decisions.set(uid, decision);
    if (decision.isAiCollapsible) {
      markedAiUids.add(uid);
    }
  }
  scheduleEnhance();
}

export { getCardUid };
export function getDecision(uid: string): FilterDecision | undefined {
  return decisions.get(uid);
}

function getCardAuthor(
  card: Element,
  decision?: FilterDecision,
): {
  authorId: string;
  authorName: string;
  authorUrlToken: string;
} {
  if (decision?.authorId) {
    return {
      authorId: decision.authorId,
      authorName: decision.authorName || '未知作者',
      authorUrlToken: decision.authorUrlToken || '',
    };
  }
  const link = card.querySelector('a[href*="/people/"]') as HTMLAnchorElement | null;
  const href = link?.getAttribute('href') || '';
  const m = href.match(/\/people\/([^/?#]+)/);
  const token = m ? decodeURIComponent(m[1]) : '';
  const name =
    (card.querySelector('.AuthorInfo-name')?.textContent || link?.textContent || '').trim() || '未知作者';
  return {
    authorId: token || `author_${name}`,
    authorName: name,
    authorUrlToken: token,
  };
}

function getCardMeta(card: Element, uid: string, decision?: FilterDecision): { title: string; url: string } {
  const titleFromDecision = decision?.meta?.title;
  const urlFromDecision = decision?.meta?.url;
  const contentEl = card.querySelector('.ContentItem[data-zop]') || card.querySelector('[data-zop]');
  const zop = contentEl ? parseDataZop(contentEl) : null;
  const qTitle = document.querySelector('h1.QuestionHeader-title')?.textContent?.trim();
  const titleEl = card.querySelector('.ContentItem-title, h2');
  const title = (titleFromDecision || zop?.title || titleEl?.textContent || qTitle || '知乎回答').trim();
  const linkEl = card.querySelector(
    'a.ContentItem-title, a[href*="/answer/"], a[href*="zhuanlan.zhihu.com/p/"]',
  ) as HTMLAnchorElement | null;
  let url = urlFromDecision || linkEl?.getAttribute('href') || '';
  if (url.startsWith('/')) url = `https://www.zhihu.com${url}`;
  if (!url && typeof location !== 'undefined') {
    if (uid.startsWith('answer_')) {
      const qMatch = location.pathname.match(/\/question\/(\d+)/);
      if (qMatch) url = `https://www.zhihu.com/question/${qMatch[1]}/answer/${uid.slice(7)}`;
    }
  }
  return { title, url };
}

function injectStyles(): void {
  const legacy = document.getElementById('zc-card-style-v2');
  if (legacy) legacy.remove();
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.zc-card-root { position: relative; }
.zc-card-root[data-zc-ai-badged="true"] .RichContent { opacity: 0.62; }
.zc-card-root[data-zc-collapsed="true"] .zc-card-header,
.zc-card-root[data-zc-collapsed="true"] .RichContent,
.zc-card-root[data-zc-collapsed="true"] .ContentItem-actions,
.zc-card-root[data-zc-collapsed="true"] .ContentItem-time,
.zc-card-root[data-zc-collapsed="true"] .RichContent-inner { display: none !important; }
.zc-collapsed-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; margin: 6px 0; border-radius: 10px; border: 1px dashed #d8b4fe; background: #faf5ff; color: #6b21a8; font-size: 12.5px; line-height: 1.4; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.zc-collapsed-bar-left { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zc-collapsed-bar-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.zc-collapsed-btn { appearance: none; border: 1px solid #d8b4fe; background: #fff; color: #7e22ce; font-size: 11.5px; font-weight: 600; padding: 4px 9px; border-radius: 7px; cursor: pointer; transition: all 0.14s ease; }
.zc-collapsed-btn:hover { background: #f3e8ff; border-color: #c084fc; }
.zc-card-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; margin: 0 0 8px 0; min-height: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
.zc-badge-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; font-size: 12px; line-height: 1; min-width: 0; }
.zc-badge-row:empty { display: none; }
.zc-badge { display: inline-flex; align-items: center; gap: 3px; padding: 4px 8px; border-radius: 999px; border: 1px solid transparent; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }
.zc-badge--score { background: #eef2ff; color: #4338ca; border-color: #c7d2fe; }
.zc-badge--tag { background: #f0f9ff; color: #0369a1; border-color: #bae6fd; font-weight: 500; }
.zc-badge--warn_outdated { background: #fffbeb; color: #b45309; border-color: #fde68a; font-weight: 600; }
.zc-badge--warn_ai { background: #fdf2f8; color: #be185d; border-color: #fbcfe8; font-weight: 600; }
.zc-badge--whitelist { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
.zc-badge-fold-btn { appearance: none; border: 1px solid #f9a8d4; background: #fff; color: #be185d; font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 999px; cursor: pointer; }
.zc-badge-fold-btn:hover { background: #fce7f3; }
.zc-card-actions { margin-left: auto; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; flex-shrink: 0; opacity: 0.62; transition: opacity 0.16s ease; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.zc-card-root:hover .zc-card-actions, .zc-card-root:focus-within .zc-card-actions, .zc-card-root[data-zc-ai-marked="true"] .zc-card-actions { opacity: 1; }
.zc-action-btn { appearance: none; border: 1px solid #e2e8f0; background: #f8fafc; color: #64748b; font-size: 11.5px; line-height: 1; padding: 4px 8px; border-radius: 6px; cursor: pointer; transition: all 0.14s ease; white-space: nowrap; }
.zc-action-btn:hover { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
.zc-action-btn[data-zc-action="mark"]:hover { color: #b45309; border-color: #fde68a; background: #fffbeb; }
.zc-action-btn[data-zc-action="mark-ai"]:hover { color: #9d174d; border-color: #fbcfe8; background: #fdf2f8; }
.zc-action-btn[data-zc-action="mark-ai"][data-zc-active="true"] { color: #9d174d; border-color: #f472b6; background: #fce7f3; font-weight: 600; }
.zc-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483646; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 10px; font-size: 13px; box-shadow: 0 10px 30px rgba(15,23,42,0.28); display: flex; align-items: center; gap: 10px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.zc-toast button { appearance: none; border: none; background: rgba(255,255,255,0.16); color: #fff; padding: 4px 9px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; }
.zc-toast button:hover { background: rgba(255,255,255,0.28); }
html.zc-theme-dark .zc-collapsed-bar { background: rgba(88,28,135,0.26); border-color: rgba(192,132,252,0.45); color: #e9d5ff; }
html.zc-theme-dark .zc-collapsed-btn { background: rgba(30,41,59,0.9); border-color: rgba(192,132,252,0.5); color: #e9d5ff; }
html.zc-theme-dark .zc-collapsed-btn:hover { background: rgba(107,33,168,0.45); }
html.zc-theme-dark .zc-badge--score { background: rgba(99,102,241,0.18); color: #c7d2fe; border-color: rgba(129,140,248,0.45); }
html.zc-theme-dark .zc-badge--tag { background: rgba(14,165,233,0.16); color: #7dd3fc; border-color: rgba(56,189,248,0.35); }
html.zc-theme-dark .zc-badge--warn_outdated { background: rgba(245,158,11,0.18); color: #fcd34d; border-color: rgba(251,191,36,0.45); }
html.zc-theme-dark .zc-badge--warn_ai { background: rgba(236,72,153,0.2); color: #f9a8d4; border-color: rgba(244,114,182,0.45); }
html.zc-theme-dark .zc-badge--whitelist { background: rgba(16,185,129,0.16); color: #6ee7b7; border-color: rgba(52,211,153,0.4); }
html.zc-theme-dark .zc-badge-fold-btn { background: rgba(30,41,59,0.9); border-color: rgba(244,114,182,0.5); color: #f9a8d4; }
html.zc-theme-dark .zc-action-btn { background: rgba(30,41,59,0.85); border-color: rgba(100,116,139,0.45); color: #94a3b8; }
html.zc-theme-dark .zc-action-btn:hover { color: #fca5a5; border-color: rgba(248,113,113,0.6); background: rgba(127,29,29,0.5); }
html.zc-theme-dark .zc-action-btn[data-zc-action="mark"]:hover { color: #fcd34d; border-color: rgba(251,191,36,0.6); background: rgba(120,53,15,0.5); }
html.zc-theme-dark .zc-action-btn[data-zc-action="mark-ai"]:hover,
html.zc-theme-dark .zc-action-btn[data-zc-action="mark-ai"][data-zc-active="true"] { color: #f9a8d4; border-color: rgba(244,114,182,0.65); background: rgba(131,24,67,0.55); }
`;
  (document.head || document.documentElement).appendChild(style);
}

function showToast(message: string, action?: { label: string; onClick: () => void }, durationMs = 5000): void {
  const existing = document.querySelector('.zc-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'zc-toast';
  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      toast.remove();
    });
    toast.appendChild(btn);
  }
  document.documentElement.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, durationMs);
}

async function sendRuntimeMessage<T = any>(payload: Record<string, unknown>): Promise<T | null> {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      return (await chrome.runtime.sendMessage(payload)) as T;
    }
  } catch {
    // ignore
  }
  return null;
}

function hideCard(card: Element): void {
  (card as HTMLElement).style.setProperty('display', 'none', 'important');
  card.setAttribute('data-zc-hidden', '1');
}

function unhideCard(card: Element): void {
  (card as HTMLElement).style.removeProperty('display');
  card.removeAttribute('data-zc-hidden');
}

function isCardBelowViewport(card: Element): boolean {
  try {
    const rect = card.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    return rect.top > vh;
  } catch {
    return false;
  }
}

function removeCollapsedBar(card: Element): void {
  card.removeAttribute('data-zc-collapsed');
  const bar = card.querySelector(':scope > .zc-collapsed-bar');
  if (bar) bar.remove();
}

function applySafeCollapse(
  card: Element,
  uid: string,
  authorName: string,
  reason: string,
  isManualMarked: boolean,
): void {
  card.setAttribute('data-zc-collapsed', 'true');
  let bar = card.querySelector(':scope > .zc-collapsed-bar') as HTMLElement | null;
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'zc-collapsed-bar';
    card.insertBefore(bar, card.firstChild);
  }
  bar.replaceChildren();

  const left = document.createElement('div');
  left.className = 'zc-collapsed-bar-left';
  left.textContent = `🤖 已折叠：${authorName} 的 AI 回答（${reason}）`;

  const actions = document.createElement('div');
  actions.className = 'zc-collapsed-bar-actions';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'zc-collapsed-btn';
  expandBtn.textContent = '临时展开';
  expandBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    manuallyExpandedUids.add(uid);
    userForcedCollapsedUids.delete(uid);
    removeCollapsedBar(card);
    card.setAttribute('data-zc-ai-badged', 'true');
    card.removeAttribute('data-zc-badge-sig');
    enhanceCard(card);
  });
  actions.appendChild(expandBtn);

  if (isManualMarked) {
    const unmarkBtn = document.createElement('button');
    unmarkBtn.type = 'button';
    unmarkBtn.className = 'zc-collapsed-btn';
    unmarkBtn.textContent = '取消AI标记';
    unmarkBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void handleUnmarkAi(card, uid, true);
    });
    actions.appendChild(unmarkBtn);
  }

  bar.appendChild(left);
  bar.appendChild(actions);
}

async function handleUnmarkAi(card: Element, uid: string, rollbackStrike = true): Promise<void> {
  markedAiUids.delete(uid);
  manualAiUids.delete(uid);
  manuallyExpandedUids.delete(uid);
  userForcedCollapsedUids.delete(uid);
  card.removeAttribute('data-zc-ai-marked');
  card.removeAttribute('data-zc-ai-badged');
  removeCollapsedBar(card);
  unhideCard(card);
  card.removeAttribute('data-zc-badge-sig');
  const existing = decisions.get(uid);
  if (existing) {
    decisions.set(uid, {
      ...existing,
      passed: true,
      isAiCollapsible: false,
      badges: existing.badges.filter((b) => b.variant !== 'warn_ai'),
    });
  }
  await sendRuntimeMessage({ type: 'UNMARK_AI_ANSWER', payload: { uid, rollbackStrike } });
  enhanceAllCards();
  notifyStatsChanged();
  showToast('已取消 AI 回答标记');
}

async function handleMarkAi(
  card: Element,
  uid: string,
  author: { authorId: string; authorName: string; authorUrlToken: string },
  decision?: FilterDecision,
): Promise<void> {
  if (manualAiUids.has(uid)) {
    await handleUnmarkAi(card, uid, true);
    return;
  }
  const meta = getCardMeta(card, uid, decision);
  markedAiUids.add(uid);
  manualAiUids.add(uid);
  manuallyExpandedUids.delete(uid);
  card.setAttribute('data-zc-ai-marked', 'true');

  if (oneClickAiAction === 'hide') {
    hideCard(card);
  } else if (oneClickAiAction === 'collapse') {
    userForcedCollapsedUids.add(uid);
    applySafeCollapse(card, uid, author.authorName, '手动标记 AI', true);
  } else {
    card.setAttribute('data-zc-ai-badged', 'true');
  }

  card.removeAttribute('data-zc-badge-sig');
  enhanceCard(card);
  emitAiFoldState();

  const res = await sendRuntimeMessage<{
    ok?: boolean;
    aiStrikeCount?: number;
    autoBannedAi?: boolean;
  }>({
    type: 'MARK_AI_ANSWER',
    payload: {
      uid,
      url: meta.url,
      title: meta.title,
      authorId: author.authorId,
      authorName: author.authorName,
      authorUrlToken: author.authorUrlToken,
      source: 'manual',
    },
  });

  if (res?.autoBannedAi && author.authorId) {
    autoBannedAiAuthors.add(author.authorId);
  }
  notifyStatsChanged();

  const strikeInfo = res?.aiStrikeCount ? `（该作者累计 ${res.aiStrikeCount} 次）` : '';
  const banTip = res?.autoBannedAi ? ' · 已自动加入 AI 屏蔽名单' : '';
  showToast(
    `已标记为 AI 回答${strikeInfo}${banTip}`,
    {
      label: '撤销',
      onClick: () => {
        void handleUnmarkAi(card, uid, true);
      },
    },
    5000,
  );
}

function ensureCardHeader(card: Element, contentEl: Element): HTMLElement {
  let header = card.querySelector('.zc-card-header') as HTMLElement | null;
  if (header) return header;
  header = document.createElement('div');
  header.className = 'zc-card-header';
  const badgeRow = document.createElement('div');
  badgeRow.className = 'zc-badge-row';
  header.appendChild(badgeRow);

  const titleEl = contentEl.querySelector('.ContentItem-title');
  if (titleEl && titleEl.parentElement) {
    titleEl.parentElement.insertBefore(header, titleEl);
  } else {
    contentEl.insertBefore(header, contentEl.firstChild);
  }
  return header;
}

function attachActions(
  card: Element,
  header: HTMLElement,
  uid: string,
  author: { authorId: string; authorName: string; authorUrlToken: string },
  decision?: FilterDecision,
): HTMLElement {
  // 清理旧版本可能残留在卡片直属子节点上的悬浮按钮容器
  const legacyActions = card.querySelector(':scope > .zc-card-actions');
  if (legacyActions && legacyActions.parentElement !== header) {
    legacyActions.remove();
  }
  let actions = header.querySelector(':scope > .zc-card-actions') as HTMLElement | null;
  if (actions) {
    const aiBtn = actions.querySelector('[data-zc-action="mark-ai"]') as HTMLButtonElement | null;
    if (aiBtn) {
      const isMarked = manualAiUids.has(uid);
      aiBtn.setAttribute('data-zc-active', isMarked ? 'true' : 'false');
      aiBtn.textContent = isMarked ? '🤖 已标AI' : '🤖 标记AI';
      aiBtn.title = isMarked ? '点击取消 AI 回答标记' : '一键标记为 AI 回答（支持撤销）';
    }
    return actions;
  }

  actions = document.createElement('div');
  actions.className = 'zc-card-actions';

  const aiBtn = document.createElement('button');
  aiBtn.type = 'button';
  aiBtn.className = 'zc-action-btn';
  aiBtn.setAttribute('data-zc-action', 'mark-ai');
  const isMarked = manualAiUids.has(uid);
  aiBtn.setAttribute('data-zc-active', isMarked ? 'true' : 'false');
  aiBtn.textContent = isMarked ? '🤖 已标AI' : '🤖 标记AI';
  aiBtn.title = isMarked ? '点击取消 AI 回答标记' : '一键标记为 AI 回答（支持撤销）';
  aiBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void handleMarkAi(card, uid, author, decision);
  });

  const blockBtn = document.createElement('button');
  blockBtn.type = 'button';
  blockBtn.className = 'zc-action-btn';
  blockBtn.setAttribute('data-zc-action', 'block');
  blockBtn.title = `拉黑作者：${author.authorName}`;
  blockBtn.textContent = '🚫 拉黑作者';
  let lastBlocked: typeof author | null = null;
  blockBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    lastBlocked = author;
    hideCard(card);
    void sendRuntimeMessage({
      type: 'BLACKLIST_AUTHOR',
      payload: {
        authorId: author.authorId,
        urlToken: author.authorUrlToken,
        name: author.authorName,
        reason: '卡片快捷拉黑',
      },
    });
    showToast(`已拉黑作者「${author.authorName}」`, {
      label: '撤销',
      onClick: () => {
        unhideCard(card);
        if (lastBlocked) {
          void sendRuntimeMessage({
            type: 'UNBLACKLIST_AUTHOR',
            payload: {
              authorId: lastBlocked.authorId,
              urlToken: lastBlocked.authorUrlToken,
              name: lastBlocked.authorName,
            },
          });
        }
      },
    });
  });

  const markBtn = document.createElement('button');
  markBtn.type = 'button';
  markBtn.className = 'zc-action-btn';
  markBtn.setAttribute('data-zc-action', 'mark');
  markBtn.title = '标记广告/过时';
  markBtn.textContent = '📢 标记广告/过时';
  markBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hideCard(card);
    void sendRuntimeMessage({
      type: 'REPORT_FEEDBACK',
      payload: {
        uid: uid || `card_${Date.now()}`,
        authorId: author.authorId,
        authorName: author.authorName,
        authorUrlToken: author.authorUrlToken,
        type: 'mark_ad_outdated',
        category: 'AD_STEALTH',
        reason: '用户标记广告/过时',
      },
    });
    showToast('已标记并隐藏该内容，将增加作者带货计数');
    notifyStatsChanged();
  });

  actions.appendChild(aiBtn);
  actions.appendChild(blockBtn);
  actions.appendChild(markBtn);
  header.appendChild(actions);
  return actions;
}

function buildBadgeRow(
  badges: DecisionBadge[],
  foldAction?: () => void,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'zc-badge-row';
  for (const b of badges) {
    if (!b || !b.text) continue;
    const span = document.createElement('span');
    span.className = `zc-badge zc-badge--${b.variant || 'tag'}`;
    span.textContent = b.text;
    row.appendChild(span);
  }
  if (foldAction) {
    const foldBtn = document.createElement('button');
    foldBtn.type = 'button';
    foldBtn.className = 'zc-badge-fold-btn';
    foldBtn.textContent = '折叠此AI回答';
    foldBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      foldAction();
    });
    row.appendChild(foldBtn);
  }
  return row;
}

function isCardAiCollapsible(card: Element, uid: string, decision?: FilterDecision): {
  collapsible: boolean;
  reason: string;
  isManual: boolean;
} {
  const author = getCardAuthor(card, decision);
  if (manualAiUids.has(uid)) {
    return { collapsible: true, reason: '手动标记 AI', isManual: true };
  }
  if (autoBannedAiAuthors.has(author.authorId)) {
    return { collapsible: true, reason: '高频 AI 作者', isManual: false };
  }
  if (decision?.isAiCollapsible || markedAiUids.has(uid)) {
    const reason =
      decision?.reason ||
      (decision?.llmScore?.isAiGeneratedSlop ? 'LLM 判定疑似 AI' : '检测到 AI 特征');
    return { collapsible: true, reason, isManual: false };
  }
  return { collapsible: false, reason: '', isManual: false };
}

function enhanceCard(card: Element, opts: { forceApplyFold?: boolean } = {}): boolean {
  const contentEl = card.querySelector('.ContentItem[data-zop]') || card.querySelector('.ContentItem');
  if (!contentEl) return false;
  const uid = getCardUid(card);
  if (!uid) return false;
  if (card.getAttribute('data-zc-hidden') === '1') return false;

  const decision = decisions.get(uid);
  const author = getCardAuthor(card, decision);

  if (decision && !decision.passed) {
    hideCard(card);
    return false;
  }

  const aiInfo = isCardAiCollapsible(card, uid, decision);
  card.classList.add('zc-card-root');
  if (aiInfo.isManual) card.setAttribute('data-zc-ai-marked', 'true');
  else card.removeAttribute('data-zc-ai-marked');

  const header = ensureCardHeader(card, contentEl);
  attachActions(card, header, uid, author, decision);

  const shouldCollapseNow = (() => {
    if (!aiInfo.collapsible) return false;
    if (manuallyExpandedUids.has(uid)) return false;
    if (userForcedCollapsedUids.has(uid)) return true;
    if (aiInfo.isManual && oneClickAiAction === 'collapse') return true;
    if (!aiFoldAllEnabled) return false;
    // 用户点击全局“一键折叠 AI”按钮时直接折叠全部；
    // 异步自动扫描时严格执行防跳屏：仅静默折叠视口下方的回答
    if (opts.forceApplyFold) return true;
    return isCardBelowViewport(card);
  })();

  if (shouldCollapseNow) {
    applySafeCollapse(card, uid, author.authorName, aiInfo.reason, aiInfo.isManual);
  } else if (!aiInfo.collapsible || !aiFoldAllEnabled || manuallyExpandedUids.has(uid)) {
    if (!userForcedCollapsedUids.has(uid)) {
      removeCollapsedBar(card);
    }
  }

  const badges: DecisionBadge[] = decision?.passed ? [...decision.badges] : [];
  if (aiInfo.collapsible && !badges.some((b) => b.variant === 'warn_ai')) {
    badges.push({
      text: aiInfo.isManual ? '🤖 已标AI' : `🤖 ${aiInfo.reason}`,
      variant: 'warn_ai',
    });
  }

  const isCollapsed = card.getAttribute('data-zc-collapsed') === 'true';
  const showFoldBtn = aiInfo.collapsible && !isCollapsed;
  const sig = `${uid}|${isCollapsed ? 'C' : 'O'}|${showFoldBtn ? 'F' : ''}|${badges
    .map((b) => `${b.variant}:${b.text}`)
    .join(',')}`;

  if (card.getAttribute('data-zc-badge-sig') === sig) return aiInfo.collapsible;
  card.setAttribute('data-zc-badge-sig', sig);

  const legacyRow = card.querySelector(':scope > .zc-badge-row, .ContentItem > .zc-badge-row');
  if (legacyRow && legacyRow.parentElement !== header) legacyRow.remove();

  let badgeRow = header.querySelector(':scope > .zc-badge-row') as HTMLElement | null;
  if (!badgeRow) {
    badgeRow = document.createElement('div');
    badgeRow.className = 'zc-badge-row';
    header.insertBefore(badgeRow, header.firstChild);
  }
  badgeRow.replaceChildren();

  if (badges.length > 0 && !isCollapsed) {
    const built = buildBadgeRow(
      badges,
      showFoldBtn
        ? () => {
            manuallyExpandedUids.delete(uid);
            userForcedCollapsedUids.add(uid);
            applySafeCollapse(card, uid, author.authorName, aiInfo.reason, aiInfo.isManual);
            card.removeAttribute('data-zc-badge-sig');
            enhanceCard(card);
          }
        : undefined,
    );
    while (built.firstChild) {
      badgeRow.appendChild(built.firstChild);
    }
  }
  return aiInfo.collapsible;
}

function queryTargetCards(): Element[] {
  const topstory = Array.from(document.querySelectorAll('.TopstoryItem'));
  if (topstory.length > 0) return topstory;
  if (isQuestionPage()) {
    return Array.from(document.querySelectorAll('.List-item, .QuestionAnswer-content')).filter((el) => {
      if (el.matches('.List-item') && el.closest('.QuestionAnswer-content')) return false;
      return Boolean(el.querySelector('.AnswerItem[data-zop], .ContentItem[data-zop]'));
    });
  }
  const searchCards = Array.from(document.querySelectorAll('.SearchResult-Card')).filter((el) =>
    Boolean(el.querySelector('.ContentItem[data-zop], [data-zop]')),
  );
  if (searchCards.length > 0) return searchCards;
  return [];
}

function emitAiFoldState(): void {
  const cards = queryTargetCards();
  let count = 0;
  for (const card of cards) {
    const uid = getCardUid(card);
    if (!uid) continue;
    if (isCardAiCollapsible(card, uid, decisions.get(uid)).collapsible) count += 1;
  }
  notifyAiFoldStateChanged({
    folded: aiFoldAllEnabled,
    count,
    isQuestionPage: isQuestionPage(),
  });
}

export function enhanceAllCards(opts: { forceApplyFold?: boolean } = {}): void {
  const cards = queryTargetCards();
  let collapsibleCount = 0;
  for (const card of cards) {
    try {
      if (enhanceCard(card, opts)) collapsibleCount += 1;
    } catch {
      // never break page
    }
  }
  notifyAiFoldStateChanged({
    folded: aiFoldAllEnabled,
    count: collapsibleCount,
    isQuestionPage: isQuestionPage(),
  });
}

/** 供悬浮胶囊一键切换本页 AI 回答折叠 / 展开 */
export function setAiFoldAll(enabled: boolean): void {
  aiFoldUserToggled = true;
  aiFoldAllEnabled = enabled;
  if (enabled) {
    manuallyExpandedUids.clear();
  } else {
    userForcedCollapsedUids.clear();
  }
  enhanceAllCards({ forceApplyFold: enabled });
}

export function getAiFoldState(): { folded: boolean; isQuestionPage: boolean } {
  return { folded: aiFoldAllEnabled, isQuestionPage: isQuestionPage() };
}

function scheduleEnhance(): void {
  if (enhanceTimer) return;
  enhanceTimer = setTimeout(() => {
    enhanceTimer = null;
    enhanceAllCards();
  }, 60);
}

function applyThemeClass(): void {
  try {
    document.documentElement.classList.toggle('zc-theme-dark', isZhihuDarkTheme());
  } catch {
    // ignore
  }
}

export function initCardEnhancer(): void {
  injectStyles();
  applyThemeClass();
  enhanceAllCards();

  onAiReleasedFromDrawer((uid) => {
    markedAiUids.delete(uid);
    manualAiUids.delete(uid);
    manuallyExpandedUids.delete(uid);
    userForcedCollapsedUids.delete(uid);
    const existing = decisions.get(uid);
    if (existing) {
      decisions.set(uid, {
        ...existing,
        passed: true,
        isAiCollapsible: false,
        badges: existing.badges.filter((b) => b.variant !== 'warn_ai'),
      });
    }
    for (const card of queryTargetCards()) {
      if (getCardUid(card) === uid) {
        card.removeAttribute('data-zc-ai-marked');
        card.removeAttribute('data-zc-ai-badged');
        removeCollapsedBar(card);
        unhideCard(card);
        card.removeAttribute('data-zc-badge-sig');
      }
    }
    enhanceAllCards();
  });

  if (!observer && document.documentElement) {
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
          scheduleEnhance();
          break;
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (!themeObserver && document.documentElement) {
    const onThemeAttr = () => {
      applyThemeClass();
    };
    themeObserver = new MutationObserver(onThemeAttr);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-zc-theme'],
    });
    if (document.body) {
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onThemeAttr);
    } catch {
      // ignore
    }
  }
}

/** 暴露给测试/调试：手动触发一次增强 */
export function _enhanceNow(): void {
  enhanceAllCards();
}
