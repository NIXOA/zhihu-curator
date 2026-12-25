import type {
  DecisionMap,
  FilterCategory,
  FilteredLog,
  LlmItemScore,
} from '../types/feed';
import type {
  AuthorProfile,
  AuthorStatus,
  LocalSecrets,
  Settings,
  SyncSnapshot,
} from '../types/settings';
import type {
  ChromeSyncQuota,
  SyncStatus,
  TodayStats,
} from '../types/messages';
import { getPipeline } from '../core/pipeline';
import { LlmClient } from '../core/llm/client';
import { LocalServerClient } from '../core/client/localServerClient';
import {
  defaultZhihuFetcher,
  generateProfileFromSamples,
  getAccountSyncStats,
  getStoredSamples,
  importCollectedSamples,
  reviseProfileFromFeedback,
  syncZhihuAccount,
  type ZhihuFetchResult,
} from '../core/profile/accountSyncer';
import {
  blacklistAuthorProfile,
  decrementAiStrike,
  incrementAdStrike,
  incrementAiStrike,
  unbanAuthorProfile,
  whitelistAuthorProfile,
} from '../core/filter/l2AutoBan';
import { createAiMarkRecord, createAiUnmarkTombstone, isAiMarkedActive } from '../core/filter/aiDetector';
import { ensureDbReady, getDb, type BehaviorEvent } from '../storage/db';
import {
  getDailyBudget,
  getSecrets,
  getSettings,
  getSyncMeta,
  parseOfflineBackup,
  replaceSettings,
  saveSecrets,
  saveSettings,
  setSyncMeta,
  type OfflineBackup,
} from '../storage/settingsStore';
import {
  bumpStrongFeedbackCount,
  emptyCategoryCounts,
  getAccountSyncProgress,
  getSessionState,
  incrementSessionStats,
  resetRevisionFeedbackState,
  setAccountSyncProgress,
  todayKey,
} from '../storage/sessionState';
import {
  decryptSyncedApiKey,
  readEncryptedApiKey,
  removeEncryptedApiKey,
  writeEncryptedApiKey,
} from '../storage/sync/chromeSyncAdapter';
import {
  getSyncStatus,
  pullChromeSyncIntoLocal,
  runPendingPush,
  scheduleSyncPush,
  syncNow,
  testByosConnection,
  SYNC_PERIODIC_ALARM,
  SYNC_PUSH_ALARM,
} from '../storage/sync/syncManager';
import { mergeAiMarkedItems, mergeAuthors, mergeSeenItems } from '../storage/sync/mergeStrategy';
import { ensureOllamaDnrFromSettings, syncOllamaDnrRule } from './ollamaDnr';

const CLEANUP_ALARM = 'zc-daily-cleanup';
const STRONG_FEEDBACK_TYPES = new Set<string>([
  'vote_up',
  'favorite',
  'follow_author',
  'false_positive_release',
  'block_author',
  'mark_ad_outdated',
  'mark_ai',
  'unmark_ai',
]);

// ---------------- helpers ----------------

