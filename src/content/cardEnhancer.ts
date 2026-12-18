import type { DecisionBadge, DecisionMap, FilterDecision } from '../types/feed';
import { buildUidFromZop, getCardUid, parseDataZop } from './domUtils';
import { isZhihuDarkTheme, notifyStatsChanged } from './ui/events';

const STYLE_ID = 'zc-card-style-v1';

const decisions = new Map<string, FilterDecision>();
let observer: MutationObserver | null = null;
let enhanceTimer: ReturnType<typeof setTimeout> | null = null;
let themeObserver: MutationObserver | null = null;

export function setDecisions(map: DecisionMap, opts: { preserveScored?: boolean } = {}): void {
  for (const [uid, decision] of Object.entries(map)) {
    const existing = decisions.get(uid);
    if (opts.preserveScored && existing && existing.finalScore > 0 && decision.finalScore === 0) {
      continue;
    }
    decisions.set(uid, decision);
  }
  scheduleEnhance();
}

export { getCardUid };
export function getDecision(uid: string): FilterDecision | undefined {
  return decisions.get(uid);
}

function getCardAuthor(card: Element, decision?: FilterDecision): {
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

function injectStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.zc-card-root { position: relative; }
.zc-badge-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 8px 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; font-size: 12px; line-height: 1; }
.zc-badge { display: inline-flex; align-items: center; gap: 3px; padding: 4px 8px; border-radius: 999px; border: 1px solid transparent; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }
.zc-badge--score { background: #eef2ff; color: #4338ca; border-color: #c7d2fe; }
.zc-badge--tag { background: #f0f9ff; color: #0369a1; border-color: #bae6fd; font-weight: 500; }
.zc-badge--warn_outdated { background: #fffbeb; color: #b45309; border-color: #fde68a; font-weight: 600; }
.zc-badge--whitelist { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
.zc-card-actions { position: absolute; top: 10px; right: 10px; display: flex; gap: 6px; z-index: 20; opacity: 0; pointer-events: none; transition: opacity 0.16s ease; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.zc-card-root:hover > .zc-card-actions, .zc-card-root:focus-within > .zc-card-actions { opacity: 1; pointer-events: auto; }
.zc-action-btn { appearance: none; border: 1px solid #e2e8f0; background: rgba(255,255,255,0.96); color: #475569; font-size: 12px; line-height: 1; padding: 6px 9px; border-radius: 8px; cursor: pointer; box-shadow: 0 2px 8px rgba(15,23,42,0.08); transition: all 0.14s ease; white-space: nowrap; }
.zc-action-btn:hover { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
.zc-action-btn[data-zc-action="mark"]:hover { color: #b45309; border-color: #fde68a; background: #fffbeb; }
.zc-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483646; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 10px; font-size: 13px; box-shadow: 0 10px 30px rgba(15,23,42,0.28); display: flex; align-items: center; gap: 10px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.zc-toast button { appearance: none; border: none; background: rgba(255,255,255,0.16); color: #fff; padding: 4px 9px; border-radius: 6px; cursor: pointer; font-size: 12px; }
.zc-toast button:hover { background: rgba(255,255,255,0.28); }
html.zc-theme-dark .zc-badge--score { background: rgba(99,102,241,0.18); color: #c7d2fe; border-color: rgba(129,140,248,0.45); }
html.zc-theme-dark .zc-badge--tag { background: rgba(14,165,233,0.16); color: #7dd3fc; border-color: rgba(56,189,248,0.35); }
html.zc-theme-dark .zc-badge--warn_outdated { background: rgba(245,158,11,0.18); color: #fcd34d; border-color: rgba(251,191,36,0.45); }
html.zc-theme-dark .zc-badge--whitelist { background: rgba(16,185,129,0.16); color: #6ee7b7; border-color: rgba(52,211,153,0.4); }
html.zc-theme-dark .zc-action-btn { background: rgba(30,41,59,0.95); border-color: rgba(100,116,139,0.6); color: #cbd5e1; box-shadow: 0 2px 10px rgba(0,0,0,0.35); }
html.zc-theme-dark .zc-action-btn:hover { color: #fca5a5; border-color: rgba(248,113,113,0.6); background: rgba(127,29,29,0.5); }
html.zc-theme-dark .zc-action-btn[data-zc-action="mark"]:hover { color: #fcd34d; border-color: rgba(251,191,36,0.6); background: rgba(120,53,15,0.5); }
`;
  (document.head || document.documentElement).appendChild(style);
}

function showToast(message: string, action?: { label: string; onClick: () => void }): void {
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
  }, 6000);
}

function sendRuntimeMessage(payload: Record<string, unknown>): void {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(payload).catch(() => {});
    }
  } catch {
    // ignore
  }
}

function hideCard(card: Element): void {
  (card as HTMLElement).style.setProperty('display', 'none', 'important');
  card.setAttribute('data-zc-hidden', '1');
}

function unhideCard(card: Element): void {
  (card as HTMLElement).style.removeProperty('display');
  card.removeAttribute('data-zc-hidden');
}

function attachActions(card: Element, author: { authorId: string; authorName: string; authorUrlToken: string }): HTMLElement {
  let actions = card.querySelector(':scope > .zc-card-actions') as HTMLElement | null;
  if (actions) return actions;
  actions = document.createElement('div');
  actions.className = 'zc-card-actions';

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
    sendRuntimeMessage({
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
          sendRuntimeMessage({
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
    const uid = getCardUid(card) || undefined;
    sendRuntimeMessage({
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

  actions.appendChild(blockBtn);
  actions.appendChild(markBtn);
  card.appendChild(actions);
  return actions;
}

function buildBadgeRow(badges: DecisionBadge[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'zc-badge-row';
  for (const b of badges) {
    if (!b || !b.text) continue;
    const span = document.createElement('span');
    span.className = `zc-badge zc-badge--${b.variant || 'tag'}`;
    span.textContent = b.text;
    row.appendChild(span);
  }
  return row;
}

function enhanceCard(card: Element): void {
  const contentEl = card.querySelector('.ContentItem[data-zop]') || card.querySelector('.ContentItem');
  if (!contentEl) return;
  const uid = getCardUid(card);
  if (!uid) return;
  if (card.getAttribute('data-zc-hidden') === '1') return;

  const decision = decisions.get(uid);
  const author = getCardAuthor(card, decision);

  if (decision && !decision.passed) {
    hideCard(card);
    return;
  }

  const badges: DecisionBadge[] = decision?.passed ? [...decision.badges] : [];
  const sig = `${uid}|${badges.map((b) => `${b.variant}:${b.text}`).join(',')}`;

  card.classList.add('zc-card-root');
  // Always ensure quick actions exist (hover)
  attachActions(card, author);

  if (card.getAttribute('data-zc-badge-sig') === sig) return;
  card.setAttribute('data-zc-badge-sig', sig);

  const existingRow = card.querySelector(':scope > .zc-badge-row, .ContentItem > .zc-badge-row');
  if (existingRow) existingRow.remove();

  if (badges.length > 0) {
    const row = buildBadgeRow(badges);
    const titleEl = contentEl.querySelector('.ContentItem-title');
    if (titleEl && titleEl.parentElement) {
      titleEl.parentElement.insertBefore(row, titleEl);
    } else {
      contentEl.insertBefore(row, contentEl.firstChild);
    }
  }
}

function queryTargetCards(): Element[] {
  const topstory = Array.from(document.querySelectorAll('.TopstoryItem'));
  if (topstory.length > 0) return topstory;
  if (typeof location !== 'undefined' && /^\/question\/\d+/.test(location.pathname)) {
    return Array.from(document.querySelectorAll('.List-item, .QuestionAnswer-content')).filter((el) => {
      if (el.matches('.List-item') && el.closest('.QuestionAnswer-content')) return false;
      return Boolean(el.querySelector('.AnswerItem[data-zop], .ContentItem[data-zop]'));
    });
  }
  return [];
}

export function enhanceAllCards(): void {
  const cards = queryTargetCards();
  for (const card of cards) {
    try {
      enhanceCard(card);
    } catch {
      // never break page
    }
  }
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
      // update drawer theme via class change automatically observed by React hook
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
