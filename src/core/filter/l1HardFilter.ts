import type {
  AiMarkedRecord,
  DecisionBadge,
  FilterCategory,
  FilterDecision,
  FilteredLog,
  FeedItem,
} from '../../types/feed';
import type { AuthorStatus, NoiseRules } from '../../types/settings';
import {
  hasCommerceSignals,
  hasMcnCardHtml,
  PAID_WALL_RE,
  YANXUAN_TEXT_RE,
} from '../adapter/zhihuAdapter';
import { detectMarkdownLeak, isAiMarkedActive } from './aiDetector';
import { evaluateTimeDecay, type TimeDecayResult } from './timeDecay';

/** 默认引流/软广高频话术（支持在设置中关闭或通过自定义关键词扩展） */
export const DEFAULT_STEALTH_PATTERN =
  '(评论区|置顶评论).{0,8}(领取|链接|资料|干货|福利)|关注公众号.{0,12}回复|私信.{0,6}(发你|领取)|某宝.{0,6}搜|加.{0,4}(微信|vx|V信)';

export const DEFAULT_STEALTH_REGEX = new RegExp(DEFAULT_STEALTH_PATTERN, 'i');

export interface L1Context {
  rules: NoiseRules;
  authorStatuses?: Map<string, AuthorStatus> | Record<string, AuthorStatus>;
  aiMarkedMap?: Map<string, AiMarkedRecord>;
  seenUids?: Set<string>;
  isQuestionFeed?: boolean;
  now?: number;
}

export interface L1Result {
  decision: FilterDecision;
  timeDecay: TimeDecayResult;
}

function getAuthorStatus(
  ctx: L1Context,
  authorId: string,
): AuthorStatus | undefined {
  if (!ctx.authorStatuses) return undefined;
  if (ctx.authorStatuses instanceof Map) return ctx.authorStatuses.get(authorId);
  return (ctx.authorStatuses as Record<string, AuthorStatus>)[authorId];
}

function makeBlocked(
  item: FeedItem,
  category: FilterCategory,
  reason: string,
  timeDecay?: TimeDecayResult,
): FilterDecision {
  return {
    uid: item.uid,
    passed: false,
    finalScore: 0,
    stage: 'L1_HARD',
    category,
    reason,
    badges: timeDecay && category !== 'OUTDATED_TUTORIAL' ? timeDecay.warnings : [],
    authorId: item.author.id,
    authorName: item.author.name,
    authorUrlToken: item.author.urlToken,
    meta: {
      title: item.title,
      url: item.url,
      createdAt: item.timestamps.createdTime,
      updatedAt: item.timestamps.updatedTime,
    },
  };
}

export function matchedCustomKeyword(item: FeedItem, rules: NoiseRules): string | null {
  const haystack = `${item.title}\n${item.plainText}`;
  for (const rule of rules.customKeywords || []) {
    if (!rule || !rule.enabled || !rule.pattern) continue;
    if (rule.isRegex) {
      try {
        const re = new RegExp(rule.pattern, 'i');
        if (re.test(haystack)) return rule.pattern;
      } catch {
        // invalid regex rule should never break filtering
      }
    } else {
      if (haystack.toLowerCase().includes(rule.pattern.toLowerCase())) return rule.pattern;
    }
  }
  return null;
}

