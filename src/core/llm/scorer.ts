import type { DecisionBadge, FeedItem, FilterDecision, LlmItemScore } from '../../types/feed';
import type { Settings } from '../../types/settings';
import type { LlmClient } from './client';
import type { TimeDecayResult } from '../filter/timeDecay';

export interface LlmCacheLike {
  get(key: string): Promise<LlmItemScore | null | undefined>;
  set(
    key: string,
    score: LlmItemScore,
    meta: { uid: string; updatedTime: number; profileVersion: number },
  ): Promise<void>;
}

export interface ScoredCandidate {
  item: FeedItem;
  timeDecay: TimeDecayResult;
  isWhitelisted: boolean;
}

export interface ScorerOptions {
  client: LlmClient;
  profileText: string;
  profileVersion: number;
  settings: Settings;
  now?: number;
  cache?: LlmCacheLike;
  batchSize?: number;
  /** 问题详情页模式：保留软广/过时/情绪水贴拦截，但豁免基于首页兴趣匹配度的 minScore 误杀 */
  questionMode?: boolean;
}

export interface ScoreResult {
  decisions: FilterDecision[];
  degraded: boolean;
  degradedReason?: string;
  llmCalls: number;
  cacheHits: number;
}

export function buildLlmCacheKey(uid: string, updatedTime: number, profileVersion: number): string {
  return `${uid}_${updatedTime}_${profileVersion}`;
}

export const WHITELIST_BONUS = 8;
export const EXPLORE_BONUS = 6;
export const LLM_OUTDATED_WARN_PENALTY = 20;

/** 综合排序公式：S = (0.55R + 0.45Q)*10 + B_whitelist - P_decay + ε_explore */
export function computeFinalScore(params: {
  relevanceScore: number;
  qualityScore: number;
  isWhitelisted: boolean;
  decayPenalty: number;
  exploreBonus?: number;
}): number {
  const { relevanceScore, qualityScore, isWhitelisted, decayPenalty, exploreBonus = 0 } = params;
  const raw =
    (0.55 * relevanceScore + 0.45 * qualityScore) * 10 +
    (isWhitelisted ? WHITELIST_BONUS : 0) -
    decayPenalty +
    exploreBonus;
  return Math.round(Math.min(100, Math.max(0, raw)) * 10) / 10;
}

const DOMAIN_TAG_DICTIONARY: Array<{ tag: string; re: RegExp }> = [
  { tag: 'AI', re: /\b(AI|LLM|GPT|大模型|端侧|推理|神经网络|机器学习|深度学习)\b|人工智能|大模型|端侧/i },
  { tag: '架构', re: /分布式|架构|Raft|Paxos|微服务|高可用|系统设计|一致性/i },
  { tag: '编程', re: /编程|React|Vue|Python|TypeScript|JavaScript|代码|算法|Docker|Linux|后端|前端|教程|配置/i },
  { tag: '数学', re: /数学|线性代数|矩阵|微积分|概率|几何|傅里叶|数论/i },
  { tag: '物理', re: /物理|量子|相对论|力学|电磁|热力学|光学/i },
  { tag: '数码', re: /数码|手机|笔记本|显卡|耳机|相机|键盘|选购|性价比/i },
  { tag: '人文', re: /历史|哲学|文学|诗词|社会学|心理学|文化/i },
  { tag: '职场', re: /职场|求职|面试|考研|留学|升职|管理/i },
  { tag: '经济', re: /经济|金融|投资|理财|商业|市场/i },
];

export function inferTagsFromText(title: string, plainText: string): string[] {
  const sample = `${title || ''}\n${(plainText || '').slice(0, 500)}`;
  const tags: string[] = [];
  for (const { tag, re } of DOMAIN_TAG_DICTIONARY) {
    if (re.test(sample)) {
      tags.push(tag);
      if (tags.length >= 2) break;
    }
  }
  return tags;
}