function ok<T extends Record<string, unknown>>(data: T = {} as T): T & { ok: true } {
  return { ok: true, ...data };
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

let pipelineChain: Promise<unknown> = Promise.resolve();
function enqueuePipeline<T>(task: () => Promise<T>): Promise<T> {
  const next = pipelineChain.then(task, task);
  pipelineChain = next.catch(() => {});
  return next;
}

let syncChain: Promise<unknown> = Promise.resolve();
function enqueueSync<T>(task: () => Promise<T>): Promise<T> {
  const next = syncChain.then(task, task);
  syncChain = next.catch(() => {});
  return next;
}

async function buildLocalServerClient(settings?: Settings): Promise<LocalServerClient | null> {
  const s = settings || (await getSettings());
  if (s.inferenceMode !== 'local_server' || !s.localServer?.baseUrl) return null;
  const secrets = await getSecrets();
  return new LocalServerClient({
    baseUrl: s.localServer.baseUrl,
    token: secrets.localServerToken || '',
    timeoutMs: s.localServer.timeoutMs,
    healthTimeoutMs: s.localServer.healthTimeoutMs,
  });
}

async function pullLocalServerSync(): Promise<{
  ok: boolean;
  syncVersion?: number;
  aiMarked?: number;
  authors?: number;
  error?: string;
}> {
  const client = await buildLocalServerClient();
  if (!client) return { ok: false, error: '未启用本机常驻服务模式' };
  try {
    const meta = await getSyncMeta();
    const state = await client.pullSyncState(meta.localServerSyncVersion || 0);
    const db = await ensureDbReady();
    if (state.authors.length > 0) {
      const existing = await db.listAllAuthors();
      await db.bulkPutAuthors(mergeAuthors(existing, state.authors));
    }
    if (state.aiMarked.length > 0) {
      const existingAi = await db.listAllAiMarked();
      await db.bulkPutAiMarked(mergeAiMarkedItems(existingAi, state.aiMarked));
    }
    await setSyncMeta({ localServerSyncVersion: state.syncVersion, lastSyncAt: Date.now() });
    return {
      ok: true,
      syncVersion: state.syncVersion,
      aiMarked: state.aiMarked.length,
      authors: state.authors.length,
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

async function buildLlmClient(settings?: Settings): Promise<LlmClient | null> {
  const s = settings || (await getSettings());
  if (!s.llm.enabled || !s.llm.baseUrl || !s.llm.model) return null;
  const secrets = await getSecrets();
  return new LlmClient({
    baseUrl: s.llm.baseUrl,
    apiKey: secrets.llmApiKey || '',
    model: s.llm.model,
  });
}

function persistProfileDueFlag(due: boolean): Promise<void> {
  return getDb().setUserProfileValue('profile_revision_due', due);
}

async function getProfileRevisionDue(): Promise<boolean> {
  try {
    const db = await ensureDbReady();
    return Boolean(await db.getUserProfileValue<boolean>('profile_revision_due'));
  } catch {
    return false;
  }
}

async function getTodayStats(now: number = Date.now()): Promise<TodayStats> {
  const db = await ensureDbReady();
  const session = await getSessionState(now);
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const logs = await db.getFilteredLogs(500);
  const byCategory = emptyCategoryCounts();
  let totalBlocked = 0;
  for (const l of logs) {
    if (l.filteredAt >= dayStart.getTime()) {
      byCategory[l.category] = (byCategory[l.category] || 0) + 1;
      totalBlocked += 1;
    }
  }
  const sameDay = session.sessionStats.date === todayKey(now);
  return {
    date: todayKey(now),
    totalBlocked,
    totalPassed: sameDay ? session.sessionStats.totalPassed : 0,
    byCategory,
    llmDegraded: session.sessionStats.llmDegraded,
    llmDegradedReason: session.sessionStats.llmDegradedReason,
    cooldownUntil: session.cooldownUntil,
  };
}

async function findZhihuTab(): Promise<chrome.tabs.Tab | null> {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.zhihu.com/*' });
    if (tabs.length) return tabs.find((t) => t.active) || tabs[0];
  } catch {
    // fall through
  }
  try {
    const all = await chrome.tabs.query({});
    return all.find((t) => t.url && t.url.startsWith('https://www.zhihu.com/')) || null;
  } catch {
    return null;
  }
}

/** 账号同步 fetcher：优先后台直连，失败时通过已打开的知乎标签页上下文代理（带最新 Cookie） */
async function zhihuFetcherWithTabProxy(url: string): Promise<ZhihuFetchResult> {
  const direct = await defaultZhihuFetcher(url);
  if (direct.ok) return direct;
  if (direct.status === 401 || direct.status === 403 || direct.status === 429) {
    try {
      const tab = await findZhihuTab();
      if (tab?.id !== undefined) {
        const resp = (await chrome.tabs.sendMessage(tab.id, {
          type: 'ZC_ZHIHU_FETCH',
          payload: { url },
        })) as ZhihuFetchResult | undefined;
        if (resp && typeof resp === 'object' && typeof resp.status === 'number') {
          return resp;
        }
      }
    } catch {
      // ignore proxy failure
    }
  }
  return direct;
}

async function getOrCreateAuthor(
  payload: {
    authorId: string;
    urlToken?: string;
    name?: string;
    headline?: string;
  },
  now: number = Date.now(),
): Promise<AuthorProfile> {
  const db = await ensureDbReady();
  const id = String(payload.authorId || payload.urlToken || '').trim();
  if (!id) throw new Error('缺少 authorId');
  const existing = await db.getAuthor(id);
  if (existing) return existing;
  const profile: AuthorProfile = {
    authorId: id,
    urlToken: payload.urlToken || '',
    name: payload.name || '',
    headline: payload.headline || '',
    status: 'normal',
    adStrikeCount: 0,
    aiStrikeCount: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  await db.putAuthor(profile);
  return profile;
}

async function recordBehaviorEvent(
  event: Omit<BehaviorEvent, 'id'>,
): Promise<{ revisionDue: boolean }> {
  const db = await ensureDbReady();
  await db.addBehaviorEvent(event);
  if (!STRONG_FEEDBACK_TYPES.has(event.type)) {
    return { revisionDue: false };
  }
  const count = await bumpStrongFeedbackCount();
  if (count >= 30) {
    await persistProfileDueFlag(true);
    await resetRevisionFeedbackState();
    return { revisionDue: true };
  }
  return { revisionDue: false };
}

async function buildExportData(): Promise<OfflineBackup> {
  const db = await ensureDbReady();
  const settings = await getSettings();
  const authors = (await db.listAllAuthors()).filter(
    (a) => !(typeof a.deletedAt === 'number' && a.deletedAt > 0),
  );
  const seen = await db.getSeenItemsSince(Date.now() - 7 * 86400 * 1000);
  const aiMarkedItems = (await db.listAllAiMarked()).filter(isAiMarkedActive);
  const encryptedBlob = await readEncryptedApiKey().catch(() => null);
  return {
    version: 1,
    exportedAt: Date.now(),
    settings,
    authors,
    seenItems: seen,
    aiMarkedItems,
    ...(encryptedBlob ? { encryptedApiKey: JSON.stringify(encryptedBlob) } : {}),
  };
}

async function handleImportData(payload: any): Promise<any> {
  const raw = payload?.data ?? payload?.json;
  let backup: OfflineBackup;
  if (typeof raw === 'string') {
    backup = parseOfflineBackup(raw);
  } else if (raw && typeof raw === 'object') {
    backup = parseOfflineBackup(JSON.stringify(raw));
  } else {
    return fail('缺少导入数据');
  }
  const now = Date.now();
  const current = await getSettings(now);
  const mergedSettings: Settings = {
    ...current,
    enabled: backup.settings.enabled,
    rules: backup.settings.rules,
    llm: backup.settings.llm,
    profile: backup.settings.profile,
    // 保留本机同步与密钥配置，不被备份覆盖
    sync: current.sync,
    updatedAt: now,
  };
  await replaceSettings(mergedSettings, now);
  const db = await ensureDbReady();
  if (backup.authors.length) {
    const existing = await db.listAllAuthors();
    const mergedAuthors = mergeAuthors(existing, backup.authors);
    await db.bulkPutAuthors(mergedAuthors);
  }
  if (backup.seenItems.length) {
    const existingSeen = await db.getSeenItemsSince(now - 7 * 86400 * 1000);
    const mergedSeen = mergeSeenItems(existingSeen, backup.seenItems, now, 7);
    await db.markSeen(mergedSeen);
  }
  if (backup.aiMarkedItems?.length) {
    const existingAi = await db.listAllAiMarked();
    const mergedAi = mergeAiMarkedItems(existingAi, backup.aiMarkedItems);
    await db.bulkPutAiMarked(mergedAi);
  }
  await syncOllamaDnrRule(mergedSettings.llm.baseUrl);
  if (mergedSettings.sync.chromeSyncEnabled || mergedSettings.sync.byos.provider !== 'none') {
    await scheduleSyncPush();
  }
  return ok({
    authors: backup.authors.length,
    aiMarked: backup.aiMarkedItems?.length || 0,
    profileVersion: mergedSettings.profile.profileVersion,
  });
}

// ---------------- message router ----------------

async function handleMessage(msg: any, sender: chrome.runtime.MessageSender): Promise<any> {
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    return fail('无效消息');
  }
  const type: string = msg.type;
  const payload: any = msg.payload || {};

  switch (type) {
    case 'PROCESS_FEED': {
      const result = await enqueuePipeline(() =>
        getPipeline().processFeed(payload.rawResponse, payload.url),
      );
      return result;
    }

    case 'PROCESS_SSR_ITEMS': {
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const res = await enqueuePipeline(() =>
        getPipeline().processSsrEntries(entries, { isQuestionPage: Boolean(payload.isQuestionPage) }),
      );
      return ok({ decisions: res.decisions as DecisionMap });
    }

    case 'GET_SETTINGS': {
      const settings = await getSettings();
      const secrets = await getSecrets();
      const [encrypted, revisionDue, accountStats, dailyBudget] = await Promise.all([
        readEncryptedApiKey().catch(() => null),
        getProfileRevisionDue(),
        getAccountSyncStats().catch(() => undefined),
        getDailyBudget().catch(() => undefined),
      ]);
      return ok({
        settings,
        secrets,
        hasEncryptedApiKey: Boolean(encrypted),
        profileRevisionDue: revisionDue,
        accountStats: accountStats || null,
        dailyBudget: dailyBudget || null,
      });
    }

    case 'GET_DAILY_BUDGET': {
      return ok({ dailyBudget: await getDailyBudget() });
    }

    case 'GET_AI_PAGE_STATE': {
      const [db, settings] = await Promise.all([ensureDbReady(), getSettings()]);
      const [markedList, aiBannedAuthors] = await Promise.all([
        db.listActiveAiMarked(500),
        db.listAuthors({ statuses: ['auto_banned_ai'] }),
      ]);
      return ok({
        markedUids: markedList.map((m) => m.uid),
        manualMarkedUids: markedList.filter((m) => m.source === 'manual').map((m) => m.uid),
        autoBannedAiAuthors: aiBannedAuthors.map((a) => a.authorId),
        oneClickAiAction: settings.rules.oneClickAiAction,
        autoCollapseAiOnQuestionPage: settings.rules.autoCollapseAiOnQuestionPage,
      });
    }

    case 'MARK_AI_ANSWER': {
      const uid = String(payload.uid || '').trim();
      if (!uid) return fail('缺少 uid');
      const now = Date.now();
      const [db, settings] = await Promise.all([ensureDbReady(), getSettings(now)]);
      const existingMark = await db.getAiMarked(uid);
      const alreadyActive = isAiMarkedActive(existingMark);
      const authorId = String(payload.authorId || payload.authorUrlToken || '').trim();
      const record = createAiMarkRecord({
        uid,
        url: String(payload.url || ''),
        title: String(payload.title || '知乎回答'),
        authorId,
        authorName: String(payload.authorName || '未知作者'),
        authorUrlToken: String(payload.authorUrlToken || ''),
        source: payload.source || 'manual',
        now,
      });
      await db.putAiMarked(record);

      let updatedAuthor: AuthorProfile | null = null;
      const canStrikeAuthor =
        Boolean(authorId) &&
        !authorId.startsWith('ad_brand_') &&
        !(authorId === 'author_1bkr8y8' && !payload.authorUrlToken);
      if (!alreadyActive && canStrikeAuthor) {
        const profile = await getOrCreateAuthor(
          {
            authorId,
            urlToken: payload.authorUrlToken,
            name: payload.authorName,
          },
          now,
        );
        updatedAuthor = incrementAiStrike(profile, settings.rules, now);
        await db.putAuthor(updatedAuthor);
      } else if (canStrikeAuthor) {
        updatedAuthor = (await db.getAuthor(authorId)) || null;
      }

      await db.addFilteredLog({
        uid,
        title: record.title || '知乎回答',
        url: record.url,
        authorId: record.authorId,
        authorName: record.authorName,
        authorUrlToken: record.authorUrlToken,
        category: 'AI_GENERATED_SLOP',
        stage: 'USER_MANUAL',
        reason: '手动标记为 AI 回答',
        score: 0,
        filteredAt: now,
      });
      if (!alreadyActive) {
        await incrementSessionStats({ blocked: { AI_GENERATED_SLOP: 1 } }, now);
      }
      const fb = await recordBehaviorEvent({
        uid,
        authorId: authorId || undefined,
        type: 'mark_ai',
        detail: `手动标记 AI 回答: ${record.title}`,
        createdAt: now,
      });
      await scheduleSyncPush();
      void buildLocalServerClient(settings).then((lsClient) =>
        lsClient?.sendFeedback({
          action: 'mark_ai',
          item: { uid, url: record.url, title: record.title },
          author: authorId
            ? { authorId, urlToken: record.authorUrlToken, name: record.authorName }
            : undefined,
        }),
      );
      return ok({
        record,
        author: updatedAuthor,
        aiStrikeCount: updatedAuthor?.aiStrikeCount || 0,
        autoBannedAi: updatedAuthor?.status === 'auto_banned_ai',
        revisionDue: fb.revisionDue,
      });
    }

    case 'UNMARK_AI_ANSWER': {
      const uid = String(payload.uid || '').trim();
      if (!uid) return fail('缺少 uid');
      const now = Date.now();
      const [db, settings] = await Promise.all([ensureDbReady(), getSettings(now)]);
      const existing = await db.getAiMarked(uid);
      const wasActive = isAiMarkedActive(existing);
      const tombstone = createAiUnmarkTombstone(existing, uid, now);
      await db.putAiMarked(tombstone);
      await db.removeFilteredLog(uid);

      let updatedAuthor: AuthorProfile | null = null;
      if (wasActive && payload.rollbackStrike !== false && existing?.authorId) {
        const author = await db.getAuthor(existing.authorId);
        if (author) {
          updatedAuthor = decrementAiStrike(author, settings.rules, now);
          await db.putAuthor(updatedAuthor);
        }
      }
      await recordBehaviorEvent({
        uid,
        authorId: existing?.authorId,
        type: 'unmark_ai',
        detail: '取消 AI 回答标记',
        createdAt: now,
      });
      await scheduleSyncPush();
      void buildLocalServerClient(settings).then((lsClient) =>
        lsClient?.sendFeedback({
          action: 'unmark_ai',
          item: { uid },
          author: existing?.authorId ? { authorId: existing.authorId } : undefined,
          rollbackStrike: payload.rollbackStrike !== false,
        }),
      );
      return ok({ unmarked: true, author: updatedAuthor });
    }

    case 'SAVE_SETTINGS': {
      if (!payload || typeof payload !== 'object') return fail('无效配置');
      const next = await saveSettings(payload as Partial<Settings>);
      await syncOllamaDnrRule(next.llm.baseUrl);
      if (next.sync.chromeSyncEnabled || next.sync.byos.provider !== 'none') {
        await scheduleSyncPush();
      }
      return ok({ settings: next });
    }

    case 'SAVE_SECRETS': {
      const { removeEncryptedApiKey: wantRemoveEncrypted, ...secretPatch } = (payload || {}) as Record<string, any>;
      const secrets = await saveSecrets(secretPatch as Partial<LocalSecrets>);
      const settings = await getSettings();
      let encryptedSynced = false;
      let encryptError: string | undefined;
      try {
        if (settings.sync.encryptApiKey && secrets.syncPassphrase && secrets.llmApiKey) {
          await writeEncryptedApiKey(secrets.llmApiKey, secrets.syncPassphrase);
          encryptedSynced = true;
        } else if (wantRemoveEncrypted === true) {
          await removeEncryptedApiKey();
        }
      } catch (e) {
        encryptError = errMsg(e);
      }
      return ok({ secrets, encryptedSynced, encryptError });
    }

    case 'ENCRYPT_SYNC_APIKEY': {
      const secrets = await getSecrets();
      const apiKey = typeof payload.apiKey === 'string' ? payload.apiKey : secrets.llmApiKey;
      const passphrase = typeof payload.passphrase === 'string' && payload.passphrase ? payload.passphrase : secrets.syncPassphrase;
      if (!passphrase) return fail('请先设置同步口令');
      if (!apiKey) return fail('本机尚未保存 API Key');
      try {
        await writeEncryptedApiKey(apiKey, passphrase);
        await saveSecrets({ syncPassphrase: passphrase });
        return ok({ encrypted: true });
      } catch (e) {
        return fail(errMsg(e));
      }
    }

    case 'DECRYPT_SYNC_APIKEY': {
      const secrets = await getSecrets();
      const passphrase = typeof payload.passphrase === 'string' && payload.passphrase ? payload.passphrase : secrets.syncPassphrase;
      if (!passphrase) return fail('请输入同步口令');
      try {
        const apiKey = await decryptSyncedApiKey(passphrase);
        if (!apiKey) return fail('云端没有已加密的 API Key');
        await saveSecrets({ llmApiKey: apiKey, syncPassphrase: passphrase });
        return ok({ apiKey });
      } catch (e) {
        return fail(`解密失败：${errMsg(e)}`);
      }
    }

    case 'TEST_LLM': {
      const baseUrl = String(payload.baseUrl || '');
      const model = String(payload.model || '');
      const apiKey = String(payload.apiKey || '');
      if (!baseUrl || !model) return fail('请填写 Base URL 与 Model');
      const client = new LlmClient({ baseUrl, apiKey, model, timeoutMs: 8000 });
      const res = await client.testConnection();
      return { ...res, ok: res.ok };
    }

    case 'TEST_LOCAL_SERVER': {
      const baseUrl = String(payload.baseUrl || '');
      const token = String(payload.token || '');
      if (!baseUrl) return fail('请填写本机常驻服务地址');
      const client = new LocalServerClient({ baseUrl, token, healthTimeoutMs: 1200, timeoutMs: 2500 });
      const res = await client.testConnection();
      return { ...res, ok: res.ok };
    }

    case 'RETRAIN_LOCAL_SERVER': {
      const client = await buildLocalServerClient();
      if (!client) return fail('请先切换至「本机常驻轻量服务」模式并配置地址');
      try {
        const res = await client.retrain();
        return ok(res);
      } catch (e) {
        return fail(errMsg(e));
      }
    }

    case 'PULL_LOCAL_SERVER_SYNC': {
      return await pullLocalServerSync();
    }

    case 'SYNC_ACCOUNT': {
      const existing = await getAccountSyncProgress();
      if (existing.running) return fail('账号同步正在进行中');
      await setAccountSyncProgress({
        running: true,
        stage: 'starting',
        current: 0,
        total: 0,
        message: '准备同步账号画像…',
      });
      const job = (async () => {
        try {
          const settings = await getSettings();
          const client = await buildLlmClient(settings);
          const res = await syncZhihuAccount({
            fetcher: zhihuFetcherWithTabProxy,
            llmClient: client,
          });
          if (res.ok) {
            await scheduleSyncPush();
            const samples = await getStoredSamples();
            if (samples) {
              void buildLocalServerClient(settings).then((ls) => ls?.syncProfile(samples).catch(() => {}));
            }
          }
          return res;
        } catch (e) {
          await setAccountSyncProgress({
            running: false,
            stage: 'error',
            current: 0,
            total: 0,
            message: '同步失败',
            error: errMsg(e),
            finishedAt: Date.now(),
          });
          return { ok: false, error: errMsg(e) };
        }
      })();
      if (payload.wait) {
        return await job;
      }
      void job;
      return ok({ started: true });
    }

    case 'GET_ACCOUNT_PROGRESS':
      return ok({ progress: await getAccountSyncProgress() });

    case 'GENERATE_PROFILE': {
      const samples = await getStoredSamples();
      if (!samples) return fail('暂无账号样本，请先同步账号或从知乎页面采集');
      const settings = await getSettings();
      const client = await buildLlmClient(settings);
      const generated = await generateProfileFromSamples(samples, client, Date.now());
      const now = Date.now();
      const profile = {
        text: generated.text,
        profileVersion: (settings.profile.profileVersion || 0) + 1,
        updatedAt: now,
      };
      await saveSettings({ profile }, now);
      await persistProfileDueFlag(false);
      await resetRevisionFeedbackState();
      await scheduleSyncPush();
      return ok({ profile, usedLlm: generated.usedLlm });
    }

    case 'REVISE_PROFILE': {
      const settings = await getSettings();
      const client = await buildLlmClient(settings);
      const res = await reviseProfileFromFeedback({ llmClient: client });
      if (!res.ok) return fail(res.error || '修订失败');
      await persistProfileDueFlag(false);
      await resetRevisionFeedbackState();
      await scheduleSyncPush();
      const latest = await getSettings();
      return ok({ profile: latest.profile, usedLlm: res.usedLlm });
    }

    case 'UPDATE_PROFILE': {
      const text = String(payload.text ?? '');
      const settings = await getSettings();
      const now = Date.now();
      const profile = {
        text: text.slice(0, 4000),
        profileVersion: (settings.profile.profileVersion || 0) + 1,
        updatedAt: now,
      };
      await saveSettings({ profile }, now);
      await persistProfileDueFlag(false);
      await resetRevisionFeedbackState();
      await scheduleSyncPush();
      return ok({ profile });
    }

    case 'COLLECT_ACTIVE_ZHIHU_PAGE': {
      const tab = await findZhihuTab();
      if (!tab?.id) return fail('请先在浏览器中打开一个知乎页面（收藏夹或赞同动态页）');
      try {
        const resp = (await chrome.tabs.sendMessage(tab.id, { type: 'ZC_COLLECT_PAGE_DOM' })) as any;
        if (!resp || !resp.ok || !Array.isArray(resp.items) || resp.items.length === 0) {
          return fail(resp?.error || '当前知乎页面未采集到内容条目');
        }
        const settings = await getSettings();
        const client = await buildLlmClient(settings);
        const res = await importCollectedSamples(resp.items, { llmClient: client });
        if (!res.ok) return fail(res.error || '导入失败');
        await scheduleSyncPush();
        const latest = await getSettings();
        return ok({
          count: res.count,
          profileUpdated: res.profileUpdated,
          profile: latest.profile,
          tabUrl: tab.url,
        });
      } catch (e) {
        return fail(`页面采集失败：${errMsg(e)}`);
      }
    }

    case 'GET_FILTERED_LOGS': {
      const db = await ensureDbReady();
      const limit = typeof payload.limit === 'number' ? Math.min(500, Math.max(1, payload.limit)) : 200;
      let logs = await db.getFilteredLogs(limit);
      if (Array.isArray(payload.categories) && payload.categories.length > 0) {
        const set = new Set<FilterCategory>(payload.categories);
        logs = logs.filter((l) => set.has(l.category));
      }
      return ok({ logs });
    }

    case 'RELEASE_BLOCKED': {
      const uid = String(payload.uid || '');
      if (!uid) return fail('缺少 uid');
      const now = Date.now();
      const [db, settings] = await Promise.all([ensureDbReady(), getSettings(now)]);
      const removed = await db.removeFilteredLog(uid);
      if (removed?.category === 'AI_GENERATED_SLOP') {
        const existingMark = await db.getAiMarked(uid);
        if (isAiMarkedActive(existingMark)) {
          await db.putAiMarked(createAiUnmarkTombstone(existingMark, uid, now));
          if (existingMark?.authorId) {
            const author = await db.getAuthor(existingMark.authorId);
            if (author) await db.putAuthor(decrementAiStrike(author, settings.rules, now));
          }
          await scheduleSyncPush();
        }
      }
      const fb = await recordBehaviorEvent({
        uid,
        authorId: removed?.authorId,
        type: 'false_positive_release',
        detail: removed ? `误杀放行: ${removed.title}` : '误杀放行',
        createdAt: now,
      });
      return ok({ removed: Boolean(removed), revisionDue: fb.revisionDue });
    }

    case 'BLACKLIST_AUTHOR': {
      const rawId = String(payload.authorId || payload.urlToken || '').trim();
      const rawName = String(payload.name || '').trim();
      if (
        !rawId ||
        rawId.startsWith('ad_brand_') ||
        (!payload.urlToken && (rawId === 'author_1bkr8y8' || rawName === '匿名用户' || rawName === '广告推广'))
      ) {
        return fail('无法拉黑匿名或无实体账号的推广条目');
      }
      const now = Date.now();
      const profile = await getOrCreateAuthor(payload, now);
      const next = blacklistAuthorProfile(
        { ...profile, name: payload.name || profile.name, urlToken: payload.urlToken || profile.urlToken },
        now,
      );
      const db = await ensureDbReady();
      await db.putAuthor(next);
      await recordBehaviorEvent({
        authorId: next.authorId,
        type: 'block_author',
        detail: payload.reason || '手动拉黑作者',
        createdAt: now,
      });
      if (next.status === 'blacklist') await scheduleSyncPush();
      return ok({ author: next });
    }

    case 'UNBLACKLIST_AUTHOR':
    case 'UNWHITELIST_AUTHOR': {
      const now = Date.now();
      const profile = await getOrCreateAuthor(payload, now);
      const next = unbanAuthorProfile(profile, now);
      const db = await ensureDbReady();
      await db.putAuthor(next);
      await scheduleSyncPush();
      return ok({ author: next });
    }

    case 'WHITELIST_AUTHOR': {
      const now = Date.now();
      const profile = await getOrCreateAuthor(payload, now);
      const next = whitelistAuthorProfile(profile, now);
      const db = await ensureDbReady();
      await db.putAuthor(next);
      await scheduleSyncPush();
      return ok({ author: next });
    }

    case 'SET_AUTHOR_STATUS': {
      const status = String(payload.status || 'normal') as AuthorStatus;
      const now = Date.now();
      const profile = await getOrCreateAuthor(payload, now);
      let next = profile;
      if (status === 'blacklist') next = blacklistAuthorProfile(profile, now);
      else if (status === 'whitelist') next = whitelistAuthorProfile(profile, now);
      else if (status === 'auto_banned') next = { ...profile, status: 'auto_banned', updatedAt: now, deletedAt: null };
      else if (status === 'auto_banned_ai') next = { ...profile, status: 'auto_banned_ai', updatedAt: now, deletedAt: null };
      else next = unbanAuthorProfile(profile, now);
      const db = await ensureDbReady();
      await db.putAuthor(next);
      await scheduleSyncPush();
      return ok({ author: next });
    }

    case 'GET_AUTHORS': {
      const db = await ensureDbReady();
      const authors = await db.listAuthors({
        statuses: Array.isArray(payload.statuses) ? payload.statuses : undefined,
        search: typeof payload.search === 'string' ? payload.search : undefined,
      });
      return ok({ authors });
    }

    case 'BEHAVIOR_EVENT': {
      const now = Date.now();
      const ev: Omit<BehaviorEvent, 'id'> = {
        uid: payload.uid,
        authorId: payload.authorId,
        type: String(payload.type || 'unknown'),
        dwellMs: typeof payload.dwellMs === 'number' ? payload.dwellMs : undefined,
        detail: payload.detail,
        createdAt: typeof payload.createdAt === 'number' ? payload.createdAt : now,
      };
      const res = await recordBehaviorEvent(ev);
      return ok({ revisionDue: res.revisionDue });
    }

    case 'REPORT_FEEDBACK': {
      const now = Date.now();
      const db = await ensureDbReady();
      const settings = await getSettings(now);
      const profile = await getOrCreateAuthor(payload, now);
      let next = profile;
      if (payload.type === 'mark_ad_outdated') {
        next = incrementAdStrike(profile, settings.rules, now);
        await db.putAuthor(next);
      } else if (payload.type === 'block_author') {
        next = incrementAdStrike(profile, settings.rules, now);
        next = blacklistAuthorProfile(next, now);
        await db.putAuthor(next);
      }
      const fb = await recordBehaviorEvent({
        uid: payload.uid,
        authorId: next.authorId,
        type: payload.type || 'mark_ad_outdated',
        detail: payload.reason || payload.category || '用户标记广告/过时',
        createdAt: now,
      });
      await scheduleSyncPush();
      return ok({ author: next, revisionDue: fb.revisionDue });
    }

    case 'GET_SESSION_STATS': {
      const session = await getSessionState();
      return ok({
        sessionStats: session.sessionStats,
        cooldownUntil: session.cooldownUntil,
        readyQueueLength: session.readyQueue.length,
      });
    }

    case 'GET_STATS':
    case 'GET_TODAY_STATS': {
      const session = await getSessionState();
      const today = await getTodayStats();
      return ok({
        today,
        session: session.sessionStats,
        cooldownUntil: session.cooldownUntil,
      });
    }

    case 'GET_POPUP_STATE': {
      const [settings, session, today, syncStatus, revisionDue, accountStats, dailyBudget] = await Promise.all([
        getSettings(),
        getSessionState(),
        getTodayStats(),
        getSyncStatus(),
        getProfileRevisionDue(),
        getAccountSyncStats().catch(() => undefined),
        getDailyBudget().catch(() => undefined),
      ]);
      return ok({
        settings,
        sessionStats: session.sessionStats,
        today,
        syncStatus: syncStatus as SyncStatus,
        revisionDue,
        accountStats: accountStats || null,
        dailyBudget: dailyBudget || null,
      });
    }

    case 'SYNC_NOW': {
      const res = await enqueueSync(() => syncNow({ manual: true }));
      return res;
    }

    case 'GET_SYNC_STATUS': {
      const status = await getSyncStatus();
      return ok({ status });
    }

    case 'GET_CHROME_SYNC_QUOTA': {
      const status = await getSyncStatus();
      return ok({ quota: status.chromeQuota as ChromeSyncQuota | undefined });
    }

    case 'TEST_BYOS': {
      const settings = await getSettings();
      const secrets = await getSecrets();
      const res = await testByosConnection(settings, secrets);
      return { ...res };
    }

    case 'EXPORT_DATA': {
      const data = await buildExportData();
      return ok({ data });
    }

    case 'IMPORT_DATA': {
      try {
        return await handleImportData(payload);
      } catch (e) {
        return fail(errMsg(e));
      }
    }

    case 'GET_ACCOUNT_SAMPLES': {
      const samples = await getStoredSamples();
      return ok({ samples: samples || null });
    }

    default:
      return fail(`未知消息类型: ${type}`);
  }
}

// ---------------- lifecycle ----------------

async function setupAlarms(): Promise<void> {
  try {
    await chrome.alarms.create(SYNC_PERIODIC_ALARM, { periodInMinutes: 30 });
    await chrome.alarms.create(CLEANUP_ALARM, { periodInMinutes: 24 * 60 });
  } catch {
    // ignore
  }
}

async function periodicSync(): Promise<void> {
  try {
    const settings = await getSettings();
    if (settings.inferenceMode === 'local_server') {
      await pullLocalServerSync();
    }
    const byosAuto = settings.sync.byos.provider !== 'none' && settings.sync.byos.autoSync;
    if (!settings.sync.chromeSyncEnabled && !byosAuto) return;
    await syncNow({ manual: false });
  } catch {
    // ignore
  }
}

async function onStartupOrInstall(): Promise<void> {
  await setupAlarms();
  await ensureOllamaDnrFromSettings();
  try {
    const settings = await getSettings();
    if (settings.inferenceMode === 'local_server') {
      await pullLocalServerSync();
    }
    if (settings.sync.chromeSyncEnabled || (settings.sync.byos.provider !== 'none' && settings.sync.byos.autoSync)) {
      await syncNow({ manual: false });
    }
  } catch {
    // ignore
  }
  try {
    const db = await ensureDbReady();
    await db.cleanupOldData();
  } catch {
    // ignore
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    handleMessage(msg, sender)
      .then((res) => {
        try {
          sendResponse(res);
        } catch {
          // ignore
        }
      })
      .catch((e) => {
        try {
          sendResponse(fail(errMsg(e)));
        } catch {
          // ignore
        }
      });
    return true;
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    void onStartupOrInstall();
  });
  chrome.runtime.onStartup.addListener(() => {
    void onStartupOrInstall();
  });
}

if (typeof chrome !== 'undefined' && chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SYNC_PUSH_ALARM) {
      void runPendingPush().catch(() => {});
    } else if (alarm.name === SYNC_PERIODIC_ALARM) {
      void periodicSync();
    } else if (alarm.name === CLEANUP_ALARM) {
      void ensureDbReady()
        .then((db) => db.cleanupOldData())
        .catch(() => {});
    }
  });
}

// Remote Chrome Sync changes → pull & merge into local (no push-back loop)
let syncChangeTimer: ReturnType<typeof setTimeout> | null = null;
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    const keys = Object.keys(changes);
    if (!keys.some((k) => k.startsWith('sync_'))) return;
    if (syncChangeTimer) clearTimeout(syncChangeTimer);
    syncChangeTimer = setTimeout(() => {
      syncChangeTimer = null;
      void pullChromeSyncIntoLocal().catch(() => {});
    }, 1500);
  });
}

if (typeof chrome !== 'undefined' && chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(() => {
    void ensureOllamaDnrFromSettings();
  });
  chrome.permissions.onRemoved.addListener(() => {
    void ensureOllamaDnrFromSettings();
  });
}
