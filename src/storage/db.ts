import Dexie, { type Table } from 'dexie';
import type { AiMarkedRecord, FilteredLog, LlmItemScore } from '../types/feed';
import type { AuthorProfile, AuthorStatus } from '../types/settings';

export interface SeenItem {
  uid: string;
  seenAt: number;
}

export interface LlmCacheEntry {
  cacheKey: string;
  uid: string;
  updatedTime: number;
  profileVersion: number;
  score: LlmItemScore;
  cachedAt: number;
}

export type BehaviorEventType =
  | 'vote_up'
  | 'favorite'
  | 'follow_author'
  | 'expand_full'
  | 'long_dwell'
  | 'quick_skip'
  | 'block_author'
  | 'mark_ad_outdated'
  | 'mark_ai'
  | 'unmark_ai'
  | 'false_positive_release'
  | 'feedback_revision';

export interface BehaviorEvent {
  id?: number;
  uid?: string;
  authorId?: string;
  type: BehaviorEventType | string;
  dwellMs?: number;
  detail?: string;
  createdAt: number;
}

export interface UserProfileRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}

export class ZhihuCuratorDB extends Dexie {
  seen_items!: Table<SeenItem, string>;
  filtered_logs!: Table<FilteredLog, string>;
  llm_cache!: Table<LlmCacheEntry, string>;
  author_profiles!: Table<AuthorProfile, string>;
  ai_marked_items!: Table<AiMarkedRecord, string>;
  behavior_events!: Table<BehaviorEvent, number>;
  user_profile!: Table<UserProfileRecord, string>;

  constructor() {
    super('ZhihuCuratorDB');
    this.version(1).stores({
      seen_items: '&uid, seenAt',
      filtered_logs: '&uid, category, filteredAt',
      llm_cache: '&cacheKey, cachedAt',
      author_profiles: '&authorId, urlToken, status, adStrikeCount, updatedAt',
      behavior_events: '++id, uid, authorId, type, createdAt',
      user_profile: '&key',
    });
    this.version(2)
      .stores({
        seen_items: '&uid, seenAt',
        filtered_logs: '&uid, category, filteredAt',
        llm_cache: '&cacheKey, cachedAt',
        author_profiles: '&authorId, urlToken, status, adStrikeCount, aiStrikeCount, updatedAt',
        ai_marked_items: '&uid, authorId, source, markedAt, updatedAt',
        behavior_events: '++id, uid, authorId, type, createdAt',
        user_profile: '&key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('author_profiles')
          .toCollection()
          .modify((author: any) => {
            if (typeof author.aiStrikeCount !== 'number') {
              author.aiStrikeCount = 0;
            }
          });
      });
  }

  async markSeen(items: SeenItem[]): Promise<void> {
    if (!items.length) return;
    await this.seen_items.bulkPut(items);
  }

  async getSeenUids(uids: string[], sinceMs: number): Promise<Set<string>> {
    if (!uids.length) return new Set();
    const rows = await this.seen_items.bulkGet(uids);
    const out = new Set<string>();
    for (const row of rows) {
      if (row && row.seenAt >= sinceMs) out.add(row.uid);
    }
    return out;
  }

  async getSeenItemsSince(sinceMs: number): Promise<SeenItem[]> {
    const rows = await this.seen_items.where('seenAt').aboveOrEqual(sinceMs).toArray();
    return rows;
  }

  async addFilteredLog(log: FilteredLog): Promise<void> {
    await this.filtered_logs.put(log);
  }

  async getFilteredLogs(limit = 200): Promise<FilteredLog[]> {
    const rows = await this.filtered_logs.orderBy('filteredAt').reverse().limit(limit).toArray();
    return rows;
  }

  async removeFilteredLog(uid: string): Promise<FilteredLog | undefined> {
    const row = await this.filtered_logs.get(uid);
    if (row) await this.filtered_logs.delete(uid);
    return row;
  }

  async getAuthor(authorId: string): Promise<AuthorProfile | undefined> {
    return this.author_profiles.get(authorId);
  }

  async getAuthors(authorIds: string[]): Promise<AuthorProfile[]> {
    if (!authorIds.length) return [];
    const rows = await this.author_profiles.bulkGet(authorIds);
    return rows.filter((r): r is AuthorProfile => Boolean(r));
  }

  async putAuthor(profile: AuthorProfile): Promise<void> {
    await this.author_profiles.put(profile);
  }

