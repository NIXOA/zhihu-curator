import type {
  AccountSamples,
  AccountSyncProgress,
  AccountSyncStats,
  AuthorProfile,
  Settings,
} from '../../types/settings';
import { LlmClient } from '../llm/client';
import {
  buildProfileRevisionSystemPrompt,
  buildProfileRevisionUserPrompt,
  buildProfileSummarySystemPrompt,
  buildProfileSummaryUserPrompt,
  type ProfileSummaryInput,
} from '../llm/prompts';
import { acquireRateSlot, handleHttpStatus } from '../rateLimiter';
import { ensureDbReady, type BehaviorEvent } from '../../storage/db';
import { getSettings, saveSettings } from '../../storage/settingsStore';
import { setAccountSyncProgress } from '../../storage/sessionState';

export interface ZhihuFetchResult {
  ok: boolean;
  status: number;
  data?: any;
  error?: string;
  rateLimited?: boolean;
}

export type ZhihuFetcher = (url: string) => Promise<ZhihuFetchResult>;

export interface AccountSyncOptions {
  fetcher?: ZhihuFetcher;
  llmClient?: LlmClient | null;
  progress?: (p: AccountSyncProgress) => void | Promise<void>;
  requestSlot?: () => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  maxCollectionItems?: number;
  maxVotes?: number;
  maxFollowees?: number;
  maxPerCollection?: number;
  now?: () => number;
}

const ZHIHU_ORIGIN = 'https://www.zhihu.com';