export function scoreLocally(
  item: FeedItem,
  timeDecay: TimeDecayResult,
  isWhitelisted: boolean,
  now: number = Date.now(),
): FilterDecision {
  const votes = Math.max(0, item.stats.voteupCount || 0);
  const comments = Math.max(0, item.stats.commentCount || 0);
  const len = (item.plainText || '').length;
  let base = 62;
  base += Math.min(12, Math.log10(votes + 1) * 4);
  base += Math.min(6, Math.log10(comments + 1) * 3);
  if (len >= 300) base += 3;
  if (len >= 800) base += 4;
  if (len >= 1500) base += 2;
  const finalScore = Math.round(
    Math.min(100, Math.max(0, base + (isWhitelisted ? WHITELIST_BONUS : 0) - timeDecay.penalty)) * 10,
  ) / 10;

  const tags = inferTagsFromText(item.title, item.plainText);
  const badges: DecisionBadge[] = [{ text: `⭐ ${(finalScore / 10).toFixed(1)}`, variant: 'score' }];
  for (const tag of tags) badges.push({ text: `#${tag}`, variant: 'tag' });
  for (const w of timeDecay.warnings) badges.push(w);
  if (isWhitelisted) badges.push({ text: '✓ 关注', variant: 'whitelist' });

  return {
    uid: item.uid,
    passed: true,
    finalScore,
    reason: timeDecay.reason || '本地规则排序',
    badges,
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

function buildBadges(
  finalScore: number,
  llmScore: LlmItemScore,
  timeDecay: TimeDecayResult,
  isWhitelisted: boolean,
  extraWarn?: string,
): DecisionBadge[] {
  const badges: DecisionBadge[] = [{ text: `⭐ ${(finalScore / 10).toFixed(1)}`, variant: 'score' }];
  for (const tag of (llmScore.tags || []).slice(0, 2)) {
    if (tag) badges.push({ text: `#${tag}`, variant: 'tag' });
  }
  for (const w of timeDecay.warnings) badges.push(w);
  if (extraWarn) badges.push({ text: extraWarn, variant: 'warn_outdated' });
  if (isWhitelisted) badges.push({ text: '✓ 关注', variant: 'whitelist' });
  return badges;
}

function baseDecision(item: FeedItem): Pick<
  FilterDecision,
  'uid' | 'authorId' | 'authorName' | 'authorUrlToken' | 'meta'
> {
  return {
    uid: item.uid,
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

/**
 * L3 批量语义精排：
 * - 按 batchSize 分片 + llm_cache 缓存命中；
 * - 单批超时/失败后熔断当前请求剩余批次，降级为本地规则打分；
 * - L3 布尔过滤 + 综合排序公式 + 破圈微扰 ε_explore（每条批量最多 1 条）。
 */
export async function scoreCandidates(
  candidates: ScoredCandidate[],
  opts: ScorerOptions,
): Promise<ScoreResult> {
  const now = opts.now ?? Date.now();
  const settings = opts.settings;
  const batchSize = Math.min(20, Math.max(4, opts.batchSize ?? settings.llm.batchSize ?? 12));
  const minScore = settings.llm.minScore ?? 55;
  const outdatedWarnOnly = settings.rules.timeDecayAction === 'warn';

  const scoreByUid = new Map<string, LlmItemScore>();
  const localFallbackUids = new Set<string>();
  let degraded = false;
  let degradedReason: string | undefined;
  let llmCalls = 0;
  let cacheHits = 0;

  // 1. Cache lookup
  const misses: ScoredCandidate[] = [];
  for (const cand of candidates) {
    const key = buildLlmCacheKey(cand.item.uid, cand.item.timestamps.updatedTime, opts.profileVersion);
    let cached: LlmItemScore | null | undefined;
    if (opts.cache) {
      try {
        cached = await opts.cache.get(key);
      } catch {
        cached = undefined;
      }
    }
    if (cached) {
      scoreByUid.set(cand.item.uid, cached);
      cacheHits += 1;
    } else {
      misses.push(cand);
    }
  }

  // 2. Batched live LLM calls (circuit-break after first failure)
  let circuitBroken = false;
  for (let i = 0; i < misses.length; i += batchSize) {
    const batch = misses.slice(i, i + batchSize);
    if (circuitBroken) {
      for (const c of batch) localFallbackUids.add(c.item.uid);
      continue;
    }
    try {
      llmCalls += 1;
      const scores = await opts.client.scoreBatch(
        batch.map((c) => c.item),
        opts.profileText,
        now,
      );
      const returned = new Map(scores.map((s) => [s.uid, s]));
      for (const c of batch) {
        const s = returned.get(c.item.uid);
        if (s) {
          scoreByUid.set(c.item.uid, s);
          if (opts.cache) {
            const key = buildLlmCacheKey(c.item.uid, c.item.timestamps.updatedTime, opts.profileVersion);
            try {
              await opts.cache.set(key, s, {
                uid: c.item.uid,
                updatedTime: c.item.timestamps.updatedTime,
                profileVersion: opts.profileVersion,
              });
            } catch {
              // cache write failure should not break scoring
            }
          }
        } else {
          // Partial response: missing uid falls back locally without degrading whole batch
          localFallbackUids.add(c.item.uid);
        }
      }
    } catch (e) {
      degraded = true;
      degradedReason = e instanceof Error ? e.message : String(e);
      circuitBroken = true;
      for (const c of batch) localFallbackUids.add(c.item.uid);
    }
  }

  // 3. Compute base scores for LLM-scored candidates (needed for explore selection)
  interface Pending {
    cand: ScoredCandidate;
    llmScore: LlmItemScore;
    finalScore: number;
    blocked?: { category: FilterDecision['category']; reason: string };
    warnings: string[];
  }
  const pending: Pending[] = [];
  for (const cand of candidates) {
    const ls = scoreByUid.get(cand.item.uid);
    if (!ls || localFallbackUids.has(cand.item.uid)) continue;
    const outdatedWarn = ls.isOutdatedTutorial && outdatedWarnOnly;
    const decayPenalty =
      (cand.timeDecay.penalty || 0) + (outdatedWarn && cand.timeDecay.penalty === 0 ? LLM_OUTDATED_WARN_PENALTY : 0);
    const finalScore = computeFinalScore({
      relevanceScore: ls.relevanceScore,
      qualityScore: ls.qualityScore,
      isWhitelisted: cand.isWhitelisted,
      decayPenalty,
    });
    let blocked: Pending['blocked'];
    const reason = ls.reason || '';
    if (ls.isStealthAd) {
      blocked = { category: 'AD_STEALTH', reason: reason || 'LLM 判定疑似隐性推广' };
    } else if (ls.isOutdatedTutorial && !outdatedWarnOnly) {
      blocked = { category: 'OUTDATED_TUTORIAL', reason: reason || 'LLM 判定内容已过时' };
    } else if (ls.isLowValueEmotion) {
      blocked = { category: 'LOW_QUALITY', reason: reason || 'LLM 判定低价值情绪内容' };
    }
    const warnings: string[] = [];
    if (outdatedWarn && !cand.timeDecay.warnings.length) {
      warnings.push('⚠️ LLM 判定可能过时');
    }
    pending.push({ cand, llmScore: ls, finalScore, blocked, warnings });
  }

  // 4. ε_explore: at most 1 cross-domain high-quality item (quality >= 8, relevance in [4, 6])
  let exploreChosen: Pending | null = null;
  for (const p of pending) {
    if (p.blocked) continue;
    const ls = p.llmScore;
    if (ls.qualityScore >= 8.0 && ls.relevanceScore >= 4 && ls.relevanceScore <= 6) {
      if (!exploreChosen || ls.qualityScore > exploreChosen.llmScore.qualityScore) {
        exploreChosen = p;
      }
    }
  }
  if (exploreChosen) {
    exploreChosen.finalScore = Math.round(Math.min(100, exploreChosen.finalScore + EXPLORE_BONUS) * 10) / 10;
  }

  // 5. Build decisions
  const decisionByUid = new Map<string, FilterDecision>();
  for (const p of pending) {
    const { cand, llmScore, finalScore, blocked } = p;
    if (blocked) {
      decisionByUid.set(cand.item.uid, {
        ...baseDecision(cand.item),
        passed: false,
        finalScore,
        stage: 'L3_LLM',
        category: blocked.category,
        reason: blocked.reason,
        badges: [],
        llmScore,
      });
      continue;
    }
    if (!opts.questionMode && finalScore < minScore) {
      decisionByUid.set(cand.item.uid, {
        ...baseDecision(cand.item),
        passed: false,
        finalScore,
        stage: 'L3_LLM',
        category: 'LOW_QUALITY',
        reason: `综合分 ${finalScore.toFixed(1)} 低于最低分阈值 ${minScore}`,
        badges: [],
        llmScore,
      });
      continue;
    }
    if (opts.questionMode && llmScore.qualityScore < 4) {
      decisionByUid.set(cand.item.uid, {
        ...baseDecision(cand.item),
        passed: false,
        finalScore,
        stage: 'L3_LLM',
        category: 'LOW_QUALITY',
        reason: `回答质量分 ${llmScore.qualityScore.toFixed(1)} 过低`,
        badges: [],
        llmScore,
      });
      continue;
    }
    decisionByUid.set(cand.item.uid, {
      ...baseDecision(cand.item),
      passed: true,
      finalScore,
      reason: llmScore.reason || '',
      badges: buildBadges(finalScore, llmScore, cand.timeDecay, cand.isWhitelisted, p.warnings[0]),
      llmScore,
    });
  }

  // 6. Local fallback for missing/degraded entries + preserve input order
  const decisions: FilterDecision[] = [];
  for (const cand of candidates) {
    const existing = decisionByUid.get(cand.item.uid);
    if (existing) {
      decisions.push(existing);
    } else {
      decisions.push(scoreLocally(cand.item, cand.timeDecay, cand.isWhitelisted, now));
    }
  }

  return { decisions, degraded, degradedReason, llmCalls, cacheHits };
}
