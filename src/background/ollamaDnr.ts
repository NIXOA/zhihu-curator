/**
 * Ollama 本地接口 403 处理：
 * 浏览器扩展发起请求会携带 Origin: chrome-extension://...，默认会被 Ollama 拒绝。
 * 在用户已授权 localhost / 127.0.0.1 权限后，通过动态 declarativeNetRequest 规则移除 Origin 头。
 */
export const OLLAMA_DNR_RULE_ID = 9001;

const LOCAL_ORIGINS = ['http://localhost/*', 'http://127.0.0.1/*'];

function getDnr(): typeof chrome.declarativeNetRequest | undefined {
  try {
    return (globalThis as any).chrome?.declarativeNetRequest;
  } catch {
    return undefined;
  }
}

export function isLocalhostBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch {
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrl || '');
  }
}

async function hasOriginPermission(origin: string): Promise<boolean> {
  const perms = (globalThis as any).chrome?.permissions;
  if (!perms?.contains) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const maybe = perms.contains({ origins: [origin] }, (granted: boolean) => resolve(Boolean(granted)));
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((g: boolean) => resolve(Boolean(g))).catch(() => resolve(false));
      }
    });
  } catch {
    return false;
  }
}

/** 只要授权了 localhost 或 127.0.0.1 任一权限，即可启用移除 Origin 的 DNR 规则 */
export async function hasLocalHostPermission(): Promise<boolean> {
  const results = await Promise.all(LOCAL_ORIGINS.map((o) => hasOriginPermission(o)));
  return results.some(Boolean);
}

const OLLAMA_RULE: chrome.declarativeNetRequest.Rule = {
  id: OLLAMA_DNR_RULE_ID,
  priority: 1,
  action: {
    type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
    requestHeaders: [
      { header: 'origin', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation },
    ],
  },
  condition: {
    regexFilter: '^http://(localhost|127\\.0\\.0\\.1)(:\\d+)?/',
    resourceTypes: ['xmlhttprequest' as chrome.declarativeNetRequest.ResourceType],
    requestMethods: ['post' as chrome.declarativeNetRequest.RequestMethod],
  },
};

export async function syncOllamaDnrRule(baseUrl: string): Promise<boolean> {
  const dnr = getDnr();
  if (!dnr?.updateDynamicRules) return false;
  try {
    const granted = await hasLocalHostPermission();
    const shouldEnable = granted && isLocalhostBaseUrl(baseUrl);
    const existing = await dnr.getDynamicRules();
    const hasRule = existing.some((r) => r.id === OLLAMA_DNR_RULE_ID);
    if (shouldEnable && !hasRule) {
      await dnr.updateDynamicRules({
        removeRuleIds: [OLLAMA_DNR_RULE_ID],
        addRules: [OLLAMA_RULE],
      });
    } else if (!shouldEnable && hasRule) {
      await dnr.updateDynamicRules({ removeRuleIds: [OLLAMA_DNR_RULE_ID] });
    }
    return shouldEnable;
  } catch {
    return false;
  }
}

export async function ensureOllamaDnrFromSettings(): Promise<boolean> {
  try {
    const { getSettings } = await import('../storage/settingsStore');
    const settings = await getSettings();
    return syncOllamaDnrRule(settings.llm.baseUrl);
  } catch {
    return false;
  }
}
