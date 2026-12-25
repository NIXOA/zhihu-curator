import React, { useCallback, useEffect, useState } from 'react';
import type { AccountSyncStats, DailyBudgetState, Settings } from '../types/settings';
import type { SyncStatus, TodayStats } from '../types/messages';
import type { SessionStats } from '../storage/sessionState';

interface PopupState {
  settings: Settings;
  sessionStats: SessionStats;
  today: TodayStats;
  syncStatus: SyncStatus;
  revisionDue: boolean;
  accountStats: AccountSyncStats | null;
  dailyBudget: DailyBudgetState | null;
}

async function send<T = any>(msg: Record<string, unknown>): Promise<T> {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return { ok: false } as T;
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) } as T;
  }
}

function formatTime(ts?: number): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

export function PopupApp(): React.ReactElement {
  const [state, setState] = useState<PopupState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 2600);
  }, []);

  const load = useCallback(async () => {
    const res = await send<any>({ type: 'GET_POPUP_STATE' });
    if (res?.ok) {
      setState({
        settings: res.settings,
        sessionStats: res.sessionStats,
        today: res.today,
        syncStatus: res.syncStatus,
        revisionDue: Boolean(res.revisionDue),
        accountStats: res.accountStats || null,
        dailyBudget: res.dailyBudget || null,
      });
      setError(null);
    } else {
      setError(res?.error || '无法读取插件状态，请重新打开弹窗');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleEnabled = async (checked: boolean) => {
    if (!state) return;
    setState({ ...state, settings: { ...state.settings, enabled: checked } });
    const res = await send<any>({ type: 'SAVE_SETTINGS', payload: { enabled: checked } });
    if (!res?.ok) {
      showToast(res?.error || '保存失败');
    } else {
      showToast(checked ? '推荐算法已启用' : '推荐算法已暂停');
    }
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    const res = await send<any>({ type: 'SYNC_NOW' });
    setSyncing(false);
    if (res?.ok) {
      showToast('多端同步完成');
      await load();
    } else {
      showToast(res?.error || '同步失败');
    }
  };

  if (!state) {
    return (
      <div className="flex h-[320px] w-[380px] items-center justify-center bg-slate-50">
        {error ? (
          <div className="px-6 text-center text-xs text-rose-600">{error}</div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
            <span className="text-xs text-slate-500">加载中…</span>
          </div>
        )}
      </div>
    );
  }

  const { settings, today, sessionStats, syncStatus, dailyBudget } = state;
  const ads =
    (today.byCategory.AD_EXPLICIT || 0) +
    (today.byCategory.AD_COMMERCE_CARD || 0) +
    (today.byCategory.AD_STEALTH || 0);
  const aiSlop = today.byCategory.AI_GENERATED_SLOP || 0;
  const outdated = today.byCategory.OUTDATED_TUTORIAL || 0;
  const yanxuanLow = (today.byCategory.YANXUAN_PAID || 0) + (today.byCategory.LOW_QUALITY || 0);
  const blacklist =
    (today.byCategory.BLACKLIST_AUTHOR || 0) +
    (today.byCategory.BLACKLIST_KEYWORD || 0) +
    (today.byCategory.DUPLICATE_SEEN || 0);
  const breakdown = [
    { label: '带货广告', value: ads, bar: 'bg-rose-500', chip: 'bg-rose-50 text-rose-600' },
    { label: 'AI 回答', value: aiSlop, bar: 'bg-pink-500', chip: 'bg-pink-50 text-pink-600' },
    { label: '过时教程', value: outdated, bar: 'bg-amber-500', chip: 'bg-amber-50 text-amber-600' },
    { label: '盐选低质', value: yanxuanLow, bar: 'bg-violet-500', chip: 'bg-violet-50 text-violet-600' },
    { label: '黑名单/去重', value: blacklist, bar: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600' },
  ];
  const maxCount = Math.max(1, ...breakdown.map((b) => b.value));
  const quota = syncStatus?.chromeQuota;
  const usedKb = quota ? quota.bytesInUse / 1024 : 0;
  const quotaPercent = Math.min(100, Math.round((usedKb / 100) * 1000) / 10);
  const llmDegraded = today.llmDegraded || sessionStats.llmDegraded;
  const cooldownActive = today.cooldownUntil > Date.now();
  const syncProviderLabel =
    syncStatus?.byosProvider === 'webdav'
      ? 'WebDAV'
      : syncStatus?.byosProvider === 'gist'
        ? 'GitHub Gist'
        : settings.sync.chromeSyncEnabled
          ? 'Chrome Sync'
          : '未启用';

  return (
    <div className="w-[380px] bg-slate-50 p-3.5 text-slate-900">
      {/* Header */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-600 p-4 text-white shadow-lg shadow-indigo-500/25">
        <div className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/10 blur-2xl" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="../icons/icon128.png" alt="" className="h-10 w-10 rounded-xl shadow-md" />
            <div>
              <div className="text-[15px] font-extrabold tracking-tight">Zhihu Curator</div>
              <div className="text-[11px] text-indigo-100/85">知乎自定义推荐算法 · v2.0</div>
            </div>
          </div>
          <button
            type="button"
            data-testid="popup-enabled-toggle"
            role="switch"
            aria-checked={settings.enabled}
            onClick={() => void toggleEnabled(!settings.enabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
              settings.enabled ? 'bg-white/95' : 'bg-white/25'
            }`}
            title={settings.enabled ? '点击暂停推荐算法' : '点击启用推荐算法'}
          >
            <span
              className={`inline-block h-[18px] w-[18px] transform rounded-full shadow transition-transform ${
                settings.enabled ? 'translate-x-[22px] bg-indigo-600' : 'translate-x-[3px] bg-white'
              }`}
            />
          </button>
        </div>
        <div className="relative mt-3 flex items-center gap-2 text-[11px] font-medium">
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 ${settings.enabled ? 'bg-white/15' : 'bg-black/20'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${settings.enabled ? 'bg-emerald-300' : 'bg-slate-300'}`} />
            {settings.enabled ? '运行中' : '已暂停'}
          </span>
          <span className="rounded-full bg-white/15 px-2 py-1">
            {settings.inferenceMode === 'local_server'
              ? '🏠 本机常驻判别'
              : settings.llm.enabled
                ? `L3 · ${settings.llm.model.slice(0, 16)}`
                : 'L1+L2 本地规则'}
          </span>
          {settings.llm.enabled && settings.llm.dailyCallLimit > 0 && (
            <span className="rounded-full bg-white/15 px-2 py-1 tabular-nums">
              预算 {dailyBudget?.calls ?? 0}/{settings.llm.dailyCallLimit}
            </span>
          )}
          {state.revisionDue && (
            <span className="rounded-full bg-amber-300 px-2 py-1 font-bold text-amber-950">画像待更新</span>
          )}
        </div>
      </div>

      {/* Today stats */}
      <div className="mt-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
        <div className="flex items-center justify-between">
          <div className="text-xs font-bold text-slate-700">今日拦截概览</div>
          <div className="text-[10px] font-medium text-slate-400">{today.date}</div>
        </div>
        <div className="mt-2 flex items-end justify-between">
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl font-extrabold tabular-nums tracking-tight text-slate-900">{today.totalBlocked}</span>
            <span className="text-xs font-medium text-slate-500">条已拦截</span>
          </div>
          <span className="rounded-full bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700">
            放行 {today.totalPassed} 条
          </span>
        </div>
        <div className="mt-3 space-y-2">
          {breakdown.map((b) => (
            <div key={b.label} className="flex items-center gap-2.5">
              <span className="w-[72px] shrink-0 text-[11px] font-medium text-slate-500">{b.label}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                <div className={`h-full rounded-full ${b.bar}`} style={{ width: `${Math.max(b.value > 0 ? 6 : 0, Math.round((b.value / maxCount) * 100))}%` }} />
              </div>
              <span className={`w-7 shrink-0 rounded-md py-0.5 text-center text-[11px] font-bold tabular-nums ${b.chip}`}>
                {b.value}
              </span>
            </div>
          ))}
        </div>
        {llmDegraded && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
            ⚠️ LLM 已降级为本地规则排序：{today.llmDegradedReason || sessionStats.llmDegradedReason || '请求超时或接口异常'}
          </div>
        )}
        {cooldownActive && (
          <div className="mt-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-[11px] leading-relaxed text-orange-800">
            🧊 知乎接口风控冷却中，已暂停后台同步与预拉任务
          </div>
        )}
      </div>

      {/* Sync card */}
      <div className="mt-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-700">多端同步</span>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">{syncProviderLabel}</span>
          </div>
          <span className="text-[10px] text-slate-400">上次 {formatTime(syncStatus?.lastSyncAt)}</span>
        </div>
        <div className="mt-2.5 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500"
              style={{ width: `${Math.max(1, quotaPercent)}%` }}
            />
          </div>
          <span className="text-[10px] font-semibold tabular-nums text-slate-500">
            {usedKb.toFixed(1)} / 100 KB
          </span>
        </div>
        {syncStatus?.lastError && (
          <div className="mt-2 line-clamp-2 text-[10px] leading-relaxed text-rose-600">⚠️ {syncStatus.lastError}</div>
        )}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            data-testid="popup-sync-btn"
            onClick={() => void handleSync()}
            disabled={syncing}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:bg-indigo-700 disabled:opacity-60"
          >
            {syncing && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
            {syncing ? '同步中…' : '立即同步'}
          </button>
          <button
            type="button"
            onClick={() => {
              void chrome.runtime.openOptionsPage();
              window.close();
            }}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
          >
            打开设置
          </button>
        </div>
      </div>

      {/* Profile footer */}
      <div className="mt-3 flex items-center justify-between rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-card">
        <div>
          <div className="text-[11px] font-bold text-slate-700">个人兴趣与偏好档案</div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            {settings.profile.text
              ? `v${settings.profile.profileVersion} · ${settings.profile.text.length} 字${state.accountStats ? ` · 同步于 ${formatTime(state.accountStats.lastSyncedAt)}` : ''}`
              : '尚未生成 · 前往设置页一键同步知乎账号'}
          </div>
        </div>
        <button
          type="button"
          data-testid="popup-open-options"
          onClick={() => {
            void chrome.runtime.openOptionsPage();
            window.close();
          }}
          className="shrink-0 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100"
        >
          完整设置 →
        </button>
      </div>

      {toast && (
        <div className="pointer-events-none fixed bottom-3 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
