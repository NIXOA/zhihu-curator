import type { DecisionBadge, FeedItem } from '../../types/feed';
import type { NoiseRules } from '../../types/settings';

/** 强时效领域词典（技术/工具 + 消费/决策） */
export const STRONG_TIME_SENSITIVE_KEYWORDS: string[] = [
  // 技术/工具类
  '教程', '安装', '配置', '部署', '搭建', '环境', '报错', 'API', 'SDK', 'Python',
  'React', 'Vue', 'Docker', 'Linux', 'Mac', 'Windows', 'AI', '大模型', 'LLM',
  'Cursor', '插件', '工具推荐',
  // 消费/决策类
  '选购', '推荐', '值得买', '避坑', '攻略', '排行榜', '性价比', '哪款好',
  '手机', '笔记本', '显卡', '耳机', '相机', '考研', '留学', '政策', '求职',
];

const MONTH_SECONDS = 30 * 86400;
const ASCII_KEYWORD_RE = /^[A-Za-z0-9 +.#-]+$/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 标题或正文前 200 字是否命中强时效领域词典；返回命中的关键词或 null */
export function matchStrongTimeDomain(item: Pick<FeedItem, 'title' | 'plainText'>): string | null {
  const sample = `${item.title || ''}\n${(item.plainText || '').slice(0, 200)}`;
  for (const kw of STRONG_TIME_SENSITIVE_KEYWORDS) {
    if (ASCII_KEYWORD_RE.test(kw)) {
      const re = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(kw)}([^A-Za-z0-9]|$)`, 'i');
      if (re.test(sample)) return kw;
    } else if (sample.toLowerCase().includes(kw.toLowerCase())) {
      return kw;
    }
  }
  return null;
}

export interface TimeDecayResult {
  strongDomain: boolean;
  matchedKeyword: string | null;
  createdAgeMonths: number;
  updatedAgeMonths: number;
  /** 强时效且更新距今超过阈值 */
  hardOutdated: boolean;
  /** 强时效且 12 < 更新距今 <= 阈值（默认 24 个月） */
  lightAging: boolean;
  /** 创建 > 36 个月但近期（<= 12 个月）微调过：疑似“改标点续命” */
  revivedOldPost: boolean;
  /** 轻度老化/强降权扣分（0~40） */
  penalty: number;
  warnings: DecisionBadge[];
  reason?: string;
}

function yearOf(unixSeconds: number): number {
  return new Date(unixSeconds * 1000).getFullYear();
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * 双时间校验（created / updated）：
 * - 强过时：强时效 && updatedAge > threshold（默认 24 个月）
 * - 轻度老化：强时效 && 12 < updatedAge <= threshold
 * - 续命检测：强时效 && createdAge > 36 && updatedAge <= 12
 * - 常青领域豁免：未命中强时效词典免衰减
 */
export function evaluateTimeDecay(
  item: Pick<FeedItem, 'title' | 'plainText' | 'timestamps'>,
  rules: Pick<NoiseRules, 'timeDecayMonths' | 'timeDecayAction'>,
  now: number = Date.now(),
): TimeDecayResult {
  const threshold = clamp(Number(rules.timeDecayMonths) || 24, 6, 36);
  const created = item.timestamps?.createdTime || 0;
  const updatedRaw = item.timestamps?.updatedTime || created;
  const nowSec = now / 1000;
  const createdAgeMonths = created > 0 ? Math.max(0, (nowSec - created) / MONTH_SECONDS) : 0;
  const updatedAgeMonths = updatedRaw > 0 ? Math.max(0, (nowSec - updatedRaw) / MONTH_SECONDS) : 0;

  const matchedKeyword = matchStrongTimeDomain(item);
  const strongDomain = matchedKeyword !== null;
  if (!strongDomain || created <= 0 || updatedRaw <= 0) {
    return {
      strongDomain,
      matchedKeyword,
      createdAgeMonths,
      updatedAgeMonths,
      hardOutdated: false,
      lightAging: false,
      revivedOldPost: false,
      penalty: 0,
      warnings: [],
    };
  }

  const hardOutdated = updatedAgeMonths > threshold;
  const lightAging = !hardOutdated && updatedAgeMonths > 12;
  const revivedOldPost = createdAgeMonths > 36 && updatedAgeMonths <= 12;
  const warnings: DecisionBadge[] = [];
  let penalty = 0;
  let reason: string | undefined;

  if (hardOutdated) {
    const year = yearOf(updatedRaw);
    penalty = rules.timeDecayAction === 'warn' ? 40 : 0;
    warnings.push({ text: `⚠️ ${year}年更新 · 已过时`, variant: 'warn_outdated' });
    reason = `强时效内容已过时（${year}年更新，超过 ${threshold} 个月）`;
  } else if (lightAging) {
    const year = yearOf(updatedRaw);
    penalty = clamp(8 + (7 * (updatedAgeMonths - 12)) / Math.max(threshold - 12, 1), 8, 15);
    warnings.push({ text: `⚠️ ${year}年更新 · 可能过时`, variant: 'warn_outdated' });
    reason = `强时效内容轻度老化（${year}年更新）`;
  }

  if (revivedOldPost) {
    const createdYear = yearOf(created);
    if (!lightAging) {
      warnings.push({ text: `⚠️ 创建于 ${createdYear}年 · 注意时效`, variant: 'warn_outdated' });
    }
    reason = reason || `旧帖疑似微调续命（创建于 ${createdYear}年）`;
  }

  return {
    strongDomain,
    matchedKeyword,
    createdAgeMonths,
    updatedAgeMonths,
    hardOutdated,
    lightAging,
    revivedOldPost,
    penalty: Math.round(penalty * 10) / 10,
    warnings,
    reason,
  };
}
