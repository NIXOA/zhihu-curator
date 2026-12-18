import type {
  AuthorProfile,
  SyncableSettings,
  SyncSnapshot,
  SeenSyncItem,
  UserInterestProfile,
} from '../../types/settings';

/**
 * 配置与兴趣档案：LWW（Last-Write-Wins），按 updatedAt 取新。
 * 若时间戳相等，优先保留本地（避免无意义抖动）。
 */
export function mergeLww<T extends { updatedAt: number }>(local: T, remote: T | undefined): T {
  if (!remote) return local;
  if (typeof remote.updatedAt !== 'number' || !Number.isFinite(remote.updatedAt)) return local;
  if (remote.updatedAt > local.updatedAt) return remote;
  return local;
}

export function mergeSettings(
  local: SyncableSettings,
  remote: SyncableSettings | undefined,
): SyncableSettings {
  return mergeLww(local, remote);
}

export function mergeProfile(
  local: UserInterestProfile,
  remote: UserInterestProfile | undefined,
): UserInterestProfile {
  return mergeLww(local, remote);
}

function effectiveAuthorTime(a: AuthorProfile): number {
  const deleted = typeof a.deletedAt === 'number' ? a.deletedAt : 0;
  const updated = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
  return Math.max(deleted, updated);
}

function isTombstone(a: AuthorProfile): boolean {
  return typeof a.deletedAt === 'number' && a.deletedAt > 0;
}

/**
 * 作者记录按 authorId 字段级合并：
 * - 以 max(updatedAt, deletedAt) 作为有效时间，较新者胜出；
 * - 时间相等时墓碑（软删除）优先，防止旧设备把已解封作者“复活”；
 * - adStrikeCount 取两者较大值（除非较新记录已显式清零，例如解封时清零的墓碑）
 *   —— 为满足“带货计数取较大值”，在未删除记录间始终取 max；墓碑记录保留 0。
 */
export function mergeAuthorProfile(local: AuthorProfile, remote: AuthorProfile): AuthorProfile {
  const lTime = effectiveAuthorTime(local);
  const rTime = effectiveAuthorTime(remote);

  let winner: AuthorProfile;
  if (rTime > lTime) {
    winner = remote;
  } else if (lTime > rTime) {
    winner = local;
  } else {
    // Tie: tombstone wins; otherwise local wins
    const lTomb = isTombstone(local);
    const rTomb = isTombstone(remote);
    if (rTomb && !lTomb) winner = remote;
    else if (lTomb && !rTomb) winner = local;
    else winner = local;
  }

  const merged: AuthorProfile = { ...winner };
  if (isTombstone(winner)) {
    merged.adStrikeCount = 0;
  } else {
    merged.adStrikeCount = Math.max(
      local.adStrikeCount || 0,
      remote.adStrikeCount || 0,
    );
    // If the other side has a newer non-deleted record? winner is newer anyway.
  }
  // Preserve informative fields if winner lacks them
  if (!merged.urlToken) merged.urlToken = local.urlToken || remote.urlToken || '';
  if (!merged.name) merged.name = local.name || remote.name || '';
  if (!merged.headline) merged.headline = local.headline || remote.headline || '';
  return merged;
}

export function mergeAuthors(
  local: AuthorProfile[],
  remote: AuthorProfile[] | undefined,
): AuthorProfile[] {
  const map = new Map<string, AuthorProfile>();
  for (const a of local) {
    if (!a || !a.authorId) continue;
    map.set(a.authorId, { ...a });
  }
  for (const r of remote || []) {
    if (!r || !r.authorId) continue;
    const existing = map.get(r.authorId);
    if (!existing) {
      map.set(r.authorId, { ...r });
    } else {
      map.set(r.authorId, mergeAuthorProfile(existing, r));
    }
  }
  return Array.from(map.values());
}

/**
 * 已读集合并集：
 * - 同一 uid 取较大 seenAt；
 * - 清理超过 maxAgeDays（默认 7 天）的旧项。
 */
export function mergeSeenItems(
  local: SeenSyncItem[],
  remote: SeenSyncItem[] | undefined,
  now: number = Date.now(),
  maxAgeDays: number = 7,
): SeenSyncItem[] {
  const map = new Map<string, number>();
  const cutoff = now - maxAgeDays * 86400 * 1000;
  const add = (item: SeenSyncItem) => {
    if (!item || typeof item.uid !== 'string' || !item.uid) return;
    const seenAt = typeof item.seenAt === 'number' && Number.isFinite(item.seenAt) ? item.seenAt : now;
    if (seenAt < cutoff) return;
    const prev = map.get(item.uid);
    if (prev === undefined || seenAt > prev) map.set(item.uid, seenAt);
  };
  for (const i of local || []) add(i);
  for (const i of remote || []) add(i);
  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([uid, seenAt]) => ({ uid, seenAt }));
}

export function mergeSnapshots(
  local: SyncSnapshot,
  remote: SyncSnapshot | null | undefined,
  now: number = Date.now(),
): SyncSnapshot {
  if (!remote) {
    return {
      version: 1,
      settings: local.settings,
      profile: local.profile,
      authors: local.authors,
      seenItems: mergeSeenItems(local.seenItems, [], now),
      exportedAt: now,
    };
  }
  return {
    version: 1,
    settings: mergeSettings(local.settings, remote.settings),
    profile: mergeProfile(local.profile, remote.profile),
    authors: mergeAuthors(local.authors, remote.authors),
    seenItems: mergeSeenItems(local.seenItems, remote.seenItems, now),
    exportedAt: now,
  };
}

/** 输出给远端的最小作者记录（去掉空字段） */
export function compactAuthorForSync(a: AuthorProfile): AuthorProfile {
  return {
    authorId: a.authorId,
    urlToken: a.urlToken || '',
    name: a.name || '',
    headline: a.headline || '',
    status: a.status,
    adStrikeCount: a.adStrikeCount || 0,
    createdAt: a.createdAt || 0,
    updatedAt: a.updatedAt || 0,
    ...(typeof a.deletedAt === 'number' && a.deletedAt > 0 ? { deletedAt: a.deletedAt } : {}),
  };
}
