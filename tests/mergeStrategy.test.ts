import { describe, expect, it } from 'vitest';
import {
  mergeAuthorProfile,
  mergeAuthors,
  mergeProfile,
  mergeSeenItems,
  mergeSettings,
  mergeSnapshots,
} from '../src/storage/sync/mergeStrategy';
import type {
  AuthorProfile,
  SyncableSettings,
  SyncSnapshot,
  UserInterestProfile,
} from '../src/types/settings';
import { createDefaultSettings } from '../src/storage/settingsStore';
import { decryptApiKey, encryptApiKey } from '../src/storage/sync/chromeSyncAdapter';
import { DAY, NOW } from './helpers';

function settingsAt(updatedAt: number, blockVideos: boolean): SyncableSettings {
  const base = createDefaultSettings(updatedAt);
  return {
    rules: { ...base.rules, blockVideos },
    llm: base.llm,
    updatedAt,
  };
}

function author(overrides: Partial<AuthorProfile>): AuthorProfile {
  return {
    authorId: 'a1',
    urlToken: 'a1',
    name: '作者一',
    headline: '',
    status: 'normal',
    adStrikeCount: 0,
    createdAt: NOW - 10000,
    updatedAt: NOW - 10000,
    deletedAt: null,
    ...overrides,
  };
}

