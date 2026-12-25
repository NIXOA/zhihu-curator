import type {
  AuthorProfile,
  Settings,
  SyncSnapshot,
  SyncableSettings,
} from '../../types/settings';
import type { SyncNowResponse, SyncStatus } from '../../types/messages';
import { ensureDbReady } from '../db';
import {
  extractSyncableSettings,
  getSecrets,
  getSettings,
  getSyncMeta,
  replaceSettings,
  setSyncMeta,
} from '../settingsStore';
import {
  getSyncQuota,
  pullRemoteSync,
  pushToChromeSync,
  type ChromeSyncRemote,
} from './chromeSyncAdapter';
import {
  compactAuthorForSync,
  mergeSettings,
  mergeProfile,
  mergeAuthors,
  mergeSeenItems,
  mergeSnapshots,
} from './mergeStrategy';
import { WebDavProvider, type CloudSyncProvider, type WebDavRuntimeConfig } from './webdavProvider';
import { GistProvider, type GistRuntimeConfig } from './gistProvider';

const SEEN_SYNC_DAYS = 7;
const PUSH_DEBOUNCE_MS = 30_000;
export const SYNC_PUSH_ALARM = 'zc-sync-push';
export const SYNC_PERIODIC_ALARM = 'zc-periodic-sync';

let syncing = false;

function remotePartsToSnapshot(remote: ChromeSyncRemote): SyncSnapshot | null {
  if (!remote.settings && !remote.profile && !remote.authors && !remote.aiMarkedItems) return null;
  const now = Date.now();
  return {
    version: 1,
    settings:
      remote.settings ||
      ({
        rules: {} as SyncableSettings['rules'],
        llm: {} as SyncableSettings['llm'],
        updatedAt: 0,
      } as SyncableSettings),
    profile: remote.profile || { text: '', profileVersion: 0, updatedAt: 0 },
    authors: remote.authors || [],
    seenItems: [],
    aiMarkedItems: remote.aiMarkedItems || [],
    exportedAt: now,
  };
}

export async function buildLocalSnapshot(now: number = Date.now()): Promise<SyncSnapshot> {
  const db = await ensureDbReady();
  const settings = await getSettings(now);
  const authors = await db.listAllAuthors();
  const seen = await db.getSeenItemsSince(now - SEEN_SYNC_DAYS * 86400 * 1000);
  const aiMarkedItems = await db.listAllAiMarked();
  return {
    version: 1,
    settings: extractSyncableSettings(settings),
    profile: settings.profile,
    authors: authors.map(compactAuthorForSync),
    seenItems: seen.map((s) => ({ uid: s.uid, seenAt: s.seenAt })),
    aiMarkedItems,
    exportedAt: now,
  };
}

/** 将合并后的快照写回本机（不改变云端可见的 updatedAt，避免无限 LWW 抖动） */
export async function applySnapshotLocally(snapshot: SyncSnapshot): Promise<void> {
  const db = await ensureDbReady();
  const current = await getSettings();
  const nextSettings: Settings = {
    ...current,
    rules: snapshot.settings.rules && Object.keys(snapshot.settings.rules).length > 0 ? snapshot.settings.rules : current.rules,
    llm:
      snapshot.settings.llm && Object.keys(snapshot.settings.llm).length > 0
        ? snapshot.settings.llm
        : current.llm,
    profile: snapshot.profile && typeof snapshot.profile.text === 'string' ? snapshot.profile : current.profile,
    updatedAt: snapshot.settings.updatedAt || current.updatedAt,
  };
  await replaceSettings(nextSettings);
  if (snapshot.authors.length > 0) {
    await db.bulkPutAuthors(snapshot.authors);
  }
  if (snapshot.seenItems.length > 0) {
    await db.markSeen(snapshot.seenItems);
  }
  if (snapshot.aiMarkedItems && snapshot.aiMarkedItems.length > 0) {
    await db.bulkPutAiMarked(snapshot.aiMarkedItems);
  }
}

export function resolveByosProvider(settings: Settings): CloudSyncProvider | null {
  const provider = settings.sync.byos.provider;
  if (provider === 'webdav') return new WebDavProvider();
  if (provider === 'gist') {
    return new GistProvider(async (gistId) => {
      const cur = await getSettings();
      const next: Settings = {
        ...cur,
        sync: {
          ...cur.sync,
          byos: { ...cur.sync.byos, gist: { ...cur.sync.byos.gist, gistId } },
        },
        updatedAt: cur.updatedAt,
      };
      await replaceSettings(next);
    });
  }
  return null;
}

function byosConfig(settings: Settings, secrets: Awaited<ReturnType<typeof getSecrets>>): unknown {
  const { byos } = settings.sync;
  if (byos.provider === 'webdav') {
    const cfg: WebDavRuntimeConfig = { ...byos.webdav, password: secrets.webdavPassword || '' };
    return cfg;
  }
  if (byos.provider === 'gist') {
    const cfg: GistRuntimeConfig = { ...byos.gist, token: secrets.gistToken || '' };
    return cfg;
  }
  return null;
}

export async function testByosConnection(
  settings: Settings,
  secrets: Awaited<ReturnType<typeof getSecrets>>,
): Promise<{ ok: boolean; message: string }> {
  const provider = resolveByosProvider(settings);
  if (!provider) return { ok: false, message: '未选择云端同步服务' };
  return provider.testConnection(byosConfig(settings, secrets));
}

export interface SyncNowOptions {
  manual?: boolean;
  pullOnly?: boolean;
  pushOnly?: boolean;
}

let lastErrorMemo: string | undefined;

