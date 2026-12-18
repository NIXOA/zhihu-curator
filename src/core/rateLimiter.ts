import {
  getLastRateLimitAt,
  isInCooldown,
  markRateLimit,
  setCooldownUntil,
} from '../storage/sessionState';

export const COOLDOWN_MS = 10 * 60 * 1000;
export const API_MIN_DELAY_MS = 1200;
export const API_MAX_DELAY_MS = 2000;

export class RateLimitCooldownError extends Error {
  until: number;
  constructor(until: number, reason?: string) {
    super(reason ? `处于风控冷却期：${reason}` : '处于风控冷却期，请稍后再试');
    this.name = 'RateLimitCooldownError';
    this.until = until;
  }
}

export function isRiskStatus(status: number): boolean {
  return status === 403 || status === 429;
}

export async function triggerCooldown(
  reason: string = '检测到 HTTP 403/429 风控',
  now: number = Date.now(),
): Promise<number> {
  const until = now + COOLDOWN_MS;
  await setCooldownUntil(until, reason);
  return until;
}

export async function handleHttpStatus(status: number, now: number = Date.now()): Promise<boolean> {
  if (!isRiskStatus(status)) return false;
  await triggerCooldown(`HTTP ${status} 触发风控保护`, now);
  return true;
}

export async function isCoolingDown(now: number = Date.now()): Promise<boolean> {
  return isInCooldown(now);
}

export interface RateSlotOptions {
  minDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let serialQueue: Promise<unknown> = Promise.resolve();

/**
 * 全局串行限频队列：每次请求间隔 1200~2000ms 随机抖动，状态持久化在 chrome.storage.session。
 * 若处于 403/429 熔断冷却期，直接抛出 RateLimitCooldownError。
 */
export function acquireRateSlot(options: RateSlotOptions = {}): Promise<{ waitedMs: number }> {
  const minDelay = options.minDelayMs ?? API_MIN_DELAY_MS;
  const maxDelay = options.maxDelayMs ?? Math.max(minDelay, API_MAX_DELAY_MS);
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const nowFn = options.now ?? (() => Date.now());

  const task = async (): Promise<{ waitedMs: number }> => {
    const now = nowFn();
    if (await isInCooldown(now)) {
      throw new RateLimitCooldownError(0, '风控冷却中');
    }
    const last = await getLastRateLimitAt();
    const jitter = minDelay + Math.floor(random() * Math.max(1, maxDelay - minDelay + 1));
    const elapsed = last > 0 ? now - last : 0;
    const waitMs = last > 0 ? Math.max(0, jitter - elapsed) : 0;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    await markRateLimit(nowFn());
    return { waitedMs: waitMs };
  };

  const next = serialQueue.then(task, task);
  serialQueue = next.catch(() => {});
  return next;
}

/** For tests: reset module-level serial queue */
export function _resetRateLimiterQueue(): void {
  serialQueue = Promise.resolve();
}