/** 默认直连 fetcher（背景脚本中会注入带标签页代理的 fetcher） */
export const defaultZhihuFetcher: ZhihuFetcher = async (url: string) => {
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json, text/plain, */*' },
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `HTTP ${res.status}`,
        rateLimited: res.status === 403 || res.status === 429,
      };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
};

function absUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path.replace(/^http:\/\/((?:www|api)\.zhihu\.com)/i, 'https://$1');
  }
  return `${ZHIHU_ORIGIN}${path.startsWith('/') ? '' : '/'}${path}`;
}

function extractTitleFromActivity(raw: any): string {
  if (!raw || typeof raw !== 'object') return '';
  const target = raw.target || raw.content || raw;
  return String(
    target?.question?.title ||
      target?.title ||
      target?.question_title ||
      raw.title ||
      target?.excerpt ||
      '',
  )
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

function extractAuthorFromActivity(raw: any): string {
  const target = raw?.target || raw?.content || raw;
  return String(target?.author?.name || raw?.author?.name || raw?.actor?.name || '');
}

function extractCollectionItems(payload: any): any[] {
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

function extractPaging(payload: any): { isEnd: boolean; next?: string } {
  const p = payload?.paging;
  if (!p) return { isEnd: true };
  return { isEnd: Boolean(p.is_end), next: typeof p.next === 'string' ? p.next : undefined };
}

async function emitProgress(
  opts: AccountSyncOptions,
  progress: AccountSyncProgress,
): Promise<void> {
  try {
    await setAccountSyncProgress(progress);
  } catch {
    // ignore
  }
  try {
    await opts.progress?.(progress);
  } catch {
    // ignore
  }
}

class SyncAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncAbortError';
  }
}

async function fetchJson(
  url: string,
  opts: AccountSyncOptions,
  slot: () => Promise<unknown>,
): Promise<any> {
  try {
    await slot();
  } catch (e) {
    throw new SyncAbortError(e instanceof Error ? e.message : '风控冷却中，已暂停同步');
  }
  const fetcher = opts.fetcher || defaultZhihuFetcher;
  const res = await fetcher(absUrl(url));
  if (res.rateLimited || res.status === 403 || res.status === 429) {
    await handleHttpStatus(res.status === 0 ? 429 : res.status);
    throw new SyncAbortError(`触发知乎风控（HTTP ${res.status}），已进入 10 分钟冷却保护`);
  }
  if (res.status === 401) {
    throw new SyncAbortError('知乎登录态无效（401），请先在浏览器登录知乎');
  }
  if (!res.ok) {
    throw new SyncAbortError(`请求失败（HTTP ${res.status}）: ${res.error || ''}`);
  }
  return res.data;
}

// ---------- 画像生成（LLM 或纯本地启发式） ----------

const TOPIC_KEYWORDS: Array<{ label: string; re: RegExp }> = [
  { label: '人工智能/大模型', re: /AI|大模型|LLM|机器学习|深度学习|神经网络|GPT|推理|Agent/i },
  { label: '编程与软件工程', re: /编程|代码|React|Vue|Python|TypeScript|JavaScript|算法|后端|前端|Docker|Linux|架构|分布式|数据库/i },
  { label: '数学与基础科学', re: /数学|线性代数|微积分|概率|物理|量子|化学|生物|几何|统计/i },
  { label: '数码与消费决策', re: /手机|笔记本|显卡|耳机|相机|键盘|数码|选购|性价比/i },
  { label: '历史与人文社科', re: /历史|哲学|文学|社会学|心理|经济|金融|文化|政治/i },
  { label: '职场与升学', re: /职场|求职|面试|考研|留学|考公|管理|简历/i },
  { label: '健康与生活方式', re: /健康|医学|健身|饮食|睡眠|运动/i },
];

export function buildHeuristicProfile(samples: AccountSamples): string {
  const titles = [
    ...samples.collections.flatMap((c) => c.items.map((i) => i.title)),
    ...samples.votes.map((v) => v.title),
  ].filter(Boolean);
  const scores = TOPIC_KEYWORDS.map((t) => ({
    label: t.label,
    count: titles.filter((title) => t.re.test(title)).length,
  }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count);
  const top = scores.slice(0, 4);
  const followeeNames = samples.followees.slice(0, 12).map((f) => f.name).filter(Boolean);
  const domains = top.length ? top.map((t) => t.label).join('、') : '综合知识与经验分享';
  return `【核心关注领域】
主要关注 ${domains} 方向，共分析收藏 ${samples.collections.reduce((n, c) => n + c.items.length, 0)} 条、点赞 ${samples.votes.length} 条与关注答主 ${samples.followees.length} 位。

【偏好的内容深度与表达风格】
偏好信息密度高、逻辑清晰、有第一手实践或原理解析的内容；${followeeNames.length ? `关注了 ${followeeNames.join('、')} 等答主，倾向长期跟踪优质创作者。` : '倾向阅读结构化的长文与深度回答。'}

【明确反感的内容类型】
商业带货软文、MCN 好物卡片、文末引流公众号、编造经历与情绪宣泄类故事，以及明显过时的软件教程与选购攻略。

（本档案由本地规则根据账号样本自动生成；配置 LLM 后可重新生成更精细的画像。）`;
}

export async function generateProfileFromSamples(
  samples: AccountSamples,
  llmClient: LlmClient | null | undefined,
  now: number = Date.now(),
): Promise<{ text: string; usedLlm: boolean }> {
  const summaryInput: ProfileSummaryInput = {
    collectionTitles: samples.collections.flatMap((c) => c.items.map((i) => i.title)),
    voteTitles: samples.votes.map((v) => v.title),
    followees: samples.followees.map((f) => ({ name: f.name, headline: f.headline })),
  };
  if (llmClient) {
    try {
      const text = await llmClient.complete(
        buildProfileSummarySystemPrompt(),
        buildProfileSummaryUserPrompt(summaryInput),
        { timeoutMs: 20000, temperature: 0.3 },
      );
      if (text && text.trim().length > 30) {
        return { text: text.trim().slice(0, 1400), usedLlm: true };
      }
    } catch {
      // fall through to heuristic
    }
  }
  return { text: buildHeuristicProfile(samples), usedLlm: false };
}

async function storeSamplesAndStats(
  samples: AccountSamples,
  stats: AccountSyncStats,
): Promise<void> {
  const db = await ensureDbReady();
  await db.setUserProfileValue('account_samples', samples);
  await db.setUserProfileValue('account_sync_stats', stats);
}

export async function getAccountSyncStats(): Promise<AccountSyncStats | undefined> {
  const db = await ensureDbReady();
  return db.getUserProfileValue<AccountSyncStats>('account_sync_stats');
}

export async function getStoredSamples(): Promise<AccountSamples | undefined> {
  const db = await ensureDbReady();
  return db.getUserProfileValue<AccountSamples>('account_samples');
}

async function upsertWhitelistAuthors(
  followees: Array<{ authorId: string; urlToken: string; name: string; headline: string }>,
  now: number,
): Promise<void> {
  if (!followees.length) return;
  const db = await ensureDbReady();
  const existing = await db.getAuthors(followees.map((f) => f.authorId));
  const map = new Map(existing.map((p) => [p.authorId, p]));
  const toPut: AuthorProfile[] = [];
  for (const f of followees) {
    if (!f.authorId) continue;
    const prev = map.get(f.authorId);
    toPut.push({
      authorId: f.authorId,
      urlToken: f.urlToken || prev?.urlToken || '',
      name: f.name || prev?.name || '',
      headline: f.headline || prev?.headline || '',
      status: 'whitelist',
      adStrikeCount: prev?.adStrikeCount || 0,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      deletedAt: null,
    });
  }
  await db.bulkPutAuthors(toPut);
}

/**
 * 串行限频同步知乎收藏夹 / 点赞 / 关注列表，保存样本并提炼《个人兴趣与偏好档案》。
 */
export async function syncZhihuAccount(opts: AccountSyncOptions = {}): Promise<{
  ok: boolean;
  stats?: AccountSyncStats;
  error?: string;
  profileUpdated?: boolean;
  usedLlm?: boolean;
}> {
  const nowFn = opts.now || (() => Date.now());
  const requestSlot =
    opts.requestSlot ||
    (() =>
      acquireRateSlot({
        sleep: opts.sleep,
        now: nowFn,
      }));
  const maxCollectionItems = opts.maxCollectionItems ?? 300;
  const maxVotes = opts.maxVotes ?? 150;
  const maxFollowees = opts.maxFollowees ?? 300;
  const maxPerCollection = opts.maxPerCollection ?? 30;

  const startNow = nowFn();
  const progress = (p: Partial<AccountSyncProgress>) =>
    emitProgress(opts, {
      running: p.running ?? true,
      stage: p.stage || 'init',
      current: p.current ?? 0,
      total: p.total ?? 0,
      message: p.message || '',
      error: p.error,
      finishedAt: p.finishedAt,
    });

  try {
    await progress({ stage: 'me', message: '正在获取知乎账号信息…' });
    const me = await fetchJson('/api/v4/me', opts, requestSlot);
    const urlToken = String(me?.url_token || me?.id || '').trim();
    if (!urlToken) {
      throw new SyncAbortError('无法解析当前用户 url_token，请确认已登录知乎');
    }

    const samples: AccountSamples = {
      collections: [],
      votes: [],
      followees: [],
      collectedAt: nowFn(),
      source: 'api',
    };

    // ---- 收藏夹列表（知乎线上为 /api/v4/members/{token}/favlists，404 时依次降级 self/favlists 与 collections） ----
    await progress({ stage: 'collections', current: 0, total: 0, message: '正在拉取收藏夹列表…' });
    const collectionList: Array<{ id: string; title: string }> = [];
    const seenCollectionIds = new Set<string>();
    const favlistCandidates = [
      `/api/v4/members/${encodeURIComponent(urlToken)}/favlists?offset=0&limit=20`,
      '/api/v4/members/self/favlists?offset=0&limit=20',
      `/api/v4/members/${encodeURIComponent(urlToken)}/collections?offset=0&limit=20`,
    ];
    let collectionsUrl: string | null = favlistCandidates[0];
    let collectionPages = 0;
    while (collectionsUrl && collectionPages < 5) {
      let page: any;
      if (collectionPages === 0) {
        let lastErr: unknown;
        for (const candidateUrl of favlistCandidates) {
          try {
            page = await fetchJson(candidateUrl, opts, requestSlot);
            lastErr = null;
            break;
          } catch (e) {
            lastErr = e;
            if (!(e instanceof SyncAbortError && /HTTP 404/.test(e.message))) {
              throw e;
            }
          }
        }
        if (lastErr) throw lastErr;
      } else {
        page = await fetchJson(collectionsUrl, opts, requestSlot);
      }
      const rows = Array.isArray(page?.data) ? page.data : [];
      for (const row of rows) {
        const id = String(row?.id || '');
        const title = String(row?.title || '未命名收藏夹');
        if (id && !seenCollectionIds.has(id)) {
          seenCollectionIds.add(id);
          collectionList.push({ id, title });
        }
      }
      collectionPages += 1;
      const paging = extractPaging(page);
      if (paging.isEnd || !paging.next || rows.length === 0) break;
      collectionsUrl = paging.next;
    }

    // ---- 收藏夹明细 ----
    let collected = 0;
    const totalCollections = collectionList.length;
    await progress({
      stage: 'collection_items',
      current: 0,
      total: totalCollections,
      message: `发现 ${totalCollections} 个收藏夹，正在限频拉取内容…`,
    });
    for (let ci = 0; ci < collectionList.length; ci++) {
      if (collected >= maxCollectionItems) break;
      const col = collectionList[ci];
      const items: Array<{ title: string; author?: string }> = [];
      let offset = 0;
      let pages = 0;
      const hardLimit = Math.min(maxPerCollection, maxCollectionItems - collected);
      while (items.length < hardLimit && pages < 4) {
        const page = await fetchJson(
          `/api/v4/collections/${encodeURIComponent(col.id)}/items?offset=${offset}&limit=20`,
          opts,
          requestSlot,
        );
        const rows = extractCollectionItems(page);
        if (!rows.length) break;
        let added = 0;
        for (const row of rows) {
          if (items.length >= hardLimit) break;
          const title = extractTitleFromActivity(row);
          if (!title) continue;
          items.push({ title, author: extractAuthorFromActivity(row) || undefined });
          added += 1;
        }
        collected += added;
        offset += rows.length;
        pages += 1;
        const paging = extractPaging(page);
        if (paging.isEnd || rows.length < 20) break;
      }
      samples.collections.push({ title: col.title, items });
      await progress({
        stage: 'collection_items',
        current: ci + 1,
        total: totalCollections,
        message: `已读取收藏夹「${col.title}」(${items.length} 条)`,
      });
    }

    // ---- 点赞 / 近期赞同动态（优先 /api/v3/moments/{token}/activities 并沿 paging.next 游标翻页） ----
    await progress({ stage: 'votes', current: 0, total: maxVotes, message: '正在拉取近期赞同记录…' });
    let votesUrl: string | null = `/api/v3/moments/${encodeURIComponent(urlToken)}/activities?limit=20&desktop=true`;
    let voteOffset = 0;
    let votePages = 0;
    let usingLegacyV4Activities = false;
    while (votesUrl && samples.votes.length < maxVotes && votePages < 10) {
      let page: any;
      try {
        page = await fetchJson(votesUrl, opts, requestSlot);
      } catch (e) {
        if (votePages === 0 && !usingLegacyV4Activities && e instanceof SyncAbortError && /HTTP 404/.test(e.message)) {
          usingLegacyV4Activities = true;
          page = await fetchJson(
            `/api/v4/members/${encodeURIComponent(urlToken)}/activities?offset=0&limit=20`,
            opts,
            requestSlot,
          );
        } else {
          throw e;
        }
      }
      const rows = Array.isArray(page?.data) ? page.data : Array.isArray(page) ? page : [];
      if (!rows.length) break;
      for (const row of rows) {
        const verb = String(row?.verb || '').toUpperCase();
        const isVote = !verb || /VOTE|VOTEUP|VOTE_UP/.test(verb) || row?.target?.type === 'answer' || row?.target?.type === 'article';
        if (!isVote) continue;
        const title = extractTitleFromActivity(row);
        if (!title) continue;
        samples.votes.push({ title, author: extractAuthorFromActivity(row) || undefined });
        if (samples.votes.length >= maxVotes) break;
      }
      voteOffset += rows.length;
      votePages += 1;
      const paging = extractPaging(page);
      if (paging.isEnd) break;
      if (paging.next) {
        votesUrl = paging.next;
      } else if (usingLegacyV4Activities && rows.length >= 20) {
        votesUrl = `/api/v4/members/${encodeURIComponent(urlToken)}/activities?offset=${voteOffset}&limit=20`;
      } else {
        break;
      }
      await progress({
        stage: 'votes',
        current: samples.votes.length,
        total: maxVotes,
        message: `已读取 ${samples.votes.length} 条赞同记录…`,
      });
    }

    // ---- 关注答主 ----
    await progress({ stage: 'followees', current: 0, total: maxFollowees, message: '正在拉取关注答主列表…' });
    let followOffset = 0;
    let followPages = 0;
    while (samples.followees.length < maxFollowees && followPages < 20) {
      const page = await fetchJson(
        `/api/v4/members/${encodeURIComponent(urlToken)}/followees?offset=${followOffset}&limit=20`,
        opts,
        requestSlot,
      );
      const rows = Array.isArray(page?.data) ? page.data : [];
      if (!rows.length) break;
      for (const row of rows) {
        const aid = String(row?.id || row?.url_token || '');
        if (!aid) continue;
        samples.followees.push({
          authorId: aid,
          urlToken: String(row?.url_token || ''),
          name: String(row?.name || ''),
          headline: String(row?.headline || ''),
        });
        if (samples.followees.length >= maxFollowees) break;
      }
      followOffset += rows.length;
      followPages += 1;
      const paging = extractPaging(page);
      if (paging.isEnd || rows.length < 20) break;
      await progress({
        stage: 'followees',
        current: samples.followees.length,
        total: maxFollowees,
        message: `已读取 ${samples.followees.length} 位关注答主…`,
      });
    }

    await upsertWhitelistAuthors(samples.followees, nowFn());

    // ---- 提炼画像 ----
    await progress({ stage: 'profile', message: '正在提炼《个人兴趣与偏好档案》…' });
    const client =
      opts.llmClient !== undefined
        ? opts.llmClient
        : await (async () => {
            const settings = await getSettings(nowFn());
            if (!settings.llm.enabled) return null;
            const { getSecrets } = await import('../../storage/settingsStore');
            const secrets = await getSecrets();
            return new LlmClient({
              baseUrl: settings.llm.baseUrl,
              apiKey: secrets.llmApiKey || '',
              model: settings.llm.model,
              timeoutMs: 20000,
            });
          })();
    const generated = await generateProfileFromSamples(samples, client, nowFn());
    const currentSettings = await getSettings(nowFn());
    await saveSettings(
      {
        profile: {
          text: generated.text,
          profileVersion: (currentSettings.profile.profileVersion || 0) + 1,
          updatedAt: nowFn(),
        },
      },
      nowFn(),
    );

    const stats: AccountSyncStats = {
      collections: samples.collections.length,
      collectionItems: samples.collections.reduce((n, c) => n + c.items.length, 0),
      votes: samples.votes.length,
      followees: samples.followees.length,
      lastSyncedAt: nowFn(),
    };
    await storeSamplesAndStats(samples, stats);
    await progress({
      stage: 'done',
      running: false,
      current: 1,
      total: 1,
      message: `同步完成：${stats.collections} 个收藏夹 / ${stats.collectionItems} 条收藏 / ${stats.votes} 条赞同 / ${stats.followees} 位关注`,
      finishedAt: nowFn(),
    });
    return { ok: true, stats, profileUpdated: true, usedLlm: generated.usedLlm };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await progress({
      stage: 'error',
      running: false,
      message: '同步失败',
      error: message,
      finishedAt: nowFn(),
    });
    void startNow;
    return { ok: false, error: message };
  }
}

// ---------- 签名受限时的页面采集导入接口 ----------

export interface PageCollectedSample {
  title: string;
  author?: string;
  url?: string;
  kind?: 'collection' | 'vote';
}

export async function importCollectedSamples(
  items: PageCollectedSample[],
  opts: { llmClient?: LlmClient | null; now?: () => number } = {},
): Promise<{ ok: boolean; count: number; profileUpdated: boolean; error?: string }> {
  const now = (opts.now || (() => Date.now()))();
  const clean = (items || [])
    .filter((i) => i && typeof i.title === 'string' && i.title.trim().length > 0)
    .map((i) => ({ title: i.title.trim().slice(0, 120), author: i.author?.trim(), kind: i.kind || 'collection' }));
  if (!clean.length) {
    return { ok: false, count: 0, profileUpdated: false, error: '当前页面未采集到有效内容标题' };
  }
  const prev = (await getStoredSamples()) || {
    collections: [],
    votes: [],
    followees: [],
    collectedAt: 0,
    source: 'page' as const,
  };
  const samples: AccountSamples = {
    collections: prev.collections.map((c) => ({ title: c.title, items: [...c.items] })),
    votes: [...prev.votes],
    followees: [...prev.followees],
    collectedAt: now,
    source: 'page',
  };
  const collectionItems = clean.filter((c) => c.kind !== 'vote').map((c) => ({ title: c.title, author: c.author }));
  const voteItems = clean.filter((c) => c.kind === 'vote').map((c) => ({ title: c.title, author: c.author }));
  if (collectionItems.length) {
    samples.collections.push({ title: `页面辅助采集 ${new Date(now).toLocaleDateString()}`, items: collectionItems });
  }
  samples.votes.push(...voteItems);

  const generated = await generateProfileFromSamples(samples, opts.llmClient ?? null, now);
  const currentSettings = await getSettings(now);
  await saveSettings(
    {
      profile: {
        text: generated.text,
        profileVersion: (currentSettings.profile.profileVersion || 0) + 1,
        updatedAt: now,
      },
    },
    now,
  );
  const stats: AccountSyncStats = {
    collections: samples.collections.length,
    collectionItems: samples.collections.reduce((n, c) => n + c.items.length, 0),
    votes: samples.votes.length,
    followees: samples.followees.length,
    lastSyncedAt: now,
  };
  await storeSamplesAndStats(samples, stats);
  return { ok: true, count: clean.length, profileUpdated: true };
}

// ---------- 增量修订画像 ----------

const BEHAVIOR_LABEL: Record<string, string> = {
  vote_up: '赞同',
  favorite: '收藏',
  follow_author: '关注答主',
  expand_full: '展开全文',
  long_dwell: '长时阅读',
  quick_skip: '快速划走',
  block_author: '拉黑作者',
  mark_ad_outdated: '标记广告/过时',
  false_positive_release: '误杀放行（正反馈）',
};

export function summarizeFeedbackEvents(events: BehaviorEvent[]): string {
  if (!events.length) return '';
  const counts = new Map<string, number>();
  const lines: string[] = [];
  for (const ev of events) {
    const label = BEHAVIOR_LABEL[ev.type] || ev.type;
    counts.set(label, (counts.get(label) || 0) + 1);
    if (ev.uid) lines.push(`- ${label}: ${ev.uid}${ev.detail ? ` (${ev.detail})` : ''}`);
  }
  const summary = Array.from(counts.entries())
    .map(([k, v]) => `${k}×${v}`)
    .join('、');
  return `统计：${summary}\n明细：\n${lines.slice(0, 60).join('\n')}`;
}

export async function reviseProfileFromFeedback(opts: {
  llmClient?: LlmClient | null;
  now?: () => number;
} = {}): Promise<{ ok: boolean; text?: string; error?: string; usedLlm?: boolean }> {
  const now = (opts.now || (() => Date.now()))();
  const db = await ensureDbReady();
  const events = await db.getRecentBehaviorEvents(60);
  const settings = await getSettings(now);
  if (!events.length) return { ok: false, error: '暂无足够的行为反馈记录' };

  let client = opts.llmClient;
  if (client === undefined) {
    if (settings.llm.enabled && settings.llm.baseUrl && settings.llm.model) {
      const { getSecrets } = await import('../../storage/settingsStore');
      const secrets = await getSecrets();
      client = new LlmClient({
        baseUrl: settings.llm.baseUrl,
        apiKey: secrets.llmApiKey || '',
        model: settings.llm.model,
        timeoutMs: 20000,
      });
    } else {
      client = null;
    }
  }
  if (!client) {
    return { ok: false, error: '未启用 LLM，无法自动增量修订；可在档案文本框中手动编辑' };
  }
  try {
    const text = await client.complete(
      buildProfileRevisionSystemPrompt(),
      buildProfileRevisionUserPrompt(settings.profile.text, summarizeFeedbackEvents(events)),
      { timeoutMs: 20000, temperature: 0.3 },
    );
    if (!text || text.trim().length < 30) {
      return { ok: false, error: 'LLM 返回的画像内容过短，已放弃覆盖' };
    }
    const trimmed = text.trim().slice(0, 1400);
    await saveSettings(
      {
        profile: {
          text: trimmed,
          profileVersion: (settings.profile.profileVersion || 0) + 1,
          updatedAt: now,
        },
      },
      now,
    );
    await db.addBehaviorEvent({ type: 'feedback_revision', detail: `events=${events.length}`, createdAt: now });
    return { ok: true, text: trimmed, usedLlm: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function buildProfilePromptPreview(settings: Settings): string {
  return settings.profile.text || '';
}
