import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { FilterCategory, FilteredLog } from '../../types/feed';
import type { TodayStats } from '../../types/messages';
import type { SessionStats } from '../../storage/sessionState';
import {
  isZhihuDarkTheme,
  notifyAiReleasedFromDrawer,
  onAiFoldStateChanged,
  onStatsChanged,
} from './events';
import { getAiFoldState, setAiFoldAll } from '../cardEnhancer';
import drawerCss from './styles.css?inline';

type TabKey = 'all' | 'ads' | 'ai' | 'outdated' | 'yanxuan' | 'blacklist';

const TABS: Array<{ key: TabKey; label: string; categories?: FilterCategory[] }> = [
  { key: 'all', label: '全部' },
  { key: 'ads', label: '带货广告', categories: ['AD_EXPLICIT', 'AD_COMMERCE_CARD', 'AD_STEALTH'] },
  { key: 'ai', label: 'AI 回答', categories: ['AI_GENERATED_SLOP'] },
  { key: 'outdated', label: '过时教程', categories: ['OUTDATED_TUTORIAL'] },
  { key: 'yanxuan', label: '盐选低质', categories: ['YANXUAN_PAID', 'LOW_QUALITY'] },
  { key: 'blacklist', label: '黑名单', categories: ['BLACKLIST_AUTHOR', 'BLACKLIST_KEYWORD'] },
];

const CATEGORY_LABEL: Record<FilterCategory, string> = {
  AD_EXPLICIT: '明广',
  AD_COMMERCE_CARD: '好物卡片',
  AD_STEALTH: '隐性软广',
  YANXUAN_PAID: '盐选付费',
  OUTDATED_TUTORIAL: '过时教程',
  AI_GENERATED_SLOP: 'AI 回答',
  LOW_QUALITY: '低分/低质',
  BLACKLIST_AUTHOR: '拉黑作者',
  BLACKLIST_KEYWORD: '屏蔽词',
  DUPLICATE_SEEN: '已读去重',
};

const CATEGORY_STYLE: Record<FilterCategory, string> = {
  AD_EXPLICIT: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  AD_COMMERCE_CARD: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  AD_STEALTH: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30',
  YANXUAN_PAID: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
  OUTDATED_TUTORIAL: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  AI_GENERATED_SLOP: 'bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-500/15 dark:text-pink-300 dark:border-pink-500/30',
  LOW_QUALITY: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-700/50 dark:text-slate-300 dark:border-slate-600',
  BLACKLIST_AUTHOR: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-700/50 dark:text-slate-200 dark:border-slate-600',
  BLACKLIST_KEYWORD: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-700/50 dark:text-slate-200 dark:border-slate-600',
  DUPLICATE_SEEN: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-700/50 dark:text-slate-400 dark:border-slate-600',
};

const STAGE_LABEL: Record<string, string> = {
  L1_HARD: 'L1 硬过滤',
  L2_AUTOBAN: 'L2 Auto-Ban',
  L2_LOCAL_ML: 'L2 本机判别',
  L3_LLM: 'L3 LLM',
  USER_MANUAL: '手动标 AI',
};

interface StatsResponse {
  ok: boolean;
  today?: TodayStats;
  session?: SessionStats;
  cooldownUntil?: number;
}

function emptyCats(): Record<FilterCategory, number> {
  return {
    AD_EXPLICIT: 0,
    AD_COMMERCE_CARD: 0,
    AD_STEALTH: 0,
    YANXUAN_PAID: 0,
    OUTDATED_TUTORIAL: 0,
    AI_GENERATED_SLOP: 0,
    LOW_QUALITY: 0,
    BLACKLIST_AUTHOR: 0,
    BLACKLIST_KEYWORD: 0,
    DUPLICATE_SEEN: 0,
  };
}

function formatTime(unixSeconds?: number): string {
  if (!unixSeconds || unixSeconds <= 0) return '';
  const d = new Date(unixSeconds * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function isClickableWebUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url) && !/^https?:\/\/api\.zhihu\.com\//i.test(url);
}

