/**
 * MAIN world hook (injected at document_start, built as a standalone IIFE).
 * Intercepts fetch & XMLHttpRequest responses for Zhihu's recommendation feed
 * and asks the isolated-world Content Script to rewrite the response.
 * Never throws / never blocks native loading: falls back to original response.
 */
(() => {
  const FLAG = '__zhihuCuratorPageHookInstalled_v1';
  const w = window as any;
  if (w[FLAG]) return;
  w[FLAG] = true;

  const PAGE_SOURCE = 'zhihu-curator-page';
  const CS_SOURCE = 'zhihu-curator-cs';
  const REQ_TYPE = 'ZC_FEED_INTERCEPT_REQ';
  const RES_TYPE = 'ZC_FEED_INTERCEPT_RES';
  const CS_READY_TYPE = 'ZC_CS_READY';

  // Longer than backend LLM timeout (8s) + DB overhead, so L3 ranking can complete.
  const REWRITE_TIMEOUT_MS = 10000;
  const CS_READY_WAIT_MS = 800;

  let seq = 0;
  let csReady = false;
  const readyWaiters: Array<() => void> = [];
  const pending = new Map<string, (modified: string | null) => void>();

  window.addEventListener('message', (event: MessageEvent) => {
    try {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== CS_SOURCE) return;
      if (data.type === CS_READY_TYPE) {
        csReady = true;
        while (readyWaiters.length) {
          const fn = readyWaiters.shift();
          try {
            fn?.();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (data.type === RES_TYPE && typeof data.requestId === 'string') {
        const cb = pending.get(data.requestId);
        if (cb) {
          pending.delete(data.requestId);
          cb(typeof data.modifiedResponse === 'string' ? data.modifiedResponse : null);
        }
      }
    } catch {
      // ignore
    }
  });

  function isRecommendUrl(url: string): boolean {
    if (typeof url !== 'string') return false;
    return (
      /\/api\/v3\/feed\/topstory\/recommend(?:[?#/]|$)/.test(url) ||
      /\/api\/v4\/questions\/\d+\/(?:feeds|answers)(?:[?#/]|$)/.test(url)
    );
  }

  function waitForCsReady(maxWaitMs: number): Promise<boolean> {
    if (csReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      readyWaiters.push(() => done(true));
      setTimeout(() => done(csReady), maxWaitMs);
    });
  }

  async function requestRewrite(rawText: string, url: string): Promise<string | null> {
    try {
      const ready = await waitForCsReady(CS_READY_WAIT_MS);
      if (!ready || !rawText) return null;
      const requestId = `zc_${Date.now()}_${++seq}_${Math.random().toString(36).slice(2, 8)}`;
      return await new Promise<string | null>((resolve) => {
        let finished = false;
        const finish = (value: string | null) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          pending.delete(requestId);
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), REWRITE_TIMEOUT_MS);
        pending.set(requestId, finish);
        window.postMessage(
          {
            source: PAGE_SOURCE,
            type: REQ_TYPE,
            requestId,
            url,
            rawResponse: rawText,
          },
          '*',
        );
      });
    } catch {
      return null;
    }
  }

  // ---------------- fetch hook ----------------
  try {
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        let url = '';
        try {
          if (typeof input === 'string') url = input;
          else if (typeof URL !== 'undefined' && input instanceof URL) url = input.href;
          else if (input && typeof (input as Request).url === 'string') url = (input as Request).url;
        } catch {
          url = '';
        }
        const args = arguments;
        const nativePromise = originalFetch.apply(this, args as any);
        if (!isRecommendUrl(url)) return nativePromise;

        return nativePromise.then(async (res) => {
          try {
            if (!res || !res.ok) return res;
            const clone = res.clone();
            const text = await clone.text();
            const modified = await requestRewrite(text, url);
            if (modified === null) return res;
            const headers = new Headers(res.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            headers.set('content-type', 'application/json; charset=utf-8');
            return new Response(modified, {
              status: res.status,
              statusText: res.statusText,
              headers,
            });
          } catch {
            return res;
          }
        });
      };
    }
  } catch {
    // ignore
  }

  // ---------------- XMLHttpRequest hook ----------------
  try {
    const XHRProto = XMLHttpRequest.prototype;
    const origOpen = XHRProto.open;
    const origAdd = XHRProto.addEventListener;
    const origRemove = XHRProto.removeEventListener;

    interface XhrState {
      listeners: Map<string, unknown[]>;
      onrsc: ((ev: Event) => void) | null;
      onload: ((ev: Event) => void) | null;
      onloadend: ((ev: Event) => void) | null;
      doneStarted: boolean;
      finalDispatched: boolean;
      modifiedText: string | null;
    }

    function makeEvent(type: string): Event {
      try {
        return typeof ProgressEvent !== 'undefined' ? new ProgressEvent(type) : new Event(type);
      } catch {
        return new Event(type);
      }
    }

    function invokeHandlers(xhr: XMLHttpRequest, state: XhrState, type: string): void {
      const ev = makeEvent(type);
      const handler = type === 'readystatechange' ? state.onrsc : type === 'load' ? state.onload : state.onloadend;
      if (typeof handler === 'function') {
        try {
          handler.call(xhr, ev);
        } catch (e) {
          setTimeout(() => {
            throw e;
          }, 0);
        }
      }
      const listeners = state.listeners.get(type) || [];
      for (const l of [...listeners]) {
        try {
          if (typeof l === 'function') (l as (e: Event) => void).call(xhr, ev);
          else if (l && typeof (l as any).handleEvent === 'function') (l as any).handleEvent(ev);
        } catch (e) {
          setTimeout(() => {
            throw e;
          }, 0);
        }
      }
    }

    const setupXhr = (xhr: XMLHttpRequest) => {
      const state: XhrState = {
        listeners: new Map(),
        onrsc: null,
        onload: null,
        onloadend: null,
        doneStarted: false,
        finalDispatched: false,
        modifiedText: null,
      };
      (xhr as any).__zcState = state;

      const props: Array<'onreadystatechange' | 'onload' | 'onloadend'> = [
        'onreadystatechange',
        'onload',
        'onloadend',
      ];
      for (const prop of props) {
        let stored: ((ev: Event) => void) | null = null;
        try {
          Object.defineProperty(xhr, prop, {
            configurable: true,
            enumerable: true,
            get() {
              return stored;
            },
            set(fn: unknown) {
              stored = typeof fn === 'function' ? (fn as (ev: Event) => void) : null;
              if (prop === 'onreadystatechange') state.onrsc = stored;
              else if (prop === 'onload') state.onload = stored;
              else state.onloadend = stored;
            },
          });
        } catch {
          // ignore if non-configurable
        }
      }

      try {
        (xhr as any).addEventListener = function (type: string, listener: unknown, options?: unknown) {
          if (type === 'readystatechange' || type === 'load' || type === 'loadend') {
            const arr = state.listeners.get(type) || [];
            arr.push(listener);
            state.listeners.set(type, arr);
            return;
          }
          return origAdd.call(xhr, type, listener as EventListener, options as any);
        };
        (xhr as any).removeEventListener = function (type: string, listener: unknown, options?: unknown) {
          if (type === 'readystatechange' || type === 'load' || type === 'loadend') {
            const arr = state.listeners.get(type) || [];
            const idx = arr.indexOf(listener);
            if (idx >= 0) arr.splice(idx, 1);
            return;
          }
          return origRemove.call(xhr, type, listener as EventListener, options as any);
        };
      } catch {
        // ignore
      }

      origAdd.call(xhr, 'readystatechange', () => {
        if (!(xhr as any).__zcIntercept) return;
        if (xhr.readyState !== 4) {
          invokeHandlers(xhr, state, 'readystatechange');
          return;
        }
        if (state.doneStarted) return;
        state.doneStarted = true;
        void (async () => {
          let modified: string | null = null;
          try {
            const rt = xhr.responseType;
            if (!rt || rt === 'text') {
              const raw = xhr.responseText;
              if (typeof raw === 'string' && raw) {
                modified = await requestRewrite(raw, (xhr as any).__zcUrl);
              }
            } else if (rt === 'json') {
              const raw = xhr.response ? JSON.stringify(xhr.response) : '';
              if (raw) modified = await requestRewrite(raw, (xhr as any).__zcUrl);
            }
          } catch {
            modified = null;
          }
          if (modified !== null) {
            state.modifiedText = modified;
            try {
              Object.defineProperty(xhr, 'responseText', {
                configurable: true,
                get() {
                  return modified;
                },
              });
              Object.defineProperty(xhr, 'response', {
                configurable: true,
                get() {
                  if (xhr.responseType === 'json') {
                    try {
                      return JSON.parse(modified as string);
                    } catch {
                      return null;
                    }
                  }
                  return modified;
                },
              });
            } catch {
              // ignore
            }
          }
          state.finalDispatched = true;
          invokeHandlers(xhr, state, 'readystatechange');
          invokeHandlers(xhr, state, 'load');
          invokeHandlers(xhr, state, 'loadend');
        })();
      });
    };

    XHRProto.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : String(url);
      (this as any).__zcUrl = urlStr;
      const intercept = isRecommendUrl(urlStr) && async !== false;
      (this as any).__zcIntercept = intercept;
      if (intercept) {
        setupXhr(this);
      }
      return origOpen.apply(this, arguments as any);
    };
  } catch {
    // ignore
  }
})();
