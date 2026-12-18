import { describe, expect, it } from 'vitest';
import {
  blacklistAuthorProfile,
  ensureAuthorProfile,
  evaluateL2,
  incrementAdStrike,
  isBusinessHeadline,
  unbanAuthorProfile,
  whitelistAuthorProfile,
} from '../src/core/filter/l2AutoBan';
import { createDefaultSettings } from '../src/storage/settingsStore';
import type { AuthorProfile } from '../src/types/settings';
import { itemByTargetId, NOW } from './helpers';

const rules = (threshold = 2, enableAutoBan = true) => ({
  ...createDefaultSettings(NOW).rules,
  autoBanThreshold: threshold,
  enableAutoBan,
});

function makeProfile(overrides: Partial<AuthorProfile> = {}): AuthorProfile {
  return {
    authorId: 'author_x',
    urlToken: 'x',
    name: 'X',
    headline: '',
    status: 'normal',
    adStrikeCount: 0,
    createdAt: NOW - 1000,
    updatedAt: NOW - 1000,
    deletedAt: null,
    ...overrides,
  };
}

describe('L2 Auto-Ban 营销号连坐', () => {
  it('商务导流简介正则识别', () => {
    expect(isBusinessHeadline('商务合作请私信')).toBe(true);
    expect(isBusinessHeadline('VX: abc123')).toBe(true);
    expect(isBusinessHeadline('接广，微信: hi')).toBe(true);
    expect(isBusinessHeadline('公众号：好物笔记')).toBe(true);
    expect(isBusinessHeadline('好物推荐官')).toBe(true);
    expect(isBusinessHeadline('分布式系统工程师')).toBe(false);
    expect(isBusinessHeadline('')).toBe(false);
    expect(isBusinessHeadline(undefined)).toBe(false);
  });

  it('首次入库建档：普通简介 0 计数，商务导流简介额外 +1', () => {
    const item = itemByTargetId(1001);
    const normal = ensureAuthorProfile(item, undefined, NOW);
    expect(normal.status).toBe('normal');
    expect(normal.adStrikeCount).toBe(0);
    expect(normal.authorId).toBe('author_zhang');

    const bizItem = { ...item, author: { ...item.author, headline: '商务合作 VX：test' } };
    const biz = ensureAuthorProfile(bizItem, undefined, NOW);
    expect(biz.adStrikeCount).toBe(1);
    expect(biz.status).toBe('normal');

    const existing = makeProfile({ adStrikeCount: 4 });
    expect(ensureAuthorProfile(item, existing, NOW)).toBe(existing);
  });

  it('带货命中计数累加，达到阈值且非白名单自动置为 auto_banned', () => {
    let p = makeProfile();
    p = incrementAdStrike(p, rules(2), NOW + 1);
    expect(p.adStrikeCount).toBe(1);
    expect(p.status).toBe('normal');
    p = incrementAdStrike(p, rules(2), NOW + 2);
    expect(p.adStrikeCount).toBe(2);
    expect(p.status).toBe('auto_banned');
    expect(p.updatedAt).toBe(NOW + 2);
  });

  it('阈值可配置：阈值 1 首次命中即拉黑；关闭 Auto-Ban 只计数不拉黑', () => {
    const p1 = incrementAdStrike(makeProfile(), rules(1), NOW);
    expect(p1.status).toBe('auto_banned');
    const p2 = incrementAdStrike(makeProfile({ adStrikeCount: 3 }), rules(2, false), NOW);
    expect(p2.adStrikeCount).toBe(4);
    expect(p2.status).toBe('normal');
  });

  it('白名单永不自动拉黑；手动黑名单保持黑名单', () => {
    const white = makeProfile({ status: 'whitelist' });
    const after = incrementAdStrike(white, rules(1), NOW);
    expect(after.status).toBe('whitelist');
    expect(after.adStrikeCount).toBe(1);

    const black = makeProfile({ status: 'blacklist' });
    const afterBlack = incrementAdStrike(black, rules(1), NOW);
    expect(afterBlack.status).toBe('blacklist');
  });

  it('evaluateL2 按作者状态判定：blacklist / auto_banned 拦截，whitelist 放行并标记加权', () => {
    const item = itemByTargetId(1001);
    const blockedManual = evaluateL2(item, makeProfile({ status: 'blacklist' }), rules(2), NOW);
    expect(blockedManual.passed).toBe(false);
    expect(blockedManual.category).toBe('BLACKLIST_AUTHOR');
    expect(blockedManual.reason).toContain('拉黑');

    const blockedAuto = evaluateL2(item, makeProfile({ status: 'auto_banned' }), rules(2), NOW);
    expect(blockedAuto.passed).toBe(false);
    expect(blockedAuto.autoBanned).toBe(true);
    expect(blockedAuto.reason).toContain('Auto-Ban');

    const white = evaluateL2(item, makeProfile({ status: 'whitelist' }), rules(2), NOW);
    expect(white.passed).toBe(true);
    expect(white.isWhitelisted).toBe(true);
    expect(white.profile.status).toBe('whitelist');
  });

  it('新作者简介命中商务导流：阈值 1 首次入库即拦截；阈值 2 放行并计数 1', () => {
    const base = itemByTargetId(1001);
    const bizItem = { ...base, author: { ...base.author, id: 'author_biz', headline: '接广 VX: biz' } };
    const strict = evaluateL2(bizItem, undefined, rules(1), NOW);
    expect(strict.passed).toBe(false);
    expect(strict.autoBanned).toBe(true);
    expect(strict.profile.status).toBe('auto_banned');
    expect(strict.profile.adStrikeCount).toBe(1);

    const relaxed = evaluateL2(bizItem, undefined, rules(2), NOW);
    expect(relaxed.passed).toBe(true);
    expect(relaxed.profile.adStrikeCount).toBe(1);
    expect(relaxed.profile.status).toBe('normal');
  });

  it('关闭自动连坐开关后，已自动拉黑的作者也放行', () => {
    const item = itemByTargetId(1001);
    const res = evaluateL2(item, makeProfile({ status: 'auto_banned' }), rules(2, false), NOW);
    expect(res.passed).toBe(true);
  });

  it('解封写入软删除墓碑并清零计数；再次命中会清除墓碑重新计数', () => {
    const profile = makeProfile({ status: 'auto_banned', adStrikeCount: 2, updatedAt: NOW - 10 });
    const unbanned = unbanAuthorProfile(profile, NOW);
    expect(unbanned.status).toBe('normal');
    expect(unbanned.adStrikeCount).toBe(0);
    expect(unbanned.deletedAt).toBe(NOW);
    expect(unbanned.updatedAt).toBe(NOW);

    const rev = incrementAdStrike(unbanned, rules(2), NOW + 100);
    expect(rev.deletedAt).toBeNull();
    expect(rev.adStrikeCount).toBe(1);
    expect(rev.status).toBe('normal');
  });

  it('白名单与黑名单状态转换', () => {
    const p = makeProfile();
    expect(whitelistAuthorProfile(p, NOW).status).toBe('whitelist');
    expect(whitelistAuthorProfile({ ...p, deletedAt: NOW }, NOW).deletedAt).toBeNull();
    expect(blacklistAuthorProfile(p, NOW).status).toBe('blacklist');
  });
});