  async listAuthors(opts?: { statuses?: AuthorStatus[]; search?: string }): Promise<AuthorProfile[]> {
    let rows = await this.author_profiles.toArray();
    if (opts?.statuses?.length) {
      const set = new Set(opts.statuses);
      rows = rows.filter((r) => set.has(r.status));
    }
    if (opts?.search) {
      const q = opts.search.toLowerCase();
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.urlToken.toLowerCase().includes(q) ||
          r.authorId.toLowerCase().includes(q),
      );
    }
    rows.sort((a, b) => {
      const rank = (s: AuthorStatus) =>
        s === 'auto_banned' ? 0 : s === 'auto_banned_ai' ? 1 : s === 'blacklist' ? 2 : s === 'whitelist' ? 3 : 4;
      const d = rank(a.status) - rank(b.status);
      if (d !== 0) return d;
      return b.updatedAt - a.updatedAt;
    });
    return rows;
  }

  async listAllAuthors(): Promise<AuthorProfile[]> {
    return this.author_profiles.toArray();
  }

  async bulkPutAuthors(profiles: AuthorProfile[]): Promise<void> {
    if (!profiles.length) return;
    await this.author_profiles.bulkPut(profiles);
  }

  async getAiMarked(uid: string): Promise<AiMarkedRecord | undefined> {
    return this.ai_marked_items.get(uid);
  }

  async getAiMarkedMap(uids: string[]): Promise<Map<string, AiMarkedRecord>> {
    const out = new Map<string, AiMarkedRecord>();
    if (!uids.length) return out;
    const rows = await this.ai_marked_items.bulkGet(uids);
    for (const r of rows) {
      if (r && !(typeof r.deletedAt === 'number' && r.deletedAt > 0)) {
        out.set(r.uid, r);
      }
    }
    return out;
  }

  async putAiMarked(record: AiMarkedRecord): Promise<void> {
    await this.ai_marked_items.put(record);
  }

  async listActiveAiMarked(limit = 500): Promise<AiMarkedRecord[]> {
    const rows = await this.ai_marked_items.orderBy('markedAt').reverse().limit(limit).toArray();
    return rows.filter((r) => !(typeof r.deletedAt === 'number' && r.deletedAt > 0));
  }

  async listAllAiMarked(): Promise<AiMarkedRecord[]> {
    return this.ai_marked_items.toArray();
  }

  async bulkPutAiMarked(records: AiMarkedRecord[]): Promise<void> {
    if (!records.length) return;
    await this.ai_marked_items.bulkPut(records);
  }

  async getLlmCache(cacheKey: string): Promise<LlmCacheEntry | undefined> {
    return this.llm_cache.get(cacheKey);
  }

  async putLlmCache(entry: LlmCacheEntry): Promise<void> {
    await this.llm_cache.put(entry);
  }

  async addBehaviorEvent(event: BehaviorEvent): Promise<number> {
    return this.behavior_events.add(event);
  }

  async getRecentBehaviorEvents(limit = 100): Promise<BehaviorEvent[]> {
    const rows = await this.behavior_events.orderBy('createdAt').reverse().limit(limit).toArray();
    return rows;
  }

  async getUserProfileValue<T>(key: string): Promise<T | undefined> {
    const row = await this.user_profile.get(key);
    return row?.value as T | undefined;
  }

  async setUserProfileValue(key: string, value: unknown, now: number = Date.now()): Promise<void> {
    await this.user_profile.put({ key, value, updatedAt: now });
  }

  /** 定期清理：已读 30 天、回收站保留 500 条、LLM 缓存 14 天、行为日志保留 1000 条 */
  async cleanupOldData(now: number = Date.now()): Promise<{
    seen: number;
    logs: number;
    cache: number;
    behavior: number;
  }> {
    const thirtyDaysAgo = now - 30 * 86400 * 1000;
    const fourteenDaysAgo = now - 14 * 86400 * 1000;
    const result = { seen: 0, logs: 0, cache: 0, behavior: 0 };

    result.seen = await this.seen_items.where('seenAt').below(thirtyDaysAgo).delete();

    const logCount = await this.filtered_logs.count();
    if (logCount > 500) {
      const rows = await this.filtered_logs.orderBy('filteredAt').reverse().limit(logCount).toArray();
      const stale = rows.slice(500).map((r) => r.uid);
      await this.filtered_logs.bulkDelete(stale);
      result.logs = stale.length;
    }

    result.cache = await this.llm_cache.where('cachedAt').below(fourteenDaysAgo).delete();

    const behaviorCount = await this.behavior_events.count();
    if (behaviorCount > 1000) {
      const rows = await this.behavior_events.orderBy('createdAt').reverse().limit(behaviorCount).toArray();
      const staleIds = rows.slice(1000).map((r) => r.id).filter((id): id is number => id !== undefined);
      await this.behavior_events.bulkDelete(staleIds);
      result.behavior = staleIds.length;
    }

    return result;
  }
}

let dbInstance: ZhihuCuratorDB | null = null;

/** Lazy singleton so unit tests can import db-adjacent modules without IndexedDB. */
export function getDb(): ZhihuCuratorDB {
  if (!dbInstance) {
    dbInstance = new ZhihuCuratorDB();
  }
  return dbInstance;
}

export async function ensureDbReady(): Promise<ZhihuCuratorDB> {
  const db = getDb();
  if (!db.isOpen()) {
    await db.open();
  }
  return db;
}
