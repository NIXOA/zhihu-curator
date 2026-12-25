import {
  CS_MSG_SOURCE,
  FEED_INTERCEPT_REQ,
  FEED_INTERCEPT_RES,
  PAGE_MSG_SOURCE,
  type FeedInterceptRequest,
  type ProcessFeedResult,
} from '../types/messages';
import { initAiPageState, initCardEnhancer, setDecisions } from './cardEnhancer';
import { initBehaviorTracker } from './behaviorTracker';
import { runSsrFallback } from './ssrFallback';
import { mountFloatingDrawer } from './ui/FloatingDrawer';
import { notifyStatsChanged } from './ui/events';
import { parseDataZop } from './domUtils';

let initialized = false;

function postReady(): void {
  try {
    window.postMessage({ source: CS_MSG_SOURCE, type: 'ZC_CS_READY' }, '*');
  } catch {
    // ignore
  }
}

async function handleFeedRequest(data: Partial<FeedInterceptRequest>): Promise<void> {
  const requestId = String(data.requestId || '');
  let modifiedResponse: string | null = null;
  try {
    const rawResponse = data.rawResponse;
    if (typeof rawResponse === 'string' && rawResponse.length > 0) {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        const res = (await chrome.runtime.sendMessage({
          type: 'PROCESS_FEED',
          payload: { rawResponse, url: data.url },
        })) as ProcessFeedResult | undefined;
        if (res && res.ok) {
          modifiedResponse =
            typeof res.response === 'string' ? res.response : JSON.stringify(res.response);
          if (res.decisions && Object.keys(res.decisions).length > 0) {
            setDecisions(res.decisions);
          }
          notifyStatsChanged();
        }
      }
    }
  } catch {
    modifiedResponse = null;
  }
  try {
    window.postMessage(
      {
        source: CS_MSG_SOURCE,
        type: FEED_INTERCEPT_RES,
        requestId,
        modifiedResponse,
      },
      '*',
    );
  } catch {
    // ignore
  }
}

function collectPageDom(): { ok: boolean; items: Array<{ title: string; author?: string; url?: string; kind: 'collection' | 'vote' }>; error?: string } {
  const items: Array<{ title: string; author?: string; url?: string; kind: 'collection' | 'vote' }> = [];
  const seen = new Set<string>();
  const kind: 'collection' | 'vote' = /activities|votes|likes/i.test(location.pathname) ? 'vote' : 'collection';

  const push = (title: string, author?: string, url?: string) => {
    const t = title.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t || seen.has(t)) return;
    seen.add(t);
    items.push({ title: t, author: author?.trim() || undefined, url, kind });
  };

  const cards = document.querySelectorAll('.ContentItem, .List-item, .TopstoryItem');
  cards.forEach((card) => {
    const zopEl = card.matches('[data-zop]') ? card : card.querySelector('[data-zop]');
    const zop = zopEl ? parseDataZop(zopEl) : null;
    const titleEl = card.querySelector('.ContentItem-title, h2, h1');
    const title = (zop?.title || titleEl?.textContent || '').trim();
    const author = (card.querySelector('.AuthorInfo-name, .UserLink-link')?.textContent || '').trim();
    const linkEl = card.querySelector('a.ContentItem-title, a[href*="/answer/"], a[href*="zhuanlan.zhihu.com/p/"]') as HTMLAnchorElement | null;
    let url = linkEl?.getAttribute('href') || '';
    if (url.startsWith('/')) url = `https://www.zhihu.com${url}`;
    if (title) push(title, author, url || undefined);
  });

  if (items.length === 0) {
    document.querySelectorAll('h2, .ContentItem-title').forEach((el) => {
      const title = (el.textContent || '').trim();
      if (title && title.length >= 4) push(title);
    });
  }

  if (items.length === 0) {
    return { ok: false, items: [], error: '当前页面未找到可采集的内容标题，请打开收藏夹或赞同动态页' };
  }
  return { ok: true, items };
}

function registerWindowBridge(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    try {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== PAGE_MSG_SOURCE) return;
      if (data.type === FEED_INTERCEPT_REQ) {
        void handleFeedRequest(data as FeedInterceptRequest);
      }
    } catch {
      // ignore
    }
  });
}

function registerRuntimeBridge(): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
  chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ZC_ZHIHU_FETCH') {
      const url = String(msg.payload?.url || '');
      (async () => {
        try {
          const res = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers: { Accept: 'application/json, text/plain, */*' },
          });
          if (!res.ok) {
            sendResponse({
              ok: false,
              status: res.status,
              error: `HTTP ${res.status}`,
              rateLimited: res.status === 403 || res.status === 429,
            });
            return;
          }
          const data = await res.json();
          sendResponse({ ok: true, status: res.status, data });
        } catch (e) {
          sendResponse({ ok: false, status: 0, error: e instanceof Error ? e.message : String(e) });
        }
      })();
      return true;
    }
    if (msg.type === 'ZC_COLLECT_PAGE_DOM') {
      try {
        sendResponse(collectPageDom());
      } catch (e) {
        sendResponse({ ok: false, items: [], error: e instanceof Error ? e.message : String(e) });
      }
      return false;
    }
    return undefined;
  });
}

function init(): void {
  if (initialized) return;
  initialized = true;
  registerWindowBridge();
  registerRuntimeBridge();
  postReady();

  try {
    initCardEnhancer();
  } catch {
    // ignore
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'GET_AI_PAGE_STATE' })
        .then((res: any) => {
          if (res?.ok) {
            initAiPageState({
              markedUids: Array.isArray(res.markedUids) ? res.markedUids : [],
              manualMarkedUids: Array.isArray(res.manualMarkedUids) ? res.manualMarkedUids : [],
              autoBannedAiAuthors: Array.isArray(res.autoBannedAiAuthors) ? res.autoBannedAiAuthors : [],
              oneClickAiAction: res.oneClickAiAction || 'collapse',
              autoCollapseAiOnQuestionPage: res.autoCollapseAiOnQuestionPage !== false,
            });
          }
        })
        .catch(() => {});
    }
  } catch {
    // ignore
  }
  try {
    initBehaviorTracker();
  } catch {
    // ignore
  }
  try {
    mountFloatingDrawer();
  } catch {
    // ignore
  }

  const runSsr = () => {
    runSsrFallback()
      .then((res) => {
        if (!res || Object.keys(res.decisions).length === 0) return;
        if (res.hidden > 0) notifyStatsChanged();
      })
      .catch(() => {});
  };
  setTimeout(runSsr, 120);
  setTimeout(runSsr, 1400);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