export function runL1HardFilter(item: FeedItem, ctx: L1Context): L1Result {
  const { rules } = ctx;
  const now = ctx.now ?? Date.now();
  const timeDecay = evaluateTimeDecay(item, rules, now);

  const authorStatus = getAuthorStatus(ctx, item.author.id);
  const extraBadges: DecisionBadge[] = [];
  let isAiCollapsible = false;

  if (
    authorStatus === 'blacklist' ||
    (authorStatus === 'auto_banned' && rules.enableAutoBan !== false)
  ) {
    return {
      decision: makeBlocked(
        item,
        'BLACKLIST_AUTHOR',
        authorStatus === 'auto_banned' ? 'Auto-Ban 营销号' : '已拉黑作者',
        timeDecay,
      ),
      timeDecay,
    };
  }

  // AI 批量起号连坐：首页 L1 秒拦，问题详情页保留以便防跳屏安全折叠
  if (authorStatus === 'auto_banned_ai' && rules.enableAiAutoBan !== false) {
    if (!ctx.isQuestionFeed) {
      return {
        decision: makeBlocked(item, 'BLACKLIST_AUTHOR', 'AI 起号自动拉黑', timeDecay),
        timeDecay,
      };
    }
    isAiCollapsible = true;
    extraBadges.push({ text: '🤖 高频AI作者', variant: 'warn_ai' });
  }

  // 0. 已手动标记的 AI 回答（跨页回显）
  const markedAi = ctx.aiMarkedMap?.get(item.uid);
  if (isAiMarkedActive(markedAi) && markedAi?.source === 'manual') {
    if (!ctx.isQuestionFeed && rules.oneClickAiAction !== 'badge') {
      return {
        decision: {
          ...makeBlocked(item, 'AI_GENERATED_SLOP', '已手动标记为 AI 回答', timeDecay),
          stage: 'USER_MANUAL',
          isAiCollapsible: true,
        },
        timeDecay,
      };
    }
    isAiCollapsible = true;
    extraBadges.push({ text: '🤖 已标AI', variant: 'warn_ai' });
  }

  // 1. 原生广告
  if (rules.blockExplicitAds && (item.flags.isAd || item.type === 'ad')) {
    return { decision: makeBlocked(item, 'AD_EXPLICIT', '知乎原生广告/商业推广', timeDecay), timeDecay };
  }

  // 2. MCN 好物卡片 / 电商外链 / 卖课组件（扫描完整 rawHtml，避免仅截断摘要漏杀）
  const mcn = item.flags.hasMcnCard || hasMcnCardHtml(item.rawHtml);
  const commerce = item.flags.hasCommerceLink || hasCommerceSignals(item.rawHtml, item.plainText);
  if (rules.blockCommerceCards && (mcn || commerce)) {
    return {
      decision: makeBlocked(
        item,
        'AD_COMMERCE_CARD',
        mcn ? '含 MCN 好物推荐卡片' : '含电商/卖课外链',
        timeDecay,
      ),
      timeDecay,
    };
  }

  // 3. 盐选 / 付费内容
  const yanxuan =
    item.flags.isPaidOrYanxuan ||
    YANXUAN_TEXT_RE.test(item.rawHtml || '') ||
    PAID_WALL_RE.test(item.rawHtml || '');
  if (rules.blockYanxuan && yanxuan) {
    return { decision: makeBlocked(item, 'YANXUAN_PAID', '盐选/付费故事内容', timeDecay), timeDecay };
  }

  // 4. 视频卡片（可选）
  if (rules.blockVideos && item.type === 'zvideo') {
    return { decision: makeBlocked(item, 'LOW_QUALITY', '已屏蔽视频卡片', timeDecay), timeDecay };
  }

  // 5. 引流与软广高频话术（扫描完整文本，尤其末尾段落）
  if (rules.blockStealthKeywords) {
    const normalizedText = (item.plainText || '').replace(/\s+/g, ' ');
    if (DEFAULT_STEALTH_REGEX.test(normalizedText)) {
      return { decision: makeBlocked(item, 'AD_STEALTH', '命中文末引流/软广话术', timeDecay), timeDecay };
    }
  }

  // 6. 自定义屏蔽关键词/正则
  const customHit = matchedCustomKeyword(item, rules);
  if (customHit) {
    return {
      decision: makeBlocked(item, 'BLACKLIST_KEYWORD', `命中屏蔽词「${customHit}」`, timeDecay),
      timeDecay,
    };
  }

  // 7. 时间衰减（强过时直接拦截；仅警示模式则放行并由 L3/角标处理）
  if (timeDecay.hardOutdated && rules.timeDecayAction === 'block') {
    return {
      decision: makeBlocked(
        item,
        'OUTDATED_TUTORIAL',
        timeDecay.reason || '强时效内容已过时',
        timeDecay,
      ),
      timeDecay,
    };
  }

  // 7.5 知乎原生 AI 声明与未清理 Markdown 源码残留初筛
  if (item.flags.hasNativeAiLabel) {
    if (rules.blockNativeAiLabel && !ctx.isQuestionFeed) {
      return {
        decision: {
          ...makeBlocked(item, 'AI_GENERATED_SLOP', '知乎原生 AI 创作声明', timeDecay),
          isAiCollapsible: true,
        },
        timeDecay,
      };
    }
    isAiCollapsible = true;
    extraBadges.push({ text: '🤖 AI声明', variant: 'warn_ai' });
  }

  const markdownLeak = item.flags.hasMarkdownLeak || detectMarkdownLeak(item.plainText);
  if (markdownLeak) {
    if (rules.blockMarkdownLeak && !ctx.isQuestionFeed) {
      return {
        decision: {
          ...makeBlocked(item, 'AI_GENERATED_SLOP', '疑似 AI 复制粘贴（Markdown 源码残留）', timeDecay),
          isAiCollapsible: true,
        },
        timeDecay,
      };
    }
    isAiCollapsible = true;
    extraBadges.push({ text: '🤖 疑似AI粘贴', variant: 'warn_ai' });
  }

  // 8. 近期已读去重
  if (ctx.seenUids && ctx.seenUids.has(item.uid)) {
    return { decision: makeBlocked(item, 'DUPLICATE_SEEN', '近期已读内容', timeDecay), timeDecay };
  }

  // 通过 L1
  return {
    decision: {
      uid: item.uid,
      passed: true,
      finalScore: 0,
      isAiCollapsible: isAiCollapsible || undefined,
      badges: [...timeDecay.warnings, ...extraBadges],
      authorId: item.author.id,
      authorName: item.author.name,
      authorUrlToken: item.author.urlToken,
      meta: {
        title: item.title,
        url: item.url,
        createdAt: item.timestamps.createdTime,
        updatedAt: item.timestamps.updatedTime,
      },
    },
    timeDecay,
  };
}

export function decisionToFilteredLog(item: FeedItem, decision: FilterDecision, now: number = Date.now()): FilteredLog {
  return {
    uid: item.uid,
    title: item.title,
    url: item.url,
    authorId: item.author.id,
    authorName: item.author.name,
    authorUrlToken: item.author.urlToken,
    category: decision.category || 'LOW_QUALITY',
    stage: decision.stage || 'L1_HARD',
    reason: decision.reason || '',
    score: Math.round(decision.finalScore || 0),
    createdAt: item.timestamps.createdTime,
    updatedAt: item.timestamps.updatedTime,
    filteredAt: now,
  };
}
