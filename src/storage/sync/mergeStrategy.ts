import type { AiMarkedRecord } from '../../types/feed';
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
    merged.aiStrikeCount = 0;
  } else {
    merged.adStrikeCount = Math.max(
      local.adStrikeCount || 0,
      remote.adStrikeCount || 0,
    );
    merged.aiStrikeCount = Math.max(
      local.aiStrikeCount || 0,
      remote.aiStrikeCount || 0,
    );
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

/**
 * AI 回答标记记录按 uid 合并：
 * - 以 max(updatedAt, deletedAt, markedAt) 作为有效时间，较新者胜出；
 * - 时间相等时墓碑（软删除撤销）优先，防止旧设备复活已撤销的 AI 标记。
 */
export function mergeAiMarkedItems(
  local: AiMarkedRecord[] | undefined,
  remote: AiMarkedRecord[] | undefined,
): AiMarkedRecord[] {
  const effectiveTime = (r: AiMarkedRecord): number =>
    Math.max(
      typeof r.deletedAt === 'number' ? r.deletedAt : 0,
      typeof r.updatedAt === 'number' ? r.updatedAt : 0,
      typeof r.markedAt === 'number' ? r.markedAt : 0,
    );
  const isDeleted = (r: AiMarkedRecord): boolean =>
    typeof r.deletedAt === 'number' && r.deletedAt > 0;

  const map = new Map<string, AiMarkedRecord>();
  const upsert = (rec: AiMarkedRecord) => {
    if (!rec || !rec.uid) return;
    const prev = map.get(rec.uid);
    if (!prev) {
      map.set(rec.uid, { ...rec });
      return;
    }
    const pTime = effectiveTime(prev);
    const rTime = effectiveTime(rec);
    let winner: AiMarkedRecord;
    if (rTime > pTime) winner = rec;
    else if (pTime > rTime) winner = prev;
    else if (isDeleted(rec) && !isDeleted(prev)) winner = rec;
    else winner = prev;
    map.set(rec.uid, {
      ...winner,
      title: winner.title || prev.title || rec.title || '',
      url: winner.url || prev.url || rec.url || '',
      authorId: winner.authorId || prev.authorId || rec.authorId || '',
      authorName: winner.authorName || prev.authorName || rec.authorName || '',
      authorUrlToken: winner.authorUrlToken || prev.authorUrlToken || rec.authorUrlToken || '',
    });
  };

  for (const r of local || []) upsert(r);
  for (const r of remote || []) upsert(r);
  return Array.from(map.values()).sort((a, b) => (b.updatedAt || b.markedAt) - (a.updatedAt || a.markedAt));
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
      aiMarkedItems: mergeAiMarkedItems(local.aiMarkedItems, []),
      exportedAt: now,
    };
  }
  return {
    version: 1,
    settings: mergeSettings(local.settings, remote.settings),
    profile: mergeProfile(local.profile, remote.profile),
    authors: mergeAuthors(local.authors, remote.authors),
    seenItems: mergeSeenItems(local.seenItems, remote.seenItems, now),
    aiMarkedItems: mergeAiMarkedItems(local.aiMarkedItems, remote.aiMarkedItems),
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
    aiStrikeCount: a.aiStrikeCount || 0,
    createdAt: a.createdAt || 0,
    updatedAt: a.updatedAt || 0,
    ...(typeof a.deletedAt === 'number' && a.deletedAt > 0 ? { deletedAt: a.deletedAt } : {}),
  };
}