export async function syncNow(opts: SyncNowOptions = {}): Promise<SyncNowResponse> {
  if (syncing) {
    return { ok: false, error: '同步正在进行中，请稍候', status: await getSyncStatus() };
  }
  syncing = true;
  const now = Date.now();
  try {
    const settings = await getSettings(now);
    const secrets = await getSecrets();
    const chromeEnabled = settings.sync.chromeSyncEnabled;
    const byosProvider = resolveByosProvider(settings);
    const byosWanted =
      byosProvider !== null && (opts.manual || opts.pullOnly || opts.pushOnly || settings.sync.byos.autoSync);

    let localSnapshot = await buildLocalSnapshot(now);
    let pulledCount = 0;
    const errors: string[] = [];

    // --- Pull & merge: Chrome Sync ---
    if (chromeEnabled && !opts.pushOnly) {
      try {
        const remote = await pullRemoteSync();
        const remoteSnapshot = remotePartsToSnapshot(remote);
        if (remoteSnapshot) {
          const merged = mergeSnapshots(localSnapshot, remoteSnapshot, now);
          localSnapshot = merged;
          pulledCount += 1;
        }
      } catch (e) {
        errors.push(`Chrome Sync 拉取失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // --- Pull & merge: BYOS ---
    if (byosWanted && !opts.pushOnly) {
      try {
        const remoteSnapshot = await byosProvider!.pull(byosConfig(settings, secrets));
        if (remoteSnapshot) {
          localSnapshot = mergeSnapshots(localSnapshot, remoteSnapshot, now);
          pulledCount += 1;
        }
      } catch (e) {
        errors.push(`云端同步拉取失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (!opts.pushOnly && pulledCount > 0) {
      await applySnapshotLocally(localSnapshot);
    }

    // --- Push ---
    let pushed = false;
    if (chromeEnabled && !opts.pullOnly) {
      try {
        await pushToChromeSync({
          settings: localSnapshot.settings,
          profile: localSnapshot.profile,
          authors: localSnapshot.authors,
          aiMarkedItems: localSnapshot.aiMarkedItems,
        });
        pushed = true;
      } catch (e) {
        errors.push(`Chrome Sync 推送失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (byosWanted && !opts.pullOnly) {
      try {
        const latestSettings = await getSettings(now);
        await byosProvider!.push(byosConfig(latestSettings, secrets), localSnapshot);
        pushed = true;
        await setSyncMeta({ lastByosAt: Date.now() });
      } catch (e) {
        errors.push(`云端同步推送失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (!chromeEnabled && !byosProvider) {
      errors.push('尚未启用任何同步方式');
    }

    const error = errors.length ? errors.join('；') : undefined;
    lastErrorMemo = error;
    await setSyncMeta({
      lastSyncAt: Date.now(),
      lastError: error,
      pendingPushAt: 0,
    });
    return {
      ok: !error,
      pulled: pulledCount,
      pushed,
      error,
      status: await getSyncStatus(),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    lastErrorMemo = msg;
    await setSyncMeta({ lastError: msg }).catch(() => {});
    return { ok: false, error: msg, status: await getSyncStatus().catch(() => undefined) };
  } finally {
    syncing = false;
  }
}

/** 仅拉取 Chrome Sync 远端并合并写回本机（用于 storage.onChanged 监听，避免回推死循环） */
export async function pullChromeSyncIntoLocal(): Promise<boolean> {
  const settings = await getSettings();
  if (!settings.sync.chromeSyncEnabled) return false;
  const remote = await pullRemoteSync();
  const remoteSnapshot = remotePartsToSnapshot(remote);
  if (!remoteSnapshot) return false;
  const localSnapshot = await buildLocalSnapshot();
  const merged = mergeSnapshots(localSnapshot, remoteSnapshot);
  await applySnapshotLocally(merged);
  return true;
}

export async function scheduleSyncPush(): Promise<void> {
  const now = Date.now();
  await setSyncMeta({ pendingPushAt: now + PUSH_DEBOUNCE_MS });
  try {
    const alarms = (globalThis as any).chrome?.alarms;
    if (alarms?.create) {
      alarms.create(SYNC_PUSH_ALARM, { when: now + PUSH_DEBOUNCE_MS });
    }
  } catch {
    // ignore
  }
}

export async function runPendingPush(): Promise<void> {
  const meta = await getSyncMeta();
  if (meta.pendingPushAt && meta.pendingPushAt > 0) {
    await syncNow({ manual: false });
  }
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const settings = await getSettings();
  const meta = await getSyncMeta();
  let quota: SyncStatus['chromeQuota'];
  try {
    quota = await getSyncQuota();
  } catch {
    quota = undefined;
  }
  const provider = settings.sync.byos.provider;
  const byosConfigured =
    (provider === 'webdav' && Boolean(settings.sync.byos.webdav.serverUrl)) ||
    (provider === 'gist' && Boolean(settings.sync.byos.gist.gistId));
  return {
    lastSyncAt: meta.lastSyncAt,
    lastError: meta.lastError || lastErrorMemo,
    syncing,
    chromeSyncEnabled: settings.sync.chromeSyncEnabled,
    chromeQuota: quota,
    byosProvider: provider,
    byosConfigured,
    lastByosAt: meta.lastByosAt,
    pendingPush: Boolean(meta.pendingPushAt && meta.pendingPushAt > Date.now()),
  };
}

export function mergeAuthorsForTest(local: AuthorProfile[], remote: AuthorProfile[]): AuthorProfile[] {
  return mergeAuthors(local, remote);
}

export { mergeSettings, mergeProfile, mergeSeenItems };
