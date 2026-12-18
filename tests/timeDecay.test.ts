import { describe, expect, it } from 'vitest';
import { evaluateTimeDecay, matchStrongTimeDomain } from '../src/core/filter/timeDecay';
import { runL1HardFilter } from '../src/core/filter/l1HardFilter';
import { createDefaultSettings } from '../src/storage/settingsStore';
import type { FeedItem } from '../src/types/feed';
import { DAY, itemByTargetId, NOW, NOW_SEC } from './helpers';

const rules = (overrides: Partial<ReturnType<typeof createDefaultSettings>['rules']> = {}) => ({
  ...createDefaultSettings(NOW).rules,
  ...overrides,
});

describe('时间衰减与过时教程治理', () => {
  it('2021 年 React 配置教程被判强过时（block 模式拦截）', () => {
    const item = itemByTargetId(6006);
    const res = evaluateTimeDecay(item, rules(), NOW);
    expect(res.strongDomain).toBe(true);
    expect(res.matchedKeyword).toBeTruthy();
    expect(res.createdAgeMonths).toBeGreaterThan(60);
    expect(res.updatedAgeMonths).toBeGreaterThan(24);
    expect(res.hardOutdated).toBe(true);
    expect(res.lightAging).toBe(false);
    expect(res.warnings.some((w) => w.text.includes('2021年更新') && w.text.includes('已过时'))).toBe(true);

    const l1 = runL1HardFilter(item, { rules: rules(), now: NOW });
    expect(l1.decision.passed).toBe(false);
    expect(l1.decision.category).toBe('OUTDATED_TUTORIAL');
  });

  it('“仅警示”模式下强过时内容强降权 40 分并挂红标放行', () => {
    const item = itemByTargetId(6006);
    const res = evaluateTimeDecay(item, rules({ timeDecayAction: 'warn' }), NOW);
    expect(res.hardOutdated).toBe(true);
    expect(res.penalty).toBe(40);
  });

  it('2020 年创建但 2026 年微调续命 -> 触发续命警示而非硬拦截', () => {
    const item = itemByTargetId(7007);
    const res = evaluateTimeDecay(item, rules(), NOW);
    expect(res.strongDomain).toBe(true);
    expect(res.createdAgeMonths).toBeGreaterThan(36);
    expect(res.updatedAgeMonths).toBeLessThanOrEqual(12);
    expect(res.revivedOldPost).toBe(true);
    expect(res.hardOutdated).toBe(false);
    expect(res.lightAging).toBe(false);
    expect(res.penalty).toBe(0);
    expect(res.warnings.some((w) => w.text === '⚠️ 创建于 2020年 · 注意时效')).toBe(true);

    const l1 = runL1HardFilter(item, { rules: rules(), now: NOW });
    expect(l1.decision.passed).toBe(true);
    expect(l1.decision.badges.map((b) => b.text)).toContain('⚠️ 创建于 2020年 · 注意时效');
  });

  it('2019 年常青数学科普被豁免（不命中强时效词典、无衰减）', () => {
    const item = itemByTargetId(8008);
    expect(matchStrongTimeDomain(item)).toBeNull();
    const res = evaluateTimeDecay(item, rules(), NOW);
    expect(res.strongDomain).toBe(false);
    expect(res.hardOutdated).toBe(false);
    expect(res.lightAging).toBe(false);
    expect(res.revivedOldPost).toBe(false);
    expect(res.penalty).toBe(0);
    expect(res.warnings).toEqual([]);
    expect(res.createdAgeMonths).toBeGreaterThan(60);
  });

  it('轻度老化区间（12 < 更新月数 <= 24）：扣 8~15 分并挂“可能过时”角标', () => {
    const base = itemByTargetId(1001);
    const updated = NOW_SEC - Math.round(18 * 30 * DAY);
    const lightItem: FeedItem = {
      ...base,
      uid: 'answer_light_aging',
      title: 'React 19 状态管理配置教程',
      timestamps: { createdTime: updated - 30 * DAY, updatedTime: updated },
    };
    const res = evaluateTimeDecay(lightItem, rules(), NOW);
    expect(res.strongDomain).toBe(true);
    expect(res.lightAging).toBe(true);
    expect(res.hardOutdated).toBe(false);
    expect(res.penalty).toBeGreaterThanOrEqual(8);
    expect(res.penalty).toBeLessThanOrEqual(15);
    const expectedYear = new Date(updated * 1000).getFullYear();
    expect(res.warnings.some((w) => w.text === `⚠️ ${expectedYear}年更新 · 可能过时`)).toBe(true);
  });

  it('容忍月数可配置（12 个月将 18 个月内容直接判定强过时）', () => {
    const base = itemByTargetId(1001);
    const updated = NOW_SEC - Math.round(18 * 30 * DAY);
    const item: FeedItem = {
      ...base,
      uid: 'answer_threshold',
      title: 'Python 环境配置教程',
      timestamps: { createdTime: updated - 30 * DAY, updatedTime: updated },
    };
    const res = evaluateTimeDecay(item, rules({ timeDecayMonths: 12 }), NOW);
    expect(res.hardOutdated).toBe(true);
    expect(res.lightAging).toBe(false);
  });

  it('缺少时间戳时不进行时间衰减惩罚', () => {
    const base = itemByTargetId(1001);
    const item: FeedItem = {
      ...base,
      uid: 'answer_no_time',
      title: 'Docker 部署教程',
      timestamps: { createdTime: 0, updatedTime: 0 },
    };
    const res = evaluateTimeDecay(item, rules(), NOW);
    expect(res.strongDomain).toBe(true);
    expect(res.hardOutdated).toBe(false);
    expect(res.lightAging).toBe(false);
    expect(res.revivedOldPost).toBe(false);
    expect(res.penalty).toBe(0);
    expect(res.warnings).toEqual([]);
  });

  it('强时效词典区分英文词边界与中文关键词', () => {
    expect(matchStrongTimeDomain({ title: 'React 19 新特性详解', plainText: '' })).toBe('React');
    expect(matchStrongTimeDomain({ title: 'A guide to reactive programming', plainText: '' })).toBeNull();
    expect(matchStrongTimeDomain({ title: '线性代数中矩阵乘法的几何意义', plainText: '线性变换与面积缩放' })).toBeNull();
    expect(matchStrongTimeDomain({ title: '某国留学政策变化解读', plainText: '' })).toBe('留学');
  });
});