describe('多端同步合并策略', () => {
  it('配置 LWW：updatedAt 较新者胜出，相等时保留本地', () => {
    const local = settingsAt(1000, false);
    const remoteNewer = settingsAt(2000, true);
    expect(mergeSettings(local, remoteNewer).rules.blockVideos).toBe(true);
    expect(mergeSettings(local, remoteNewer).updatedAt).toBe(2000);

    const remoteOlder = settingsAt(500, true);
    expect(mergeSettings(local, remoteOlder).rules.blockVideos).toBe(false);
    expect(mergeSettings(local, remoteOlder).updatedAt).toBe(1000);

    const remoteSame = settingsAt(1000, true);
    expect(mergeSettings(local, remoteSame).rules.blockVideos).toBe(false);

    expect(mergeSettings(local, undefined)).toBe(local);
  });

  it('兴趣档案 LWW：按 updatedAt 与 profileVersion 合并', () => {
    const local: UserInterestProfile = { text: '本地档案', profileVersion: 2, updatedAt: 1000 };
    const remoteNewer: UserInterestProfile = { text: '远端新版档案', profileVersion: 3, updatedAt: 2000 };
    const remoteOlder: UserInterestProfile = { text: '远端旧档案', profileVersion: 1, updatedAt: 500 };
    expect(mergeProfile(local, remoteNewer).text).toBe('远端新版档案');
    expect(mergeProfile(local, remoteNewer).profileVersion).toBe(3);
    expect(mergeProfile(local, remoteOlder).text).toBe('本地档案');
  });

  it('作者记录并发修改：较新 updatedAt 胜出，adStrikeCount 取较大值', () => {
    const local = author({ status: 'normal', adStrikeCount: 1, updatedAt: 1000 });
    const remote = author({ status: 'auto_banned', adStrikeCount: 2, updatedAt: 2000, name: '新名字' });
    const merged = mergeAuthorProfile(local, remote);
    expect(merged.status).toBe('auto_banned');
    expect(merged.adStrikeCount).toBe(2);
    expect(merged.name).toBe('新名字');

    // 本地较新但计数小于远端：计数仍取 max
    const localNewer = author({ status: 'normal', adStrikeCount: 1, updatedAt: 3000 });
    const remoteOlder = author({ status: 'normal', adStrikeCount: 4, updatedAt: 1000 });
    const merged2 = mergeAuthorProfile(localNewer, remoteOlder);
    expect(merged2.updatedAt).toBe(3000);
    expect(merged2.adStrikeCount).toBe(4);
  });

  it('解封软删除墓碑防止旧设备复活已解封作者', () => {
    const unbanTombstone = author({
      status: 'normal',
      adStrikeCount: 0,
      updatedAt: 5000,
      deletedAt: 5000,
    });
    const oldDeviceBlacklist = author({
      status: 'blacklist',
      adStrikeCount: 2,
      updatedAt: 4000,
      deletedAt: null,
    });

    const merged = mergeAuthorProfile(unbanTombstone, oldDeviceBlacklist);
    expect(merged.status).toBe('normal');
    expect(merged.deletedAt).toBe(5000);
    expect(merged.adStrikeCount).toBe(0);

    const mergedReverse = mergeAuthorProfile(oldDeviceBlacklist, unbanTombstone);
    expect(mergedReverse.status).toBe('normal');
    expect(mergedReverse.deletedAt).toBe(5000);
  });

  it('时间相等时墓碑优先；更新的拉黑记录可以合法复活作者', () => {
    const tombstone = author({ status: 'normal', updatedAt: 5000, deletedAt: 5000 });
    const tieBlacklist = author({ status: 'blacklist', updatedAt: 5000, deletedAt: null });
    const tie = mergeAuthorProfile(tombstone, tieBlacklist);
    expect(tie.deletedAt).toBe(5000);
    expect(tie.status).toBe('normal');

    const newerReBlacklist = author({ status: 'blacklist', updatedAt: 6000, deletedAt: null });
    const revived = mergeAuthorProfile(tombstone, newerReBlacklist);
    expect(revived.status).toBe('blacklist');
    expect(revived.deletedAt).toBeNull();
    expect(revived.updatedAt).toBe(6000);
  });

  it('作者列表按 authorId 集合合并，新增双方独有记录', () => {
    const local = [author({ authorId: 'a1', updatedAt: 1000 }), author({ authorId: 'a2', updatedAt: 1000 })];
    const remote = [
      author({ authorId: 'a1', status: 'auto_banned', adStrikeCount: 3, updatedAt: 2000 }),
      author({ authorId: 'a3', status: 'whitelist', updatedAt: 1500 }),
    ];
    const merged = mergeAuthors(local, remote);
    expect(merged.map((a) => a.authorId).sort()).toEqual(['a1', 'a2', 'a3']);
    const a1 = merged.find((a) => a.authorId === 'a1')!;
    expect(a1.status).toBe('auto_banned');
    expect(a1.adStrikeCount).toBe(3);
  });

  it('已读集合 Set 并集：同 uid 取较大 seenAt，并清理超过 7 天旧项', () => {
    const local = [
      { uid: 'u1', seenAt: NOW - 2 * DAY * 1000 },
      { uid: 'u2', seenAt: NOW - 1 * DAY * 1000 },
      { uid: 'old_local', seenAt: NOW - 10 * DAY * 1000 },
    ];
    const remote = [
      { uid: 'u1', seenAt: NOW - 1 * DAY * 1000 },
      { uid: 'u3', seenAt: NOW - 3 * DAY * 1000 },
      { uid: 'old_remote', seenAt: NOW - 8 * DAY * 1000 },
    ];
    const merged = mergeSeenItems(local, remote, NOW, 7);
    expect(merged.map((i) => i.uid)).toEqual(['u1', 'u2', 'u3']);
    expect(merged.find((i) => i.uid === 'u1')!.seenAt).toBe(NOW - 1 * DAY * 1000);

    const bounded = mergeSeenItems(local, remote, NOW, 1);
    expect(bounded.map((i) => i.uid)).toEqual(['u1', 'u2']);
  });

  it('AES-GCM 口令加密同步 API Key：可往返解密，错误口令失败', async () => {
    const blob = await encryptApiKey('sk-secret-123456', 'my-strong-passphrase');
    expect(blob.alg).toBe('AES-GCM');
    expect(blob.kdf).toBe('PBKDF2-SHA256');
    expect(blob.iterations).toBe(100000);
    expect(blob.data).not.toContain('sk-secret-123456');
    expect(await decryptApiKey(blob, 'my-strong-passphrase')).toBe('sk-secret-123456');
    await expect(decryptApiKey(blob, 'wrong-passphrase')).rejects.toBeTruthy();
  });

  it('mergeSnapshots 综合合并配置、档案、作者与已读集合', () => {
    const local: SyncSnapshot = {
      version: 1,
      settings: settingsAt(1000, false),
      profile: { text: 'local', profileVersion: 1, updatedAt: 1000 },
      authors: [author({ authorId: 'a1', status: 'blacklist', updatedAt: 1000 })],
      seenItems: [{ uid: 'u1', seenAt: NOW - DAY * 1000 }],
      exportedAt: 1000,
    };
    const remote: SyncSnapshot = {
      version: 1,
      settings: settingsAt(2000, true),
      profile: { text: 'remote', profileVersion: 2, updatedAt: 2000 },
      authors: [author({ authorId: 'a2', status: 'auto_banned', adStrikeCount: 2, updatedAt: 2000 })],
      seenItems: [{ uid: 'u2', seenAt: NOW - DAY * 1000 }],
      exportedAt: 2000,
    };
    const merged = mergeSnapshots(local, remote, NOW);
    expect(merged.settings.updatedAt).toBe(2000);
    expect(merged.settings.rules.blockVideos).toBe(true);
    expect(merged.profile.text).toBe('remote');
    expect(merged.authors.map((a) => a.authorId).sort()).toEqual(['a1', 'a2']);
    expect(merged.seenItems.map((s) => s.uid).sort()).toEqual(['u1', 'u2']);
    expect(merged.exportedAt).toBe(NOW);

    const withNull = mergeSnapshots(local, null, NOW);
    expect(withNull.profile.text).toBe('local');
    expect(withNull.authors).toHaveLength(1);
  });
});
