import { describe, expect, it } from 'vitest';
import { runL1HardFilter } from '../src/core/filter/l1HardFilter';
import { createDefaultSettings } from '../src/storage/settingsStore';
import type { FeedItem } from '../src/types/feed';
import { itemByTargetId, NOW } from './helpers';

const defaultRules = () => createDefaultSettings(NOW).rules;

describe('L1 极速硬过滤引擎', () => {
  it('原生广告 feed_advert -> AD_EXPLICIT', () => {
    const res = runL1HardFilter(itemByTargetId(3003), { rules: defaultRules(), now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.stage).toBe('L1_HARD');
    expect(res.decision.category).toBe('AD_EXPLICIT');
    expect(res.decision.reason).toContain('广告');
  });

  it('文末 MCN 好物卡片 HTML -> AD_COMMERCE_CARD（即使仅扫描 rawHtml）', () => {
    const item = itemByTargetId(4004);
    const res = runL1HardFilter(item, { rules: defaultRules(), now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('AD_COMMERCE_CARD');
    expect(res.decision.reason).toContain('MCN');

    // 即便 flags 被清空，仍会基于完整 rawHtml 直接扫描命中
    const forged: FeedItem = {
      ...item,
      flags: { isAd: false, isPaidOrYanxuan: false, hasMcnCard: false, hasCommerceLink: false },
    };
    const res2 = runL1HardFilter(forged, { rules: defaultRules(), now: NOW });
    expect(res2.decision.passed).toBe(false);
    expect(res2.decision.category).toBe('AD_COMMERCE_CARD');
  });

  it('电商/卖课外链 -> AD_COMMERCE_CARD', () => {
    const base = itemByTargetId(1001);
    const withLink: FeedItem = {
      ...base,
      uid: 'answer_link',
      rawHtml: '<p>点击这里购买</p><a href="https://s.click.taobao.com/xyz">淘宝</a>',
      plainText: '点击这里购买 s.click.taobao.com/xyz',
      flags: { ...base.flags, hasCommerceLink: false },
    };
    const res = runL1HardFilter(withLink, { rules: defaultRules(), now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('AD_COMMERCE_CARD');
    expect(res.decision.reason).toContain('电商');

    const edu: FeedItem = {
      ...base,
      uid: 'answer_edu',
      rawHtml: '<p>欢迎报名知学堂课程</p>',
      plainText: '欢迎报名知学堂课程',
      flags: { ...base.flags, hasCommerceLink: false },
    };
    expect(runL1HardFilter(edu, { rules: defaultRules(), now: NOW }).decision.category).toBe('AD_COMMERCE_CARD');
  });

  it('盐选 / 付费故事 -> YANXUAN_PAID', () => {
    const res = runL1HardFilter(itemByTargetId(5005), { rules: defaultRules(), now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('YANXUAN_PAID');
  });

  it('文末引流话术正则 -> AD_STEALTH', () => {
    const res = runL1HardFilter(itemByTargetId(12012), { rules: defaultRules(), now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('AD_STEALTH');
    expect(res.decision.reason).toContain('引流');
  });

  it('正常技术长文零误杀；常青数学回答零误杀', () => {
    const answer = runL1HardFilter(itemByTargetId(1001), { rules: defaultRules(), now: NOW });
    expect(answer.decision.passed).toBe(true);
    expect(answer.decision.badges).toEqual([]);

    const article = runL1HardFilter(itemByTargetId(2002), { rules: defaultRules(), now: NOW });
    expect(article.decision.passed).toBe(true);

    const math = runL1HardFilter(itemByTargetId(8008), { rules: defaultRules(), now: NOW });
    expect(math.decision.passed).toBe(true);
    expect(math.decision.badges).toEqual([]);
  });

  it('视频卡片默认放行，开启 blockVideos 后拦截', () => {
    const zvideo = itemByTargetId(9009);
    expect(runL1HardFilter(zvideo, { rules: defaultRules(), now: NOW }).decision.passed).toBe(true);
    const rules = { ...defaultRules(), blockVideos: true };
    const res = runL1HardFilter(zvideo, { rules, now: NOW });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('LOW_QUALITY');
  });

  it('黑名单 / Auto-Ban 作者拦截，关闭 Auto-Ban 开关时放行自动拉黑作者', () => {
    const item = itemByTargetId(1001);
    const blacklisted = runL1HardFilter(item, {
      rules: defaultRules(),
      authorStatuses: { author_zhang: 'blacklist' },
      now: NOW,
    });
    expect(blacklisted.decision.passed).toBe(false);
    expect(blacklisted.decision.category).toBe('BLACKLIST_AUTHOR');

    const autoBanned = runL1HardFilter(item, {
      rules: defaultRules(),
      authorStatuses: new Map([['author_zhang', 'auto_banned']]),
      now: NOW,
    });
    expect(autoBanned.decision.passed).toBe(false);
    expect(autoBanned.decision.category).toBe('BLACKLIST_AUTHOR');

    const autoBanDisabled = runL1HardFilter(item, {
      rules: { ...defaultRules(), enableAutoBan: false },
      authorStatuses: new Map([['author_zhang', 'auto_banned']]),
      now: NOW,
    });
    expect(autoBanDisabled.decision.passed).toBe(true);
  });

  it('自定义关键词（普通 / 正则 / 禁用 / 非法正则容错）', () => {
    const item = itemByTargetId(1001);
    const withKeyword = (pattern: string, isRegex = false, enabled = true) => ({
      ...defaultRules(),
      customKeywords: [{ id: 'k1', pattern, isRegex, enabled }],
    });

    const plain = runL1HardFilter(item, { rules: withKeyword('raft'), now: NOW });
    expect(plain.decision.passed).toBe(false);
    expect(plain.decision.category).toBe('BLACKLIST_KEYWORD');
    expect(plain.decision.reason).toContain('raft');

    const regex = runL1HardFilter(item, { rules: withKeyword('Paxos|Raft\\s+将', true), now: NOW });
    expect(regex.decision.passed).toBe(false);
    expect(regex.decision.category).toBe('BLACKLIST_KEYWORD');

    const disabled = runL1HardFilter(item, { rules: withKeyword('raft', false, false), now: NOW });
    expect(disabled.decision.passed).toBe(true);

    const invalidRegex = runL1HardFilter(item, { rules: withKeyword('[unclosed', true), now: NOW });
    expect(invalidRegex.decision.passed).toBe(true);
  });

  it('近期已读去重 -> DUPLICATE_SEEN', () => {
    const item = itemByTargetId(1001);
    const res = runL1HardFilter(item, {
      rules: defaultRules(),
      seenUids: new Set(['answer_1001']),
      now: NOW,
    });
    expect(res.decision.passed).toBe(false);
    expect(res.decision.category).toBe('DUPLICATE_SEEN');
  });

  it('规则开关关闭后不再拦截对应类别', () => {
    const ad = itemByTargetId(3003);
    const rules = {
      ...defaultRules(),
      blockExplicitAds: false,
      blockCommerceCards: false,
      blockStealthKeywords: false,
    };
    const res = runL1HardFilter(ad, { rules, now: NOW });
    expect(res.decision.passed).toBe(true);
  });

  it('2021 旧教程在默认 block 动作下 -> OUTDATED_TUTORIAL；警示模式下放行并挂载角标', () => {
    const item = itemByTargetId(6006);
    const blockRes = runL1HardFilter(item, { rules: defaultRules(), now: NOW });
    expect(blockRes.decision.passed).toBe(false);
    expect(blockRes.decision.category).toBe('OUTDATED_TUTORIAL');

    const warnRules = { ...defaultRules(), timeDecayAction: 'warn' as const };
    const warnRes = runL1HardFilter(item, { rules: warnRules, now: NOW });
    expect(warnRes.decision.passed).toBe(true);
    expect(warnRes.decision.badges.some((b) => b.variant === 'warn_outdated')).toBe(true);
    expect(warnRes.decision.badges.some((b) => b.text.includes('已过时'))).toBe(true);
  });
});
