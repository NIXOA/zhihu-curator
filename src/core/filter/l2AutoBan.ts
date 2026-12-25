import type { FeedItem, FilterCategory } from '../../types/feed';
import type { AuthorProfile, NoiseRules } from '../../types/settings';

/** 作者简介商务导流特征 */
export const BUSINESS_HEADLINE_RE = /(商务合作|接广|VX?[:：]|微信[:：]|公众号[:：]|好物推荐官)/i;

export function isBusinessHeadline(headline: string | undefined | null): boolean {
  return BUSINESS_HEADLINE_RE.test(headline || '');
}

/**
 * 首次遇到某作者时建档；简介命中商务导流正则则首次入库额外 +1。
 * 若阈值被设为 1 且简介命中，会直接达到阈值（交由 evaluateL2 判定拦截）。
 */
export function ensureAuthorProfile(
  item: Pick<FeedItem, 'author' | 'timestamps'>,
  existing: AuthorProfile | undefined,
  now: number = Date.now(),
): AuthorProfile {
  if (existing) return existing;
  const business = isBusinessHeadline(item.author.headline);
  return {
    authorId: item.author.id,
    urlToken: item.author.urlToken || '',
    name: item.author.name || '',
    headline: item.author.headline || '',
    status: 'normal',
    adStrikeCount: business ? 1 : 0,
    aiStrikeCount: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/**
 * 内容命中商业广告/隐性软广时调用：adStrikeCount += 1；
 * 达到阈值且非白名单时自动置为 auto_banned。
 */
export function incrementAdStrike(
  profile: AuthorProfile,
  rules: Pick<NoiseRules, 'enableAutoBan' | 'autoBanThreshold'>,
  now: number = Date.now(),
): AuthorProfile {
  const threshold = Math.min(5, Math.max(1, Number(rules.autoBanThreshold) || 2));
  const next: AuthorProfile = {
    ...profile,
    adStrikeCount: (profile.adStrikeCount || 0) + 1,
    aiStrikeCount: profile.aiStrikeCount || 0,
    updatedAt: now,
    deletedAt: null,
  };
  const isProtected = profile.status === 'whitelist' || profile.status === 'blacklist';
  if (!isProtected && rules.enableAutoBan !== false && next.adStrikeCount >= threshold) {
    next.status = 'auto_banned';
  }
  return next;
}

/**
 * 回答被手动标 AI 或模型判为 AI 灌水八股文时调用：aiStrikeCount += 1；
 * 达到阈值且非白名单/手动拉黑/带货连坐时，自动置为 auto_banned_ai。
 */
export function incrementAiStrike(
  profile: AuthorProfile,
  rules: Pick<NoiseRules, 'enableAiAutoBan' | 'aiAutoBanThreshold'>,
  now: number = Date.now(),
): AuthorProfile {
  const threshold = Math.min(5, Math.max(1, Number(rules.aiAutoBanThreshold) || 2));
  const next: AuthorProfile = {
    ...profile,
    adStrikeCount: profile.adStrikeCount || 0,
    aiStrikeCount: (profile.aiStrikeCount || 0) + 1,
    updatedAt: now,
    deletedAt: null,
  };
  const isProtected =
    profile.status === 'whitelist' ||
    profile.status === 'blacklist' ||
    profile.status === 'auto_banned';
  if (!isProtected && rules.enableAiAutoBan !== false && (next.aiStrikeCount || 0) >= threshold) {
    next.status = 'auto_banned_ai';
  }
  return next;
}

/** 撤销标 AI 时原子回滚作者 aiStrikeCount（若曾因 AI 连坐拉黑且低于阈值则恢复 normal） */
export function decrementAiStrike(
  profile: AuthorProfile,
  rules: Pick<NoiseRules, 'aiAutoBanThreshold'>,
  now: number = Date.now(),
): AuthorProfile {
  const threshold = Math.min(5, Math.max(1, Number(rules.aiAutoBanThreshold) || 2));
  const nextCount = Math.max(0, (profile.aiStrikeCount || 0) - 1);
  const next: AuthorProfile = {
    ...profile,
    aiStrikeCount: nextCount,
    updatedAt: now,
  };
  if (profile.status === 'auto_banned_ai' && nextCount < threshold) {
    next.status = 'normal';
  }
  return next;
}

export interface L2Evaluation {
  passed: boolean;
  category?: FilterCategory;
  reason?: string;
  isWhitelisted: boolean;
  profile: AuthorProfile;
  /** 建档/简介命中后是否已达到 Auto-Ban 条件 */
  autoBanned: boolean;
}

/**
 * L2 账号画像初筛 & 营销号连坐：
 * - 按作者状态判定是否拦截（黑名单 / Auto-Ban）；
 * - 白名单作者永不自动拉黑，并获得白名单加权标识；
 * - 新作者建档时检查简介商务导流特征。
 */
export function evaluateL2(
  item: FeedItem,
  existing: AuthorProfile | undefined,
  rules: NoiseRules,
  now: number = Date.now(),
): L2Evaluation {
  let profile = ensureAuthorProfile(item, existing, now);
  const isWhitelisted = profile.status === 'whitelist';

  // 新作者简介命中商务导流 + 阈值=1 时，首次入库即触发 Auto-Ban
  if (
    !existing &&
    rules.enableAutoBan !== false &&
    !isWhitelisted &&
    profile.status === 'normal'
  ) {
    const threshold = Math.min(5, Math.max(1, Number(rules.autoBanThreshold) || 2));
    if (profile.adStrikeCount >= threshold) {
      profile = { ...profile, status: 'auto_banned', updatedAt: now };
    }
  }

  if (profile.status === 'blacklist') {
    return {
      passed: false,
      category: 'BLACKLIST_AUTHOR',
      reason: '已拉黑作者',
      isWhitelisted: false,
      profile,
      autoBanned: false,
    };
  }
  if (profile.status === 'auto_banned' && rules.enableAutoBan !== false) {
    return {
      passed: false,
      category: 'BLACKLIST_AUTHOR',
      reason: existing ? 'Auto-Ban 营销号' : '简介含商务导流，自动拉黑',
      isWhitelisted: false,
      profile,
      autoBanned: true,
    };
  }
  return {
    passed: true,
    isWhitelisted,
    profile,
    autoBanned: false,
  };
}

/** 解封 / 移除作者名单：写入软删除墓碑防止旧设备同步复活 */
export function unbanAuthorProfile(profile: AuthorProfile, now: number = Date.now()): AuthorProfile {
  return {
    ...profile,
    status: 'normal',
    adStrikeCount: 0,
    aiStrikeCount: 0,
    deletedAt: now,
    updatedAt: now,
  };
}

export function whitelistAuthorProfile(profile: AuthorProfile, now: number = Date.now()): AuthorProfile {
  return {
    ...profile,
    status: 'whitelist',
    deletedAt: null,
    updatedAt: now,
  };
}

export function blacklistAuthorProfile(profile: AuthorProfile, now: number = Date.now()): AuthorProfile {
  return {
    ...profile,
    status: 'blacklist',
    deletedAt: null,
    updatedAt: now,
  };
}

/** 解封后再次命中商业内容：清除墓碑并恢复 normal/auto 逻辑 */
export function reviveAuthorForStrike(profile: AuthorProfile, now: number): AuthorProfile {
  return { ...profile, deletedAt: null, updatedAt: now };
}
