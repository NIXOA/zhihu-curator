import { getCardUid, getDecision } from './cardEnhancer';

interface ExposureRecord {
  uid: string;
  card: Element;
  authorId?: string;
  enterAt: number;
  accumulated: number;
  expanded: boolean;
  reported: boolean;
  visible: boolean;
}

const exposures = new WeakMap<Element, ExposureRecord>();
const reportedUids = new Set<string>();
let observer: IntersectionObserver | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;

function getAuthorIdFromCard(card: Element, uid: string): string | undefined {
  const decision = getDecision(uid);
  if (decision?.authorId) return decision.authorId;
  const link = card.querySelector('a[href*="/people/"]') as HTMLAnchorElement | null;
  const m = (link?.getAttribute('href') || '').match(/\/people\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : undefined;
}

function sendBehavior(payload: Record<string, unknown>): void {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'BEHAVIOR_EVENT', payload })
        .then((res: any) => {
          if (res?.revisionDue) {
            try {
              window.dispatchEvent(new CustomEvent('zc:revision-due'));
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {});
    }
  } catch {
    // ignore
  }
}

function finalizeExposure(rec: ExposureRecord, now: number, reason: 'leave' | 'hide' | 'page' = 'leave'): void {
  if (rec.visible) {
    rec.accumulated += now - rec.enterAt;
    rec.visible = false;
  }
  if (rec.reported) return;
  const dwell = rec.accumulated;
  if (reason === 'page' && dwell <= 0) return;
  if (dwell < 2000 && reason === 'leave' && !rec.expanded) {
    if (!reportedUids.has(`skip:${rec.uid}`)) {
      reportedUids.add(`skip:${rec.uid}`);
      rec.reported = true;
      sendBehavior({
        uid: rec.uid,
        authorId: rec.authorId,
        type: 'quick_skip',
        dwellMs: Math.round(dwell),
      });
    }
  } else if (dwell > 30000 && (rec.expanded || dwell >= 30000)) {
    if (!reportedUids.has(`dwell:${rec.uid}`)) {
      reportedUids.add(`dwell:${rec.uid}`);
      rec.reported = true;
      sendBehavior({
        uid: rec.uid,
        authorId: rec.authorId,
        type: 'long_dwell',
        dwellMs: Math.round(dwell),
        detail: rec.expanded ? 'expanded' : 'visible',
      });
    }
  }
}

function attachObserver(card: Element): ExposureRecord | null {
  if (exposures.has(card)) return exposures.get(card) || null;
  if (card.getAttribute('data-zc-hidden') === '1') return null;
  const uid = getCardUid(card);
  if (!uid) return null;
  const rec: ExposureRecord = {
    uid,
    card,
    authorId: getAuthorIdFromCard(card, uid),
    enterAt: 0,
    accumulated: 0,
    expanded: false,
    reported: false,
    visible: false,
  };
  exposures.set(card, rec);
  observer?.observe(card);
  return rec;
}

function scanCards(): void {
  if (!observer) return;
  const cards = document.querySelectorAll('.TopstoryItem');
  for (const card of Array.from(cards)) {
    attachObserver(card);
  }
}

function scheduleScan(): void {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scanCards();
  }, 200);
}

function handleClick(e: MouseEvent): void {
  const target = e.target as Element | null;
  if (!target || typeof target.closest !== 'function') return;
  const card = target.closest('.TopstoryItem') as Element | null;
  if (!card) return;
  const uid = getCardUid(card);
  if (!uid) return;
  let rec = exposures.get(card);
  if (!rec) rec = attachObserver(card) || undefined;
  const authorId = rec?.authorId || getAuthorIdFromCard(card, uid);

  // 展开全文
  const expandTrigger =
    target.closest('.ContentItem-more') ||
    target.closest('button')?.textContent?.includes('阅读全文') ||
    target.closest('.RichContent-inner--collapsed');
  if (expandTrigger) {
    if (rec) rec.expanded = true;
    sendBehavior({ uid, authorId, type: 'expand_full' });
    return;
  }

  // 赞同 / 收藏
  const voteBtn = target.closest('.VoteButton--up, button[aria-label*="赞同"]');
  if (voteBtn) {
    sendBehavior({ uid, authorId, type: 'vote_up' });
    return;
  }
  const favBtn = target.closest('.FavoriteButton, button[aria-label*="收藏"]');
  if (favBtn) {
    sendBehavior({ uid, authorId, type: 'favorite' });
  }
}

function initObserver(): void {
  if (observer || typeof IntersectionObserver === 'undefined') return;
  observer = new IntersectionObserver(
    (entries) => {
      const now = Date.now();
      for (const entry of entries) {
        const card = entry.target;
        const rec = exposures.get(card);
        if (!rec) continue;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.4) {
          if (!rec.visible) {
            rec.visible = true;
            rec.enterAt = now;
          }
        } else if (rec.visible || rec.enterAt > 0) {
          if (rec.visible) {
            rec.accumulated += now - rec.enterAt;
            rec.visible = false;
          }
          // Only consider a fast skip after the card has actually been viewed a bit
          if (rec.accumulated > 0) {
            finalizeExposure(rec, now, 'leave');
          }
        }
      }
    },
    { threshold: [0, 0.4, 0.75] },
  );
  scanCards();
  const mo = new MutationObserver(() => scheduleScan());
  if (document.documentElement) {
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
  document.addEventListener('click', handleClick, true);
  window.addEventListener('pagehide', () => {
    const now = Date.now();
    for (const card of Array.from(document.querySelectorAll('.TopstoryItem'))) {
      const rec = exposures.get(card);
      if (rec) finalizeExposure(rec, now, 'page');
    }
  });
}

export function initBehaviorTracker(): void {
  if (initialized) return;
  initialized = true;
  initObserver();
}

/** For debugging/tests */
export function _resetBehaviorTracker(): void {
  reportedUids.clear();
}