function canBlockAuthor(log: FilteredLog): boolean {
  if (log.category === 'AD_EXPLICIT') return false;
  if (!log.authorId) return false;
  if (log.authorId.startsWith('ad_brand_')) return false;
  if (!log.authorUrlToken && (log.authorName === '匿名用户' || log.authorName === '广告推广' || log.authorId === 'author_1bkr8y8')) {
    return false;
  }
  return true;
}

async function sendMessage<T = any>(msg: Record<string, unknown>): Promise<T | null> {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return null;
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch {
    return null;
  }
}

function useZhihuDarkTheme(): boolean {
  const [dark, setDark] = useState<boolean>(() => isZhihuDarkTheme());
  useEffect(() => {
    const update = () => setDark(isZhihuDarkTheme());
    const mo = new MutationObserver(update);
    try {
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-zc-theme'] });
      if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    } catch {
      // ignore
    }
    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql.addEventListener('change', update);
    } catch {
      // ignore
    }
    // delayed re-check after cardEnhancer applies zc-theme-dark
    const t = setTimeout(update, 50);
    return () => {
      mo.disconnect();
      try {
        mql?.removeEventListener('change', update);
      } catch {
        // ignore
      }
      clearTimeout(t);
    };
  }, []);
  return dark;
}

export function FloatingDrawer(): React.ReactElement {
  const isDark = useZhihuDarkTheme();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('all');
  const [logs, setLogs] = useState<FilteredLog[]>([]);
  const [logging, setLogging] = useState(false);
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);
  const [todayStats, setTodayStats] = useState<TodayStats | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [aiFoldState, setAiFoldState] = useState<{ folded: boolean; count: number; isQuestionPage: boolean }>(() => {
    const s = getAiFoldState();
    return { folded: s.folded, count: 0, isQuestionPage: s.isQuestionPage };
  });

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const fetchStats = useCallback(async () => {
    const res = await sendMessage<StatsResponse>({ type: 'GET_STATS' });
    if (res?.ok) {
      if (res.session) setSessionStats(res.session);
      if (res.today) setTodayStats(res.today);
      setCooldownUntil(res.cooldownUntil || 0);
    }
  }, []);

  const fetchLogs = useCallback(async () => {
    setLogging(true);
    const res = await sendMessage<{ ok: boolean; logs: FilteredLog[] }>({
      type: 'GET_FILTERED_LOGS',
      payload: { limit: 200 },
    });
    if (res?.ok && Array.isArray(res.logs)) setLogs(res.logs);
    setLogging(false);
  }, []);

  useEffect(() => {
    void fetchStats();
    void fetchLogs();
    const off = onStatsChanged(() => {
      void fetchStats();
      void fetchLogs();
    });
    const offFold = onAiFoldStateChanged((st) => setAiFoldState(st));
    const onRevision = () => {
      showToast('已累计 30 条强反馈，可前往设置页增量更新兴趣画像');
    };
    window.addEventListener('zc:revision-due', onRevision);
    return () => {
      off();
      offFold();
      window.removeEventListener('zc:revision-due', onRevision);
    };
  }, [fetchStats, fetchLogs, showToast]);

  const effectiveStats = useMemo(() => {
    const sessionTotal = sessionStats?.totalBlocked ?? 0;
    const todayTotal = todayStats?.totalBlocked ?? 0;
    const cats = emptyCats();
    if (sessionStats && sessionTotal >= todayTotal) {
      for (const k of Object.keys(cats) as FilterCategory[]) {
        cats[k] = sessionStats.byCategory?.[k] || 0;
      }
      return {
        total: sessionTotal,
        cats,
        llmDegraded: sessionStats.llmDegraded,
        llmDegradedReason: sessionStats.llmDegradedReason,
      };
    }
    if (todayStats) {
      for (const k of Object.keys(cats) as FilterCategory[]) cats[k] = todayStats.byCategory?.[k] || 0;
      return {
        total: todayTotal,
        cats,
        llmDegraded: todayStats.llmDegraded,
        llmDegradedReason: todayStats.llmDegradedReason,
      };
    }
    return { total: 0, cats, llmDegraded: false, llmDegradedReason: undefined as string | undefined };
  }, [sessionStats, todayStats]);

  const adsCount =
    effectiveStats.cats.AD_EXPLICIT + effectiveStats.cats.AD_COMMERCE_CARD + effectiveStats.cats.AD_STEALTH;
  const aiCount = effectiveStats.cats.AI_GENERATED_SLOP || 0;
  const oldCount = effectiveStats.cats.OUTDATED_TUTORIAL;
  const lowCount = effectiveStats.cats.YANXUAN_PAID + effectiveStats.cats.LOW_QUALITY;

  const filteredLogs = useMemo(() => {
    const tab = TABS.find((t) => t.key === activeTab);
    if (!tab?.categories) return logs;
    const set = new Set(tab.categories);
    return logs.filter((l) => set.has(l.category));
  }, [logs, activeTab]);

  const handleRelease = useCallback(
    async (log: FilteredLog) => {
      setBusyUid(log.uid);
      const res = await sendMessage<{ ok: boolean; revisionDue?: boolean }>({
        type: 'RELEASE_BLOCKED',
        payload: { uid: log.uid },
      });
      setBusyUid(null);
      if (res?.ok) {
        setLogs((prev) => prev.filter((l) => l.uid !== log.uid));
        if (log.category === 'AI_GENERATED_SLOP') {
          notifyAiReleasedFromDrawer(log.uid);
          showToast('已取消 AI 标记并放行');
        } else {
          showToast('已误杀放行，并记为正反馈');
        }
        void fetchStats();
        if (res.revisionDue) showToast('已累计 30 条反馈，可前往设置页增量修订画像');
      } else {
        showToast('操作失败，请稍后重试');
      }
    },
    [fetchStats, showToast],
  );

  const handleBlockAuthor = useCallback(
    async (log: FilteredLog) => {
      setBusyUid(log.uid);
      const res = await sendMessage<{ ok: boolean }>({
        type: 'BLACKLIST_AUTHOR',
        payload: {
          authorId: log.authorId,
          urlToken: log.authorUrlToken,
          name: log.authorName,
          reason: '回收站永久拉黑',
        },
      });
      setBusyUid(null);
      if (res?.ok) {
        setLogs((prev) => prev.filter((l) => l.authorId !== log.authorId));
        showToast(`已永久拉黑作者「${log.authorName}」`);
        void fetchStats();
      } else {
        showToast('拉黑失败，请稍后重试');
      }
    },
    [fetchStats, showToast],
  );

  return (
    <div
      className={`zc-ui ${isDark ? 'dark' : ''} pointer-events-none fixed inset-0 font-sans text-slate-900 dark:text-slate-100`}
      style={{
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      }}
    >
      {/* Floating capsules */}
      <div className="pointer-events-none fixed bottom-5 right-5 z-10 flex items-center gap-2">
        {(aiFoldState.isQuestionPage || aiFoldState.count > 0) && (
          <button
            type="button"
            data-zc-ai-fold-toggle
            onClick={() => {
              const next = !aiFoldState.folded;
              setAiFoldAll(next);
              showToast(next ? '已一键折叠本页 AI 回答' : '已展开本页 AI 回答');
            }}
            className={`pointer-events-auto flex items-center gap-1.5 rounded-full border px-3.5 py-2.5 text-[12px] font-semibold shadow-lg transition hover:scale-[1.02] active:scale-[0.99] ${
              aiFoldState.folded
                ? 'border-pink-400/50 bg-pink-600 text-white shadow-pink-600/35'
                : 'border-slate-200 bg-white/95 text-slate-700 hover:border-pink-300 hover:text-pink-700 dark:border-slate-700 dark:bg-slate-800/95 dark:text-slate-200'
            }`}
            title="一键折叠或展开当前页识别/标记的 AI 回答"
          >
            <span>🤖</span>
            <span>{aiFoldState.folded ? '已折AI' : '折叠AI'}</span>
            <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] leading-none">
              {aiFoldState.count}
            </span>
          </button>
        )}
        <button
          type="button"
          data-zc-capsule
          onClick={() => {
            setOpen((v) => !v);
            if (!open) {
              void fetchStats();
              void fetchLogs();
            }
          }}
          className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/20 bg-gradient-to-r from-indigo-600 via-violet-600 to-purple-600 px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_10px_30px_-6px_rgba(79,70,229,0.65)] ring-1 ring-black/5 transition hover:scale-[1.02] hover:shadow-[0_14px_36px_-6px_rgba(79,70,229,0.8)] active:scale-[0.99]"
          title={effectiveStats.llmDegraded ? `LLM 已降级：${effectiveStats.llmDegradedReason || '本地规则排序中'}` : '打开拦截回收站'}
        >
          <span className="text-[15px] leading-none">🛡️</span>
          <span className="leading-none">已拦 {effectiveStats.total}</span>
          <span className="rounded-full bg-white/20 px-2 py-1 text-[11px] font-medium leading-none">
            广{adsCount} · AI{aiCount} · 旧{oldCount} · 低{lowCount}
          </span>
          {effectiveStats.llmDegraded && (
            <span
              data-zc-degraded-dot
              className="ml-0.5 inline-block h-2 w-2 rounded-full bg-amber-300 ring-2 ring-amber-300/40"
            />
          )}
          {cooldownUntil > Date.now() && (
            <span className="rounded-full bg-amber-400/90 px-1.5 py-0.5 text-[10px] font-bold text-amber-950" title="知乎接口风控冷却中">
              冷却
            </span>
          )}
        </button>
      </div>

      {/* Backdrop */}
      <div
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-20 bg-slate-950/30 backdrop-blur-[1px] transition-opacity duration-200 ${
          open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />

      {/* Drawer panel */}
      <aside
        data-zc-drawer
        className={`fixed right-0 top-0 z-30 flex h-full w-[400px] max-w-[94vw] flex-col overflow-hidden border-l border-slate-200/80 bg-white shadow-[-18px_0_50px_-20px_rgba(15,23,42,0.35)] transition-transform duration-300 ease-out dark:border-slate-700/80 dark:bg-slate-900 ${
          open ? 'pointer-events-auto translate-x-0' : 'pointer-events-none translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="relative overflow-hidden border-b border-slate-200/80 bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-600 px-5 pb-4 pt-5 text-white dark:border-slate-700/80">
          <div className="pointer-events-none absolute -right-10 -top-14 h-36 w-36 rounded-full bg-white/10 blur-2xl" />
          <div className="flex items-start justify-between">
            <div>
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-indigo-100/90">
                <span>ZHIHU CURATOR</span>
                {effectiveStats.llmDegraded && (
                  <span className="rounded-full bg-amber-400/90 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
                    LLM 降级
                  </span>
                )}
              </div>
              <h2 className="mt-1 text-lg font-bold tracking-tight">拦截回收站</h2>
              <p className="mt-0.5 text-xs text-indigo-100/85">
                今日已拦 {effectiveStats.total} 条 · 放行 {sessionStats?.totalPassed ?? todayStats?.totalPassed ?? 0} 条 · 记录 {logs.length} 条
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void fetchStats();
                  void fetchLogs();
                }}
                className="rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/25"
                title="刷新"
              >
                ↻ 刷新
              </button>
              <button
                type="button"
                data-zc-drawer-close
                onClick={() => setOpen(false)}
                className="rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/25"
                title="关闭"
              >
                ✕
              </button>
            </div>
          </div>
          {/* Mini stat cards */}
          <div className="mt-4 grid grid-cols-4 gap-2">
            <div className="rounded-xl bg-white/12 px-2.5 py-2 ring-1 ring-white/15">
              <div className="text-[10px] text-indigo-100/80">带货广告</div>
              <div className="mt-0.5 text-base font-bold leading-none">{adsCount}</div>
            </div>
            <div className="rounded-xl bg-white/12 px-2.5 py-2 ring-1 ring-white/15">
              <div className="text-[10px] text-indigo-100/80">AI 回答</div>
              <div className="mt-0.5 text-base font-bold leading-none">{aiCount}</div>
            </div>
            <div className="rounded-xl bg-white/12 px-2.5 py-2 ring-1 ring-white/15">
              <div className="text-[10px] text-indigo-100/80">过时教程</div>
              <div className="mt-0.5 text-base font-bold leading-none">{oldCount}</div>
            </div>
            <div className="rounded-xl bg-white/12 px-2.5 py-2 ring-1 ring-white/15">
              <div className="text-[10px] text-indigo-100/80">盐选/低质</div>
              <div className="mt-0.5 text-base font-bold leading-none">{lowCount}</div>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-200/80 bg-slate-50/80 px-3 py-2 dark:border-slate-700/80 dark:bg-slate-900/60">
          {TABS.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                data-zc-tab={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Log list */}
        <div className="zc-drawer-scroll flex-1 overflow-y-auto bg-slate-50/60 px-4 py-4 dark:bg-slate-950/40">
          {logging && logs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">加载中…</div>
          ) : filteredLogs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-2xl dark:bg-emerald-500/10">
                ✨
              </div>
              <div className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">暂无拦截记录</div>
              <div className="mt-1 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
                当前分类下没有待处理条目，推荐流很干净。
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredLogs.map((log) => {
                const busy = busyUid === log.uid;
                const createdLabel = formatTime(log.createdAt);
                const updatedLabel = formatTime(log.updatedAt);
                const clickable = isClickableWebUrl(log.url);
                const allowBlockAuthor = canBlockAuthor(log);
                return (
                  <article
                    key={log.uid}
                    data-zc-log-item
                    className="group rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-sm transition hover:border-indigo-200 hover:shadow-md dark:border-slate-700/70 dark:bg-slate-900 dark:hover:border-indigo-500/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      {clickable ? (
                        <a
                          href={log.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-slate-800 transition hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-300"
                          title={log.title}
                        >
                          {log.title || '无标题'}
                        </a>
                      ) : (
                        <span
                          className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-slate-800 dark:text-slate-100"
                          title={log.title}
                        >
                          {log.title || '知乎商业推广'}
                        </span>
                      )}
                      <span
                        className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                          CATEGORY_STYLE[log.category] || CATEGORY_STYLE.LOW_QUALITY
                        }`}
                      >
                        {CATEGORY_LABEL[log.category] || log.category}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 dark:text-slate-500">
                      <span className="font-medium text-slate-500 dark:text-slate-400">{log.authorName || '未知作者'}</span>
                      <span className="text-slate-300 dark:text-slate-600">·</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        {STAGE_LABEL[log.stage] || log.stage}
                      </span>
                      {createdLabel && (
                        <>
                          <span className="text-slate-300 dark:text-slate-600">·</span>
                          <span>
                            创建 {createdLabel}
                            {updatedLabel && updatedLabel !== createdLabel ? ` / 更新 ${updatedLabel}` : ''}
                          </span>
                        </>
                      )}
                    </div>

                    <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs leading-relaxed text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                      {log.reason || '命中过滤规则'}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        data-zc-action="release"
                        disabled={busy}
                        onClick={() => void handleRelease(log)}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
                      >
                        {log.category === 'AI_GENERATED_SLOP' ? '取消AI标记并放行' : '误杀放行'}
                      </button>
                      {allowBlockAuthor && (
                        <button
                          type="button"
                          data-zc-action="block-author"
                          disabled={busy}
                          onClick={() => void handleBlockAuthor(log)}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
                        >
                          永久拉黑作者
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200/80 bg-white px-4 py-2.5 text-[11px] text-slate-400 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-500">
          数据仅保存在本机 IndexedDB · 已读 7 天去重 · 支持多端同步
        </div>
      </aside>

      {/* Toast */}
      {toast && (
        <div className="pointer-events-auto fixed bottom-20 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-xl ring-1 ring-white/10 dark:bg-slate-100 dark:text-slate-900">
          {toast}
        </div>
      )}
    </div>
  );
}

export function mountFloatingDrawer(): void {
  if (document.getElementById('zc-floating-root')) return;
  const host = document.createElement('div');
  host.id = 'zc-floating-root';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = drawerCss;
  shadow.appendChild(style);
  const container = document.createElement('div');
  container.id = 'zc-drawer-root';
  container.style.cssText = 'pointer-events:none;';
  shadow.appendChild(container);
  (document.body || document.documentElement).appendChild(host);
  const root = createRoot(container);
  root.render(<FloatingDrawer />);
}
