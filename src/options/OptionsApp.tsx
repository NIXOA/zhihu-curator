import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AccountSyncProgress,
  AccountSyncStats,
  AuthorProfile,
  AuthorStatus,
  CustomKeywordRule,
  DailyBudgetState,
  InferenceMode,
  LlmConfig,
  LocalSecrets,
  LocalServerConfig,
  NoiseRules,
  OneClickAiAction,
  Settings,
  SyncSettings,
  WebDavConfig,
  GistConfig,
} from '../types/settings';
import type { ChromeSyncQuota, SyncStatus } from '../types/messages';

type TabKey = 'llm' | 'profile' | 'rules' | 'authors' | 'sync';

interface SettingsPatch {
  enabled?: boolean;
  inferenceMode?: InferenceMode;
  localServer?: LocalServerConfig;
  rules?: NoiseRules;
  llm?: LlmConfig;
  sync?: SyncSettings;
}
type CommitSettings = (updater: (prev: Settings) => { next: Settings; patch: SettingsPatch }) => void;
type CommitSecrets = (patch: Partial<LocalSecrets>, immediate?: boolean) => void;

interface ToastItem {
  id: number;
  text: string;
  kind: 'success' | 'error' | 'info';
}

async function send<T = any>(msg: Record<string, unknown>): Promise<T> {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      return { ok: false, error: 'chrome.runtime 不可用' } as T;
    }
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) } as T;
  }
}

function formatDateTime(ts?: number): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function formatKb(bytes?: number): string {
  if (!bytes) return '0.0 KB';
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const TABS: Array<{ key: TabKey; label: string; desc: string }> = [
  { key: 'llm', label: 'AI 模型配置', desc: 'L3 语义精排' },
  { key: 'profile', label: '账号画像中心', desc: '兴趣与偏好档案' },
  { key: 'rules', label: '降噪规则', desc: 'L1 / 时间衰减' },
  { key: 'authors', label: '黑白名单', desc: 'Auto-Ban 管理' },
  { key: 'sync', label: '多端同步', desc: 'Chrome Sync / BYOS' },
];

function NavIcon({ name }: { name: TabKey }): React.ReactElement {
  const common = 'h-[18px] w-[18px]';
  if (name === 'llm') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
        <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
      </svg>
    );
  }
  if (name === 'profile') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-3.5 3.6-6 8-6s8 2.5 8 6" />
      </svg>
    );
  }
  if (name === 'rules') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 6h16M4 12h16M4 18h10" />
        <circle cx="9" cy="6" r="2" fill="currentColor" stroke="none" />
        <circle cx="15" cy="12" r="2" fill="currentColor" stroke="none" />
        <circle cx="7" cy="18" r="2" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (name === 'authors') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" />
        <path d="M9 12l2 2 4-4" />
      </svg>
    );
  }
  return (
    <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 12a8 8 0 01-11.6 7.1L4 20l.9-4.4A8 8 0 1120 12z" />
      <path d="M8 12h8M8 9h5M8 15h6" />
    </svg>
  );
}

function Toggle({
  checked,
  onChange,
  disabled,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
  testId?: string;
}): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${
        checked ? 'bg-indigo-600' : 'bg-slate-300'
      } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

function Card({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <section className={`rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card ${className}`}>{children}</section>
  );
}

function SectionTitle({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="mb-5 flex items-start justify-between gap-4">
      <div>
        <h3 className="text-[15px] font-bold tracking-tight text-slate-900">{title}</h3>
        {subtitle && <p className="mt-1 text-xs leading-relaxed text-slate-500">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

function SwitchRow({
  title,
  desc,
  checked,
  onChange,
  testId,
}: {
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId?: string;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div>
        <div className="text-sm font-semibold text-slate-800">{title}</div>
        {desc && <div className="mt-0.5 text-xs leading-relaxed text-slate-500">{desc}</div>}
      </div>
      <Toggle checked={checked} onChange={onChange} label={title} testId={testId} />
    </div>
  );
}

function RangeField({
  label,
  desc,
  value,
  min,
  max,
  step = 1,
  suffix = '',
  onChange,
  testId,
}: {
  label: string;
  desc?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
  testId?: string;
}): React.ReactElement {
  return (
    <div>
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold text-slate-800">{label}</div>
        <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-bold tabular-nums text-indigo-700">
          {value}
          {suffix}
        </span>
      </div>
      {desc && <p className="mt-1 text-xs leading-relaxed text-slate-500">{desc}</p>}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-3 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-indigo-600"
      />
      <div className="mt-1 flex justify-between text-[10px] font-medium text-slate-400">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}

function StatusBadge({
  status,
}: {
  status: AuthorStatus;
}): React.ReactElement {
  const map: Record<AuthorStatus, { label: string; cls: string }> = {
    blacklist: { label: '手动拉黑', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
    auto_banned: { label: 'Auto-Ban 营销号', cls: 'bg-orange-50 text-orange-700 border-orange-200' },
    auto_banned_ai: { label: 'AI起号拉黑', cls: 'bg-pink-50 text-pink-700 border-pink-200' },
    whitelist: { label: '白名单', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    normal: { label: '正常', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  };
  const item = map[status] || map.normal;
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${item.cls}`}>
      {item.label}
    </span>
  );
}

// ========================= LLM Panel =========================

const LLM_PRESETS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    tag: '推荐',
    desc: '中文理解强 · 成本极低',
    accent: 'from-blue-500 to-indigo-500',
  },
  {
    id: 'gemini',
    name: 'Gemini Flash',
    model: 'gemini-2.5-flash',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    tag: '快速',
    desc: '超低延迟 · OpenAI 兼容',
    accent: 'from-sky-500 to-cyan-500',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    tag: '通用',
    desc: '稳定可靠 · 生态成熟',
    accent: 'from-emerald-500 to-teal-500',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    baseUrl: 'https://api.siliconflow.cn/v1',
    tag: '国产',
    desc: '开源模型托管 · 低门槛',
    accent: 'from-violet-500 to-purple-500',
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    model: 'qwen2.5:7b',
    baseUrl: 'http://localhost:11434/v1',
    tag: '本地隐私',
    desc: '数据不出本机 · 免 API Key',
    accent: 'from-amber-500 to-orange-500',
  },
];

function LlmPanel({
  settings,
  secrets,
  dailyBudget,
  commit,
  commitSecrets,
  saveNow,
  ensureHostPermission,
  addToast,
}: {
  settings: Settings;
  secrets: LocalSecrets;
  dailyBudget: DailyBudgetState | null;
  commit: CommitSettings;
  commitSecrets: CommitSecrets;
  saveNow: () => Promise<void>;
  ensureHostPermission: (baseUrl: string) => Promise<{ ok: boolean; error?: string }>;
  addToast: (text: string, kind?: ToastItem['kind']) => void;
}): React.ReactElement {
  const [showKey, setShowKey] = useState(false);
  const [showServerToken, setShowServerToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [serverBusy, setServerBusy] = useState<'test' | 'save' | 'sync' | 'retrain' | null>(null);
  const [serverResult, setServerResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(true);

  const llm = settings.llm;
  const localServer = settings.localServer;
  const mode = settings.inferenceMode;

  const updateMode = (nextMode: InferenceMode) => {
    commit((prev) => {
      const nextLlm = { ...prev.llm, enabled: nextMode === 'openai_direct' };
      const next: Settings = { ...prev, inferenceMode: nextMode, llm: nextLlm };
      return { next, patch: { inferenceMode: nextMode, llm: nextLlm } };
    });
  };

  const updateLocalServer = (patch: Partial<LocalServerConfig>) => {
    commit((prev) => {
      const nextServer = { ...prev.localServer, ...patch };
      const next: Settings = { ...prev, localServer: nextServer };
      return { next, patch: { localServer: nextServer } };
    });
  };

  const handleServerTest = async () => {
    if (serverBusy) return;
    setServerResult(null);
    if (!localServer.baseUrl.trim()) {
      setServerResult({ ok: false, message: '请先填写本机常驻服务地址（如 http://127.0.0.1:8765 或 Tailscale 地址）' });
      return;
    }
    setServerBusy('test');
    const perm = await ensureHostPermission(localServer.baseUrl.trim());
    if (!perm.ok) {
      setServerResult({ ok: false, message: perm.error || '域名授权失败' });
      setServerBusy(null);
      return;
    }
    const res = await send<any>({
      type: 'TEST_LOCAL_SERVER',
      payload: { baseUrl: localServer.baseUrl.trim(), token: secrets.localServerToken },
    });
    setServerBusy(null);
    setServerResult({ ok: Boolean(res?.ok), message: res?.message || (res?.ok ? '连接成功' : res?.error || '连接失败') });
  };

  const handleServerSave = async () => {
    if (serverBusy) return;
    setServerBusy('save');
    const perm = await ensureHostPermission(localServer.baseUrl.trim());
    await saveNow();
    setServerBusy(null);
    if (!perm.ok) {
      addToast(perm.error || '域名授权失败', 'error');
      return;
    }
    addToast('本机常驻服务配置已保存');
  };

  const handleServerPullSync = async () => {
    if (serverBusy) return;
    setServerBusy('sync');
    const res = await send<any>({ type: 'PULL_LOCAL_SERVER_SYNC' });
    setServerBusy(null);
    if (res?.ok) {
      addToast(`同步成功（v${res.syncVersion}）：AI 标记 ${res.aiMarked ?? 0} 条 · 作者 ${res.authors ?? 0} 条`);
    } else {
      addToast(res?.error || '同步失败', 'error');
    }
  };

  const handleServerRetrain = async () => {
    if (serverBusy) return;
    setServerBusy('retrain');
    const res = await send<any>({ type: 'RETRAIN_LOCAL_SERVER' });
    setServerBusy(null);
    if (res?.ok) {
      addToast(
        `重训完成（${res.durationMs}ms）：AI 样本 ${res.aiSamples} 条${res.aiModelTrained ? '（已启用）' : '（需至少正负各2条且总计≥6条）'}`,
      );
    } else {
      addToast(res?.error || '重训失败', 'error');
    }
  };

  const updateLlm = (patch: Partial<LlmConfig>) => {
    commit((prev) => {
      const nextMode: InferenceMode =
        patch.enabled === true
          ? 'openai_direct'
          : patch.enabled === false && prev.inferenceMode === 'openai_direct'
            ? 'offline_only'
            : prev.inferenceMode;
      const next: Settings = { ...prev, inferenceMode: nextMode, llm: { ...prev.llm, ...patch } };
      return { next, patch: { inferenceMode: nextMode, llm: next.llm } };
    });
  };

  const selectPreset = (preset: (typeof LLM_PRESETS)[number]) => {
    updateLlm({ baseUrl: preset.baseUrl, model: preset.model });
    setTestResult(null);
  };

  const handleTest = async () => {
    if (testing) return;
    setTestResult(null);
    if (!llm.baseUrl.trim() || !llm.model.trim()) {
      setTestResult({ ok: false, message: '请先填写 Base URL 与 Model' });
      return;
    }
    setTesting(true);
    const perm = await ensureHostPermission(llm.baseUrl.trim());
    if (!perm.ok) {
      setTestResult({ ok: false, message: perm.error || '域名授权失败' });
      setTesting(false);
      return;
    }
    const res = await send<any>({
      type: 'TEST_LLM',
      payload: { baseUrl: llm.baseUrl.trim(), apiKey: secrets.llmApiKey, model: llm.model.trim() },
    });
    setTesting(false);
    setTestResult({ ok: Boolean(res?.ok), message: res?.message || (res?.ok ? '连接成功' : res?.error || '连接失败') });
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    const perm = await ensureHostPermission(llm.baseUrl.trim());
    await saveNow();
    setSaving(false);
    if (!perm.ok) {
      addToast(perm.error || '域名授权失败', 'error');
      return;
    }
    addToast('AI 模型配置已保存');
  };

  return (
    <div className="space-y-5" data-panel="llm">
      <Card>
        <SectionTitle
          title="推理与判别运行模式（v2.0）"
          subtitle="支持在「本机常驻轻量判别服务（零费用毫秒级 + 多机同步）」「OpenAI 兼容直连」「纯本地离线规则」之间随时切换；本机服务离线时 500ms 自动无缝降级。"
        />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(
            [
              {
                key: 'local_server',
                icon: '🏠',
                title: '本机常驻轻量服务',
                tag: 'v2.0 推荐',
                desc: 'ONNX 毫秒级判别 · ¥0 Token · Tailscale 多机实时同步与增量学习',
              },
              {
                key: 'openai_direct',
                icon: '☁️',
                title: 'OpenAI 兼容直连',
                tag: '零后端',
                desc: '直连 DeepSeek / Gemini Flash / Ollama，带每日预算硬熔断',
              },
              {
                key: 'offline_only',
                icon: '🛡',
                title: '纯本地离线规则',
                tag: '零延迟',
                desc: '仅运行 L1 硬过滤、时间衰减、一键标 AI 与双通道连坐',
              },
            ] as Array<{ key: InferenceMode; icon: string; title: string; tag: string; desc: string }>
          ).map((opt) => {
            const active = mode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-inference-mode={opt.key}
                onClick={() => updateMode(opt.key)}
                className={`rounded-xl border p-4 text-left transition-all ${
                  active
                    ? 'border-indigo-500 bg-indigo-50/70 shadow-[0_0_0_3px_rgba(99,102,241,0.12)]'
                    : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xl">{opt.icon}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      active ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {opt.tag}
                  </span>
                </div>
                <div className="mt-2.5 text-sm font-bold text-slate-900">{opt.title}</div>
                <div className="mt-1 text-[11px] leading-relaxed text-slate-500">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </Card>

      {mode === 'local_server' && (
        <Card>
          <SectionTitle
            title="本机常驻 Curator Server 配置"
            subtitle="在你的 Mac / NAS / 常驻主机运行 server/ 服务，通过 Tailscale 加密内网或局域网共享给其他电脑；服务休眠时 500ms 快速熔断冷却 60 秒并无缝降级。"
            right={
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700">
                ⚡ 20~300ms · ¥0 Token
              </span>
            }
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">服务地址（Tailscale / 局域网 / 本机）</span>
              <input
                type="text"
                data-testid="local-server-url"
                value={localServer.baseUrl}
                onChange={(e) => updateLocalServer({ baseUrl: e.target.value })}
                placeholder="http://100.x.x.x:8765 或 http://127.0.0.1:8765"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">Bearer Token（位于 ~/.zhihu-curator/config.json）</span>
              <div className="relative">
                <input
                  type={showServerToken ? 'text' : 'password'}
                  data-testid="local-server-token"
                  value={secrets.localServerToken}
                  onChange={(e) => commitSecrets({ localServerToken: e.target.value })}
                  placeholder="粘贴服务端首次启动生成的 Token"
                  autoComplete="off"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 pr-16 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
                />
                <button
                  type="button"
                  onClick={() => setShowServerToken((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100"
                >
                  {showServerToken ? '隐藏' : '显示'}
                </button>
              </div>
            </label>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleServerTest()}
              disabled={Boolean(serverBusy)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-sm hover:border-indigo-300 hover:bg-indigo-50/50 disabled:opacity-60"
            >
              {serverBusy === 'test' ? '测试中…' : '⚡ 测试连接'}
            </button>
            <button
              type="button"
              onClick={() => void handleServerSave()}
              disabled={Boolean(serverBusy)}
              className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
            >
              {serverBusy === 'save' ? '保存中…' : '保存并授权地址'}
            </button>
            <button
              type="button"
              onClick={() => void handleServerPullSync()}
              disabled={Boolean(serverBusy)}
              className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
            >
              {serverBusy === 'sync' ? '同步中…' : '🔄 拉取多机同步状态'}
            </button>
            <button
              type="button"
              onClick={() => void handleServerRetrain()}
              disabled={Boolean(serverBusy)}
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
            >
              {serverBusy === 'retrain' ? '重训中…' : '🧠 手动重训私有分类头'}
            </button>
          </div>
          {serverResult && (
            <div
              className={`mt-4 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
                serverResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-700'
              }`}
            >
              {serverResult.ok ? '✅ ' : '⚠️ '}
              {serverResult.message}
            </div>
          )}
        </Card>
      )}

      <Card>
        <SectionTitle
          title="L3 语义精排引擎（OpenAI 兼容直连）"
          subtitle="通过 OpenAI Chat Completions 兼容协议对候选内容批量评分，识别隐性软广、过时教程与低质情绪帖。"
          right={
            <div className="flex items-center gap-2.5">
              <span className={`text-xs font-semibold ${llm.enabled ? 'text-indigo-600' : 'text-slate-400'}`}>
                {llm.enabled ? '已启用' : '未启用'}
              </span>
              <Toggle
                checked={llm.enabled}
                onChange={(v) => updateLlm({ enabled: v })}
                label="启用 LLM 语义精排"
                testId="llm-enabled-toggle"
              />
            </div>
          }
        />

        <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">服务商预设</div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {LLM_PRESETS.map((preset) => {
            const active = llm.baseUrl.trim() === preset.baseUrl;
            return (
              <button
                key={preset.id}
                type="button"
                data-preset={preset.id}
                onClick={() => selectPreset(preset)}
                className={`group relative overflow-hidden rounded-xl border p-3.5 text-left transition-all ${
                  active
                    ? 'border-indigo-500 bg-indigo-50/60 shadow-[0_0_0_3px_rgba(99,102,241,0.12)]'
                    : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'
                }`}
              >
                <div className={`mb-2.5 inline-flex h-7 items-center rounded-lg bg-gradient-to-r ${preset.accent} px-2 text-[11px] font-bold text-white shadow-sm`}>
                  {preset.name}
                </div>
                <div className="text-[11px] font-semibold text-indigo-600">{preset.tag}</div>
                <div className="mt-1 text-[11px] leading-snug text-slate-500">{preset.desc}</div>
                {active && (
                  <span className="absolute right-2.5 top-2.5 flex h-4 w-4 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="接口配置"
          subtitle="API Key 仅保存在本机 chrome.storage.local，默认不参与任何云同步；如需跨设备可至「多端同步」开启口令加密同步。"
          right={
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
              🔒 本地存储
            </span>
          }
        />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="block md:col-span-2">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">Base URL</span>
            <input
              id="zc-llm-base-url"
              name="llmBaseUrl"
              type="text"
              data-testid="llm-base-url"
              value={llm.baseUrl}
              onChange={(e) => updateLlm({ baseUrl: e.target.value })}
              placeholder="https://api.deepseek.com/v1"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">API Key</span>
            <div className="relative">
              <input
                id="zc-llm-api-key"
                name="llmApiKey"
                type={showKey ? 'text' : 'password'}
                data-testid="llm-api-key"
                value={secrets.llmApiKey}
                onChange={(e) => commitSecrets({ llmApiKey: e.target.value })}
                placeholder="sk-...（本地 Ollama 可留空）"
                autoComplete="off"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 pr-16 font-mono text-[13px] text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              >
                {showKey ? '隐藏' : '显示'}
              </button>
            </div>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">Model</span>
            <input
              id="zc-llm-model"
              name="llmModel"
              type="text"
              data-testid="llm-model"
              value={llm.model}
              onChange={(e) => updateLlm({ model: e.target.value })}
              placeholder="deepseek-chat"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
            />
          </label>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing}
            data-testid="llm-test-btn"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700 disabled:opacity-60"
          >
            {testing ? (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
            ) : (
              <span>⚡</span>
            )}
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            data-testid="llm-save-btn"
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
          >
            {saving && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />}
            保存并授权域名
          </button>
          <span className="text-xs text-slate-400">保存时会自动申请该 API 域名的扩展访问权限</span>
        </div>

        {testResult && (
          <div
            data-testid="llm-test-result"
            className={`mt-4 flex items-start gap-2 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
              testResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            <span className="mt-0.5">{testResult.ok ? '✅' : '⚠️'}</span>
            <span>{testResult.message}</span>
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle
          title="精排阈值与高级选项"
          subtitle="只有通过 L1/L2 与 L3 审核且综合分不低于阈值的条目才会被回填到推荐流。"
          right={
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50"
            >
              {advancedOpen ? '收起' : '展开'}
            </button>
          }
        />
        {advancedOpen && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <RangeField
                label="最低展示分门槛"
                desc="综合分 S_final 低于该值的条目将判定为低质并进入拦截回收站。"
                value={llm.minScore}
                min={0}
                max={90}
                suffix=" 分"
                onChange={(v) => updateLlm({ minScore: v })}
                testId="llm-min-score"
              />
              <RangeField
                label="单批候选条数"
                desc="每次批量发送给 LLM 的候选数量（建议 10~15 条），单条约 160~220 tokens。"
                value={llm.batchSize}
                min={4}
                max={20}
                suffix=" 条"
                onChange={(v) => updateLlm({ batchSize: v })}
                testId="llm-batch-size"
              />
            </div>

            <div className="grid grid-cols-1 gap-6 border-t border-slate-100 pt-5 md:grid-cols-2">
              <div>
                <RangeField
                  label="每日调用预算硬熔断（0 = 不限）"
                  desc="达到当日批量调用上限后自动无缝降级本地规则，杜绝 API 费用失控。"
                  value={llm.dailyCallLimit ?? 30}
                  min={0}
                  max={200}
                  step={5}
                  suffix=" 次/天"
                  onChange={(v) => updateLlm({ dailyCallLimit: v })}
                  testId="llm-daily-budget"
                />
                {dailyBudget && (
                  <div className="mt-2 text-[11px] text-slate-500">
                    今日已用：<span className="font-semibold text-indigo-700">{dailyBudget.calls}</span>
                    {llm.dailyCallLimit > 0 ? ` / ${llm.dailyCallLimit} 次` : ' 次（不限）'}
                    {' · '}估算约 {Math.round((dailyBudget.estInputTokens + dailyBudget.estOutputTokens) / 1000)}K tokens
                  </div>
                )}
              </div>
              <div className="flex flex-col justify-center rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-2">
                <SwitchRow
                  title="紧凑输出省 Token 模式"
                  desc="正常放行条目省略评语 reason，仅拦截/警示时输出原因，输出 Token 约省 40%~50%。"
                  checked={llm.compactOutput ?? true}
                  onChange={(v) => updateLlm({ compactOutput: v })}
                  testId="llm-compact-output"
                />
              </div>
            </div>
          </div>
        )}
        <div className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-4 text-xs text-slate-600 md:grid-cols-3">
          <div>
            <div className="font-semibold text-slate-800">✂️ 首 250 字 + 尾 150 字</div>
            <div className="mt-1 leading-relaxed text-slate-500">既节省 Token，又能识破「前段科普、文末引流」的隐性软广。</div>
          </div>
          <div>
            <div className="font-semibold text-slate-800">⏱ 8 秒超时熔断</div>
            <div className="mt-1 leading-relaxed text-slate-500">超时或错误 Key 自动降级本地规则排序，不卡顿、不白屏。</div>
          </div>
          <div>
            <div className="font-semibold text-slate-800">🗄 14 天打分缓存</div>
            <div className="mt-1 leading-relaxed text-slate-500">以 uid + 更新时间 + 画像版本为 Key，避免重复计费。</div>
          </div>
        </div>
      </Card>

      <div className="rounded-2xl border border-amber-200/80 bg-gradient-to-br from-amber-50 to-orange-50/60 p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-lg">🦙</div>
          <div className="flex-1">
            <h4 className="text-sm font-bold text-amber-900">使用本地 Ollama？</h4>
            <ol className="mt-2 space-y-1.5 text-xs leading-relaxed text-amber-900/80">
              <li>
                1. 终端执行 <code className="rounded bg-amber-100/90 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">ollama pull qwen2.5:7b && ollama serve</code> 启动本地模型；
              </li>
              <li>
                2. 本插件获得 <code className="rounded bg-amber-100/90 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">http://localhost/*</code> 授权后，会自动通过动态 declarativeNetRequest 规则移除 <code className="rounded bg-amber-100/90 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">Origin</code> 请求头，避免 Ollama 403；
              </li>
              <li>
                3. Base URL 填写 <code className="rounded bg-amber-100/90 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">http://localhost:11434/v1</code>，Model 填写本地模型名，API Key 留空。
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

// ========================= Profile Panel =========================

function ProfilePanel({
  settings,
  accountStats,
  profileRevisionDue,
  draftProfile,
  setDraftProfile,
  onProfileDirty,
  onReload,
  addToast,
}: {
  settings: Settings;
  accountStats: AccountSyncStats | null;
  profileRevisionDue: boolean;
  draftProfile: string;
  setDraftProfile: (t: string) => void;
  onProfileDirty: (dirty: boolean) => void;
  onReload: () => Promise<void>;
  addToast: (text: string, kind?: ToastItem['kind']) => void;
}): React.ReactElement {
  const [progress, setProgress] = useState<AccountSyncProgress | null>(null);
  const [busy, setBusy] = useState<'sync' | 'collect' | 'generate' | 'revise' | 'save' | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const pollProgress = useCallback(() => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      const res = await send<any>({ type: 'GET_ACCOUNT_PROGRESS' });
      const p = res?.progress as AccountSyncProgress | undefined;
      if (p) {
        setProgress(p);
        if (!p.running) {
          stopPolling();
          setBusy(null);
          if (p.stage === 'error') addToast(p.error || '账号同步失败', 'error');
          else if (p.stage === 'done') {
            addToast(p.message || '账号画像同步完成');
            onProfileDirty(false);
            await onReload();
          }
        }
      }
    }, 600);
  }, [addToast, onProfileDirty, onReload, stopPolling]);

  useEffect(() => {
    void (async () => {
      const res = await send<any>({ type: 'GET_ACCOUNT_PROGRESS' });
      const p = res?.progress as AccountSyncProgress | undefined;
      if (p) {
        setProgress(p);
        if (p.running) {
          setBusy('sync');
          pollProgress();
        }
      }
    })();
    return () => stopPolling();
  }, [pollProgress, stopPolling]);

  const handleSync = async () => {
    if (busy) return;
    setBusy('sync');
    setProgress({ running: true, stage: 'starting', current: 0, total: 0, message: '准备同步…' });
    const res = await send<any>({ type: 'SYNC_ACCOUNT' });
    if (!res?.ok) {
      if (res?.error) addToast(res.error, 'error');
      setBusy(null);
      return;
    }
    pollProgress();
  };

  const handleCollect = async () => {
    if (busy) return;
    setBusy('collect');
    const res = await send<any>({ type: 'COLLECT_ACTIVE_ZHIHU_PAGE' });
    setBusy(null);
    if (res?.ok) {
      addToast(`已从当前知乎页面采集 ${res.count} 条标题并更新画像`);
      if (res.profile?.text) {
        setDraftProfile(res.profile.text);
        onProfileDirty(false);
      }
      await onReload();
    } else {
      addToast(res?.error || '页面采集失败', 'error');
    }
  };

  const handleGenerate = async () => {
    if (busy) return;
    setBusy('generate');
    const res = await send<any>({ type: 'GENERATE_PROFILE' });
    setBusy(null);
    if (res?.ok && res.profile) {
      setDraftProfile(res.profile.text);
      onProfileDirty(false);
      addToast(res.usedLlm ? '已通过 LLM 重新生成兴趣画像' : '已根据账号样本重新生成兴趣画像');
      await onReload();
    } else {
      addToast(res?.error || '生成失败', 'error');
    }
  };

  const handleRevise = async () => {
    if (busy) return;
    setBusy('revise');
    const res = await send<any>({ type: 'REVISE_PROFILE' });
    setBusy(null);
    if (res?.ok && res.profile) {
      setDraftProfile(res.profile.text);
      onProfileDirty(false);
      addToast('已根据近期反馈增量修订画像');
      await onReload();
    } else {
      addToast(res?.error || '增量修订失败', 'error');
    }
  };

  const handleSaveProfile = async () => {
    if (busy) return;
    setBusy('save');
    const res = await send<any>({ type: 'UPDATE_PROFILE', payload: { text: draftProfile } });
    setBusy(null);
    if (res?.ok) {
      onProfileDirty(false);
      addToast(`档案已保存，版本升级为 v${res.profile?.profileVersion ?? '?'}`);
      await onReload();
    } else {
      addToast(res?.error || '保存失败', 'error');
    }
  };

  const openZhihu = () => {
    try {
      chrome.tabs.create({ url: 'https://www.zhihu.com/' });
    } catch {
      // ignore
    }
  };

  const percent = progress?.total ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : progress?.running ? 25 : 0;

  return (
    <div className="space-y-5" data-panel="profile">
      <Card>
        <SectionTitle
          title="账号数据冷启动"
          subtitle="串行限频读取收藏夹、近期赞同与关注答主（每次请求间隔 1.2~2s 随机抖动），由 LLM 提炼《个人兴趣与偏好档案》。"
          right={
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={openZhihu}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                打开知乎
              </button>
              <button
                type="button"
                data-testid="profile-collect-btn"
                onClick={() => void handleCollect()}
                disabled={Boolean(busy)}
                className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
              >
                {busy === 'collect' ? '采集中…' : '采集当前知乎页面'}
              </button>
              <button
                type="button"
                data-testid="profile-sync-btn"
                onClick={() => void handleSync()}
                disabled={Boolean(busy)}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
              >
                {busy === 'sync' && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
                一键同步知乎账号画像
              </button>
            </div>
          }
        />

        {progress && (progress.running || progress.stage === 'done' || progress.stage === 'error') && (
          <div
            data-testid="profile-sync-progress"
            className={`mb-4 rounded-xl border p-4 ${
              progress.stage === 'error'
                ? 'border-rose-200 bg-rose-50'
                : progress.stage === 'done'
                  ? 'border-emerald-200 bg-emerald-50'
                  : 'border-indigo-100 bg-indigo-50/60'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className={progress.stage === 'error' ? 'text-rose-700' : 'text-indigo-800'}>
                {progress.running ? '同步进行中' : progress.stage === 'done' ? '同步完成' : '同步失败'}
              </span>
              <span className="tabular-nums text-slate-500">
                {progress.total > 0 ? `${progress.current} / ${progress.total}` : ''}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/80">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  progress.stage === 'error' ? 'bg-rose-500' : progress.stage === 'done' ? 'bg-emerald-500' : 'bg-indigo-500'
                }`}
                style={{ width: `${progress.running ? Math.max(8, percent) : progress.stage === 'done' ? 100 : 100}%` }}
              />
            </div>
            <div className="mt-2 text-xs leading-relaxed text-slate-600">{progress.error || progress.message}</div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: '收藏夹', value: accountStats?.collections ?? 0, icon: '📁' },
            { label: '收藏条目', value: accountStats?.collectionItems ?? 0, icon: '⭐' },
            { label: '近期赞同', value: accountStats?.votes ?? 0, icon: '👍' },
            { label: '关注答主', value: accountStats?.followees ?? 0, icon: '👥' },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3">
              <div className="text-[11px] font-medium text-slate-500">
                {s.icon} {s.label}
              </div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{s.value}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 text-xs text-slate-400">
          上次同步：{formatDateTime(accountStats?.lastSyncedAt)}
        </div>

        <div className="mt-4 rounded-xl border border-sky-100 bg-sky-50/70 px-4 py-3 text-xs leading-relaxed text-sky-900/80">
          <span className="font-semibold text-sky-900">签名受限降级方案：</span>
          若知乎 <code className="rounded bg-sky-100 px-1 font-mono">/api/v4/</code> 接口返回 403，请打开知乎个人收藏夹或赞同动态页并向下浏览几屏，再点击上方「采集当前知乎页面」。Content Script 会在本地解析页面标题并导入画像，零风控。
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="《个人兴趣与偏好档案》"
          subtitle="该档案会作为 L3 批量评分 System Prompt 的核心上下文，可随时手动编辑；保存后版本号递增并触发多端同步。"
          right={
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">
                v{settings.profile.profileVersion}
              </span>
              {profileRevisionDue && (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
                  ✨ 已累计 30 条新反馈，建议增量修订
                </span>
              )}
            </div>
          }
        />
        <textarea
          data-testid="profile-textarea"
          value={draftProfile}
          onChange={(e) => {
            setDraftProfile(e.target.value);
            onProfileDirty(true);
          }}
          rows={12}
          placeholder="尚未生成画像。点击上方「一键同步知乎账号画像」，或在此手动填写你的兴趣、偏好深度与反感内容类型。"
          className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm leading-relaxed text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            最后更新：{formatDateTime(settings.profile.updatedAt)} · 长度 {draftProfile.length} 字
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={Boolean(busy)}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {busy === 'generate' ? '生成中…' : '重新生成画像'}
            </button>
            <button
              type="button"
              onClick={() => void handleRevise()}
              disabled={Boolean(busy)}
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold disabled:opacity-60 ${
                profileRevisionDue
                  ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {busy === 'revise' ? '修订中…' : '增量修订画像'}
            </button>
            <button
              type="button"
              data-testid="profile-save-btn"
              onClick={() => void handleSaveProfile()}
              disabled={Boolean(busy)}
              className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
            >
              {busy === 'save' ? '保存中…' : '保存档案'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ========================= Rules Panel =========================

function RulesPanel({
  settings,
  commit,
}: {
  settings: Settings;
  commit: CommitSettings;
}): React.ReactElement {
  const rules = settings.rules;
  const [newKeyword, setNewKeyword] = useState('');
  const [isRegex, setIsRegex] = useState(false);

  const updateRules = (patch: Partial<NoiseRules>) => {
    commit((prev) => {
      const nextRules = { ...prev.rules, ...patch };
      const next: Settings = {
        ...prev,
        rules: nextRules,
        llm: { ...prev.llm, outdatedTutorialMode: nextRules.timeDecayAction },
      };
      return { next, patch: { rules: nextRules, llm: next.llm } };
    });
  };

  const updateLlm = (patch: Partial<LlmConfig>) => {
    commit((prev) => {
      const next: Settings = { ...prev, llm: { ...prev.llm, ...patch } };
      return { next, patch: { llm: next.llm } };
    });
  };

  const addKeyword = () => {
    const pattern = newKeyword.trim();
    if (!pattern) return;
    if (isRegex) {
      try {
        new RegExp(pattern);
      } catch {
        alert('无效的正则表达式，请检查语法');
        return;
      }
    }
    const rule: CustomKeywordRule = {
      id: `kw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pattern,
      isRegex,
      enabled: true,
    };
    updateRules({ customKeywords: [...rules.customKeywords, rule] });
    setNewKeyword('');
  };

  const toggleKeyword = (id: string) => {
    updateRules({
      customKeywords: rules.customKeywords.map((k) => (k.id === id ? { ...k, enabled: !k.enabled } : k)),
    });
  };

  const removeKeyword = (id: string) => {
    updateRules({ customKeywords: rules.customKeywords.filter((k) => k.id !== id) });
  };

  return (
    <div className="space-y-5" data-panel="rules">
      <Card>
        <SectionTitle
          title="L1 极速硬过滤开关"
          subtitle="零 Token 本地规则，基于完整 rawHtml 与纯文本扫描，命中即隐藏并进入拦截回收站。"
        />
        <div className="divide-y divide-slate-100">
          <SwitchRow
            title="拦截原生广告 / 商业推广"
            desc="feed_advert、ad_info、card_type=ad 等知乎原生广告结构"
            checked={rules.blockExplicitAds}
            onChange={(v) => updateRules({ blockExplicitAds: v })}
            testId="rule-ads"
          />
          <SwitchRow
            title="拦截 MCN 好物卡片与电商外链"
            desc="扫描完整 rawHtml：mcn-link-card、京东 / 淘宝 / 拼多多 / 知学堂 / 付费咨询等"
            checked={rules.blockCommerceCards}
            onChange={(v) => updateRules({ blockCommerceCards: v })}
            testId="rule-commerce"
          />
          <SwitchRow
            title="拦截盐选与付费故事"
            desc="paid_info、盐选专栏标识、付费墙截断与盐选官方号"
            checked={rules.blockYanxuan}
            onChange={(v) => updateRules({ blockYanxuan: v })}
            testId="rule-yanxuan"
          />
          <SwitchRow
            title="拦截文末引流话术"
            desc="「评论区领资料」「关注公众号回复」「加微信」等软广高频话术"
            checked={rules.blockStealthKeywords}
            onChange={(v) => updateRules({ blockStealthKeywords: v })}
            testId="rule-stealth"
          />
          <SwitchRow
            title="拦截视频卡片（zvideo）"
            desc="可选屏蔽纯视频推荐，默认为关闭"
            checked={rules.blockVideos}
            onChange={(v) => updateRules({ blockVideos: v })}
            testId="rule-videos"
          />
          <SwitchRow
            title="首屏 SSR 兜底过滤"
            desc="页面首次加载未触发推荐流 API 时，解析 SSR DOM 的 data-zop 并执行 L1 隐藏"
            checked={rules.enableSsrFallback}
            onChange={(v) => updateRules({ enableSsrFallback: v })}
            testId="rule-ssr"
          />
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="🤖 AI 回答全链路治理（v2.0）"
          subtitle="覆盖原生 AI 声明、未清理 Markdown 残留、一键标记 AI 回答（跨页回显 + 5 秒撤销）、问题页防跳屏折叠与 AI 批量起号作者连坐。"
        />
        <div className="divide-y divide-slate-100">
          <SwitchRow
            title="拦截知乎原生 AI 创作声明"
            desc="首页自动拦截带「包含 AI 辅助创作 / 内容由 AI 生成」声明的回答，问题详情页默认打标并支持折叠"
            checked={rules.blockNativeAiLabel}
            onChange={(v) => updateRules({ blockNativeAiLabel: v })}
            testId="rule-native-ai"
          />
          <SwitchRow
            title="直接拦截未清理 Markdown 源码残留"
            desc="关闭时仅挂「🤖 疑似AI粘贴」警示标与支持折叠；开启后首页直接拦截正文高频残留 **粗体** / ### 标题的回答"
            checked={rules.blockMarkdownLeak}
            onChange={(v) => updateRules({ blockMarkdownLeak: v })}
            testId="rule-markdown-leak"
          />
          <SwitchRow
            title="问题详情页自动静默折叠视口下方 AI 回答"
            desc="绝不突然折叠当前正在阅读的回答导致跳屏；向下滚动时下方 AI 回答已自动收起为单行灰条"
            checked={rules.autoCollapseAiOnQuestionPage}
            onChange={(v) => updateRules({ autoCollapseAiOnQuestionPage: v })}
            testId="rule-ai-autocollapse"
          />
          <SwitchRow
            title="启用 AI 批量起号自动连坐（auto_banned_ai）"
            desc="同一作者累计被手动标 AI 或被模型判定为 AI 灌水八股文达到阈值后自动拉黑（白名单豁免）"
            checked={rules.enableAiAutoBan}
            onChange={(v) => updateRules({ enableAiAutoBan: v })}
            testId="rule-ai-autoban"
          />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-6 border-t border-slate-100 pt-4 md:grid-cols-2">
          <RangeField
            label="AI 起号自动拉黑阈值"
            desc="同一位作者累计被标记/识别为 AI 灌水回答达到该次数即自动拉黑"
            value={rules.aiAutoBanThreshold}
            min={1}
            max={5}
            suffix=" 次"
            onChange={(v) => updateRules({ aiAutoBanThreshold: v })}
            testId="rule-ai-autoban-threshold"
          />
          <div className="space-y-4">
            <div>
              <div className="text-sm font-semibold text-slate-800">点击「🤖 标记AI」默认页面动作</div>
              <div className="mt-2 inline-flex rounded-xl border border-slate-200 bg-slate-100/70 p-1">
                {(
                  [
                    { key: 'collapse', label: '原地折叠灰条' },
                    { key: 'hide', label: '隐藏入回收站' },
                    { key: 'badge', label: '原地置灰打标' },
                  ] as Array<{ key: OneClickAiAction; label: string }>
                ).map((opt) => {
                  const active = rules.oneClickAiAction === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => updateRules({ oneClickAiAction: opt.key })}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        active ? 'bg-white text-pink-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-800">LLM 判定 AI 八股文动作（首页）</div>
              <div className="mt-2 inline-flex rounded-xl border border-slate-200 bg-slate-100/70 p-1">
                {(
                  [
                    { key: 'block', label: '直接拦截' },
                    { key: 'warn', label: '降权打标' },
                  ] as const
                ).map((opt) => {
                  const active = rules.aiSlopAction === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => updateRules({ aiSlopAction: opt.key })}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        active ? 'bg-white text-pink-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="L2 营销号连坐（Auto-Ban）"
          subtitle="当作者内容命中好物卡片 / 隐性软广时累计带货计数；简介含「商务合作 / VX / 公众号 / 好物推荐官」等导流特征首次入库 +1。"
        />
        <div className="divide-y divide-slate-100">
          <SwitchRow
            title="启用自动连坐拉黑"
            desc="达到阈值后自动置为 auto_banned，后续内容在 L1 零成本直接拦截（白名单作者永不自动拉黑）"
            checked={rules.enableAutoBan}
            onChange={(v) => updateRules({ enableAutoBan: v })}
            testId="rule-autoban"
          />
        </div>
        <div className="mt-3 max-w-md">
          <RangeField
            label="自动拉黑阈值"
            desc="同一位作者带货 / 软广命中次数达到该值即自动拉黑"
            value={rules.autoBanThreshold}
            min={1}
            max={5}
            suffix=" 次"
            onChange={(v) => updateRules({ autoBanThreshold: v })}
            testId="rule-autoban-threshold"
          />
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="时间衰减与过时教程治理"
          subtitle="同时计算创建时间与更新时间：识破「创建于多年前但近期仅微调续命」的旧帖；数学、历史、哲学等常青领域自动豁免。"
        />
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <RangeField
            label="强时效领域容忍月数"
            desc="教程 / 配置 / 选购 / 攻略等强时效内容更新距今超过该值将被判定过时。"
            value={rules.timeDecayMonths}
            min={6}
            max={36}
            suffix=" 个月"
            onChange={(v) => updateRules({ timeDecayMonths: v })}
            testId="rule-time-decay"
          />
          <div>
            <div className="text-sm font-semibold text-slate-800">过时内容处理动作</div>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">对 L1 / L3 判定为过时的强时效内容生效。</p>
            <div className="mt-3 inline-flex rounded-xl border border-slate-200 bg-slate-100/70 p-1">
              {(
                [
                  { key: 'block', label: '直接拦截', desc: '写入回收站' },
                  { key: 'warn', label: '仅警示', desc: '扣分并打标' },
                ] as const
              ).map((opt) => {
                const active = rules.timeDecayAction === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    data-testid={`time-action-${opt.key}`}
                    onClick={() => updateRules({ timeDecayAction: opt.key })}
                    className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                      active ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {opt.label}
                    <span className="ml-1.5 text-[10px] font-normal opacity-70">{opt.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-4 text-xs md:grid-cols-3">
          <div>
            <div className="font-semibold text-amber-700">🕰 12 ~ {rules.timeDecayMonths} 个月</div>
            <div className="mt-1 leading-relaxed text-slate-500">轻度老化：扣 8~15 分，挂载「⚠️ YYYY年更新 · 可能过时」角标。</div>
          </div>
          <div>
            <div className="font-semibold text-rose-700">&gt; {rules.timeDecayMonths} 个月</div>
            <div className="mt-1 leading-relaxed text-slate-500">强过时：直接拦截（OUTDATED_TUTORIAL），或警示模式扣 40 分。</div>
          </div>
          <div>
            <div className="font-semibold text-indigo-700">创建 &gt; 36 月 · 更新 ≤ 12 月</div>
            <div className="mt-1 leading-relaxed text-slate-500">疑似改标点续命：交由 LLM 核查，未开启 LLM 时自动挂载「创建于 YYYY年 · 注意时效」。</div>
          </div>
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="综合排序与自定义屏蔽"
          subtitle="自定义关键词/正则命中后以 BLACKLIST_KEYWORD 拦截；最低展示分用于 L3 综合排序阈值。"
        />
        <div className="max-w-md">
          <RangeField
            label="综合最低分门槛"
            desc="与 AI 模型面板中的最低展示分保持同步，0~90 可调。"
            value={settings.llm.minScore}
            min={0}
            max={90}
            suffix=" 分"
            onChange={(v) => updateLlm({ minScore: v })}
            testId="rule-min-score"
          />
        </div>

        <div className="mt-6 border-t border-slate-100 pt-5">
          <div className="text-sm font-semibold text-slate-800">自定义屏蔽关键词 / 正则</div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="keyword-input"
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addKeyword();
              }}
              placeholder="输入关键词或正则表达式，例如：标题党|震惊"
              className="min-w-[260px] flex-1 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
            />
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-600">
              <input
                type="checkbox"
                checked={isRegex}
                onChange={(e) => setIsRegex(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-indigo-600"
              />
              正则
            </label>
            <button
              type="button"
              data-testid="keyword-add-btn"
              onClick={addKeyword}
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-500/20 hover:bg-indigo-700"
            >
              + 添加屏蔽词
            </button>
          </div>

          <div className="mt-4 space-y-2">
            {rules.customKeywords.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 px-4 py-6 text-center text-xs text-slate-400">
                尚未添加自定义屏蔽词。支持普通关键词（不区分大小写）与 JavaScript 正则表达式。
              </div>
            ) : (
              rules.customKeywords.map((kw) => (
                <div
                  key={kw.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                        kw.isRegex
                          ? 'border-violet-200 bg-violet-50 text-violet-700'
                          : 'border-sky-200 bg-sky-50 text-sky-700'
                      }`}
                    >
                      {kw.isRegex ? '正则' : '关键词'}
                    </span>
                    <code className="truncate font-mono text-xs text-slate-700">{kw.pattern}</code>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Toggle checked={kw.enabled} onChange={() => toggleKeyword(kw.id)} label="启用屏蔽词" />
                    <button
                      type="button"
                      onClick={() => removeKeyword(kw.id)}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

// ========================= Authors Panel =========================

function AuthorsPanel({
  addToast,
}: {
  addToast: (text: string, kind?: ToastItem['kind']) => void;
}): React.ReactElement {
  const [authors, setAuthors] = useState<AuthorProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'blocked' | 'all' | 'auto_banned' | 'whitelist'>('blocked');
  const [search, setSearch] = useState('');
  const [newAuthor, setNewAuthor] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    const res = await send<any>({ type: 'GET_AUTHORS', payload: {} });
    if (res?.ok && Array.isArray(res.authors)) setAuthors(res.authors);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filtered = useMemo(() => {
    let list = authors;
    if (filter === 'blocked') {
      list = list.filter((a) => a.status === 'blacklist' || a.status === 'auto_banned' || a.status === 'auto_banned_ai');
    } else if (filter === 'auto_banned') {
      list = list.filter((a) => a.status === 'auto_banned' || a.status === 'auto_banned_ai');
    } else if (filter === 'whitelist') {
      list = list.filter((a) => a.status === 'whitelist');
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          a.urlToken.toLowerCase().includes(q) ||
          a.authorId.toLowerCase().includes(q),
      );
    }
    return list;
  }, [authors, filter, search]);

  const doAction = async (msgType: string, author: AuthorProfile | { authorId: string; name?: string }, successMsg: string) => {
    setBusyId(author.authorId);
    const res = await send<any>({
      type: msgType,
      payload: {
        authorId: author.authorId,
        urlToken: (author as AuthorProfile).urlToken || (author as AuthorProfile).authorId,
        name: (author as AuthorProfile).name || author.authorId,
        reason: '设置页名单管理',
      },
    });
    setBusyId(null);
    if (res?.ok) {
      addToast(successMsg);
      await reload();
    } else {
      addToast(res?.error || '操作失败', 'error');
    }
  };

  const handleManualAdd = async () => {
    const val = newAuthor.trim();
    if (!val) return;
    await doAction('BLACKLIST_AUTHOR', { authorId: val, name: val }, `已加入黑名单：${val}`);
    setNewAuthor('');
  };

  const counts = {
    blocked: authors.filter((a) => a.status === 'blacklist' || a.status === 'auto_banned' || a.status === 'auto_banned_ai').length,
    auto: authors.filter((a) => a.status === 'auto_banned' || a.status === 'auto_banned_ai').length,
    whitelist: authors.filter((a) => a.status === 'whitelist').length,
    all: authors.length,
  };

  return (
    <div className="space-y-5" data-panel="authors">
      <Card>
        <SectionTitle
          title="作者黑白名单与 Auto-Ban 管理"
          subtitle="白名单作者永不自动拉黑且获得 +8 综合分加权；解封会写入软删除墓碑，防止其他设备上的旧黑名单复活。"
          right={
            <button
              type="button"
              onClick={() => void reload()}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              ↻ 刷新
            </button>
          }
        />

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-slate-200 bg-slate-100/70 p-1">
            {(
              [
                { key: 'blocked', label: `已拉黑 / Auto-Ban (${counts.blocked})` },
                { key: 'auto_banned', label: `Auto-Ban (${counts.auto})` },
                { key: 'whitelist', label: `白名单 (${counts.whitelist})` },
                { key: 'all', label: `全部 (${counts.all})` },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setFilter(t.key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  filter === t.key ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索作者名 / url_token / ID"
            className="ml-auto w-56 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-700 outline-none focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <input
            type="text"
            value={newAuthor}
            onChange={(e) => setNewAuthor(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleManualAdd();
            }}
            placeholder="手动输入作者 ID 或 url_token 加入黑名单"
            className="min-w-[240px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
          />
          <button
            type="button"
            onClick={() => void handleManualAdd()}
            className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
          >
            + 加入黑名单
          </button>
        </div>

        <div className="mt-4 space-y-2">
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-400">加载中…</div>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-400">
              当前筛选下暂无作者记录
            </div>
          ) : (
            filtered.map((a) => {
              const busy = busyId === a.authorId;
              return (
                <div
                  key={a.authorId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-4 py-3 transition hover:border-indigo-200"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-slate-800">{a.name || a.urlToken || a.authorId}</span>
                      <StatusBadge status={a.status} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                      <span className="font-mono">{a.urlToken ? `@${a.urlToken}` : a.authorId}</span>
                      <span>·</span>
                      <span className={a.adStrikeCount > 0 ? 'font-semibold text-orange-600' : ''}>
                        带货命中 {a.adStrikeCount} 次
                      </span>
                      <span>·</span>
                      <span className={(a.aiStrikeCount || 0) > 0 ? 'font-semibold text-pink-600' : ''}>
                        AI 命中 {a.aiStrikeCount || 0} 次
                      </span>
                      <span>·</span>
                      <span>更新于 {formatDateTime(a.updatedAt)}</span>
                      {typeof a.deletedAt === 'number' && a.deletedAt > 0 && <span>· 已软删除墓碑</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {a.status === 'blacklist' || a.status === 'auto_banned' || a.status === 'auto_banned_ai' ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('UNBLACKLIST_AUTHOR', a, `已解封作者「${a.name || a.authorId}」`)}
                          className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                        >
                          解封
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('WHITELIST_AUTHOR', a, `已将「${a.name || a.authorId}」设为白名单`)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          设为白名单
                        </button>
                      </>
                    ) : a.status === 'whitelist' ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('UNWHITELIST_AUTHOR', a, `已移出白名单「${a.name || a.authorId}」`)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          取消白名单
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('BLACKLIST_AUTHOR', a, `已拉黑「${a.name || a.authorId}」`)}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          拉黑
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('BLACKLIST_AUTHOR', a, `已拉黑「${a.name || a.authorId}」`)}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          拉黑
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void doAction('WHITELIST_AUTHOR', a, `已设为白名单「${a.name || a.authorId}」`)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          设为白名单
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}

// ========================= Sync Panel =========================

function SyncPanel({
  settings,
  secrets,
  commit,
  commitSecrets,
  syncStatus,
  refreshStatus,
  hasEncryptedApiKey,
  setHasEncryptedApiKey,
  ensureHostPermission,
  addToast,
  onReload,
}: {
  settings: Settings;
  secrets: LocalSecrets;
  commit: CommitSettings;
  commitSecrets: CommitSecrets;
  syncStatus: SyncStatus | null;
  refreshStatus: () => Promise<void>;
  hasEncryptedApiKey: boolean;
  setHasEncryptedApiKey: (v: boolean) => void;
  ensureHostPermission: (baseUrl: string) => Promise<{ ok: boolean; error?: string }>;
  addToast: (text: string, kind?: ToastItem['kind']) => void;
  onReload: () => Promise<void>;
}): React.ReactElement {
  const [syncing, setSyncing] = useState(false);
  const [testingByos, setTestingByos] = useState(false);
  const [byosResult, setByosResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [encryptBusy, setEncryptBusy] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const sync = settings.sync;
  const byos = sync.byos;
  const quota: ChromeSyncQuota | undefined = syncStatus?.chromeQuota;
  const used = quota?.bytesInUse ?? 0;
  const total = quota?.quota ?? 102400;
  const percent = Math.min(100, Math.round((used / total) * 1000) / 10);

  const updateSync = (patch: Partial<SyncSettings>) => {
    commit((prev) => {
      const nextSync: SyncSettings = { ...prev.sync, ...patch };
      const next: Settings = { ...prev, sync: nextSync };
      return { next, patch: { sync: nextSync } };
    });
  };

  type ByosPatch = Partial<Omit<SyncSettings['byos'], 'webdav' | 'gist'>> & {
    webdav?: Partial<WebDavConfig>;
    gist?: Partial<GistConfig>;
  };
  const updateByos = (patch: ByosPatch) => {
    commit((prev) => {
      const nextByos = {
        ...prev.sync.byos,
        ...patch,
        webdav: { ...prev.sync.byos.webdav, ...(patch.webdav || {}) },
        gist: { ...prev.sync.byos.gist, ...(patch.gist || {}) },
      };
      const nextSync: SyncSettings = { ...prev.sync, byos: nextByos };
      const next: Settings = { ...prev, sync: nextSync };
      return { next, patch: { sync: nextSync } };
    });
  };

  const handleSyncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    const res = await send<any>({ type: 'SYNC_NOW' });
    setSyncing(false);
    if (res?.ok) {
      addToast(`同步完成${res.pulled ? '（已合并远端数据）' : ''}`);
    } else {
      addToast(res?.error || '同步失败', 'error');
    }
    await refreshStatus();
    await onReload();
  };

  const handleToggleEncrypt = async (checked: boolean) => {
    const nextSync: SyncSettings = { ...sync, encryptApiKey: checked };
    updateSync({ encryptApiKey: checked });
    // Persist immediately before SAVE_SECRETS so background sees the latest toggle state
    await send<any>({ type: 'SAVE_SETTINGS', payload: { sync: nextSync } });
    const res = await send<any>({
      type: 'SAVE_SECRETS',
      payload: checked ? {} : { removeEncryptedApiKey: true },
    });
    if (res?.encryptedSynced) setHasEncryptedApiKey(true);
    if (checked && !res?.encryptedSynced && res?.encryptError) {
      addToast(`加密同步失败：${res.encryptError}`, 'error');
    }
    if (!checked) setHasEncryptedApiKey(false);
  };

  const handleEncryptNow = async () => {
    if (encryptBusy) return;
    setEncryptBusy(true);
    const res = await send<any>({
      type: 'ENCRYPT_SYNC_APIKEY',
      payload: { passphrase: secrets.syncPassphrase, apiKey: secrets.llmApiKey },
    });
    setEncryptBusy(false);
    if (res?.ok) {
      setHasEncryptedApiKey(true);
      addToast('API Key 已使用 AES-GCM 加密并写入 Chrome Sync');
    } else {
      addToast(res?.error || '加密同步失败', 'error');
    }
  };

  const handleDecryptNow = async () => {
    if (encryptBusy) return;
    setEncryptBusy(true);
    const res = await send<any>({
      type: 'DECRYPT_SYNC_APIKEY',
      payload: { passphrase: secrets.syncPassphrase },
    });
    setEncryptBusy(false);
    if (res?.ok) {
      commitSecrets({ llmApiKey: res.apiKey || '' }, true);
      addToast('已从云端解密并应用 API Key');
    } else {
      addToast(res?.error || '解密失败', 'error');
    }
  };

  const handleTestByos = async () => {
    if (testingByos) return;
    setByosResult(null);
    if (byos.provider === 'webdav') {
      if (!byos.webdav.serverUrl.trim()) {
        setByosResult({ ok: false, message: '请先填写 WebDAV 服务器地址' });
        return;
      }
      const perm = await ensureHostPermission(byos.webdav.serverUrl.trim());
      if (!perm.ok) {
        setByosResult({ ok: false, message: perm.error || '域名授权失败' });
        return;
      }
    } else if (byos.provider === 'gist') {
      const perm = await ensureHostPermission('https://api.github.com');
      if (!perm.ok) {
        setByosResult({ ok: false, message: perm.error || '域名授权失败' });
        return;
      }
    } else {
      setByosResult({ ok: false, message: '请先选择 WebDAV 或 GitHub Gist' });
      return;
    }
    setTestingByos(true);
    const res = await send<any>({ type: 'TEST_BYOS' });
    setTestingByos(false);
    setByosResult({ ok: Boolean(res?.ok), message: res?.message || (res?.ok ? '连接成功' : res?.error || '连接失败') });
  };

  const handleExport = async () => {
    const res = await send<any>({ type: 'EXPORT_DATA' });
    if (!res?.ok || !res.data) {
      addToast(res?.error || '导出失败', 'error');
      return;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    a.href = url;
    a.download = `zhihu-curator-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    addToast('已导出规则、画像与作者名单 JSON');
  };

  const handleImportFile = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const res = await send<any>({ type: 'IMPORT_DATA', payload: { json: text } });
      if (res?.ok) {
        addToast(`导入成功：含 ${res.authors ?? 0} 位作者记录`);
        await onReload();
        await refreshStatus();
      } else {
        addToast(res?.error || '导入失败', 'error');
      }
    } catch (e) {
      addToast(e instanceof Error ? e.message : '读取文件失败', 'error');
    }
  };

  return (
    <div className="space-y-5" data-panel="sync">
      <Card>
        <SectionTitle
          title="Chrome 原生同步"
          subtitle="登录同一 Chrome 账号的多台桌面设备开箱即用：自动同步降噪规则、《个人兴趣档案》与黑白名单（不含明文 API Key）。"
          right={
            <div className="flex items-center gap-2.5">
              <span className={`text-xs font-semibold ${sync.chromeSyncEnabled ? 'text-indigo-600' : 'text-slate-400'}`}>
                {sync.chromeSyncEnabled ? '已开启' : '已关闭'}
              </span>
              <Toggle
                checked={sync.chromeSyncEnabled}
                onChange={(v) => updateSync({ chromeSyncEnabled: v })}
                label="Chrome 原生同步"
                testId="chrome-sync-toggle"
              />
            </div>
          }
        />
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
            <span>chrome.storage.sync 配额用量</span>
            <span className="tabular-nums text-slate-800">
              {formatKb(used)} / 100 KB（{percent}%）
            </span>
          </div>
          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                percent > 85 ? 'bg-gradient-to-r from-rose-500 to-red-500' : 'bg-gradient-to-r from-indigo-500 to-violet-500'
              }`}
              style={{ width: `${Math.max(1, percent)}%` }}
            />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
            <span>键数量 {quota?.itemCount ?? 0}</span>
            <span>作者分片 {quota?.chunkCount ?? 0} 个（每片 ≤ 6KB）</span>
            <span>上次同步：{formatDateTime(syncStatus?.lastSyncAt)}</span>
            {syncStatus?.pendingPush && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-700">待推送（30 秒防抖）</span>
            )}
          </div>
          {syncStatus?.lastError && (
            <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              最近一次同步异常：{syncStatus.lastError}
            </div>
          )}
        </div>

        <div className="mt-4 rounded-xl border border-slate-100 bg-white p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-800">口令加密同步 API Key（可选）</div>
              <div className="mt-0.5 text-xs leading-relaxed text-slate-500">
                使用口令经 PBKDF2-SHA256（10 万次迭代）派生密钥，再以 AES-GCM 加密后写入 Chrome Sync；其他设备输入同一口令即可解密应用。
              </div>
            </div>
            <Toggle
              checked={sync.encryptApiKey}
              onChange={(v) => void handleToggleEncrypt(v)}
              label="加密同步 API Key"
              testId="encrypt-api-key-toggle"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <input
                type={showPass ? 'text' : 'password'}
                value={secrets.syncPassphrase}
                onChange={(e) => commitSecrets({ syncPassphrase: e.target.value })}
                placeholder="设置同步口令（至少 6 位）"
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 pr-14 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100"
              >
                {showPass ? '隐藏' : '显示'}
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleEncryptNow()}
              disabled={encryptBusy}
              className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
            >
              加密并同步 API Key
            </button>
            <button
              type="button"
              onClick={() => void handleDecryptNow()}
              disabled={encryptBusy}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              从云端解密应用
            </button>
            {hasEncryptedApiKey && (
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                云端已有加密副本
              </span>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-testid="sync-now-btn"
            onClick={() => void handleSyncNow()}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
          >
            {syncing && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />}
            {syncing ? '同步中…' : '立即同步'}
          </button>
          <span className="text-xs text-slate-400">
            浏览器启动时自动拉取 · 设置变更防抖 30 秒推送 · 每 30 分钟后台合并
          </span>
        </div>
      </Card>

      <Card>
        <SectionTitle
          title="云端全量同步（BYOS）"
          subtitle="自带存储：跨浏览器同步全量已读去重（近 7 天）、完整 Auto-Ban 作者库与不限 100KB 的配置。"
          right={
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-500">
              WebDAV / GitHub Gist
            </span>
          }
        />

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(
            [
              { key: 'none', title: '关闭', desc: '仅使用本机与 Chrome 原生同步', icon: '⭕' },
              { key: 'webdav', title: 'WebDAV', desc: '坚果云 / 群晖 NAS / Nextcloud / Alist', icon: '☁️' },
              { key: 'gist', title: 'GitHub Gist', desc: '私有 Gist · 需 gist 权限 Token', icon: '🐙' },
            ] as const
          ).map((opt) => {
            const active = byos.provider === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-byos-provider={opt.key}
                onClick={() => {
                  updateByos({ provider: opt.key });
                  setByosResult(null);
                }}
                className={`rounded-xl border p-3.5 text-left transition ${
                  active
                    ? 'border-indigo-500 bg-indigo-50/60 shadow-[0_0_0_3px_rgba(99,102,241,0.12)]'
                    : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-lg">{opt.icon}</span>
                  {active && <span className="h-2 w-2 rounded-full bg-indigo-600" />}
                </div>
                <div className="mt-2 text-sm font-bold text-slate-800">{opt.title}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-slate-500">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        {byos.provider === 'webdav' && (
          <div className="mt-4 grid grid-cols-1 gap-4 rounded-xl border border-slate-100 bg-slate-50/60 p-4 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">WebDAV Server URL</span>
              <input
                type="text"
                value={byos.webdav.serverUrl}
                onChange={(e) => updateByos({ webdav: { serverUrl: e.target.value } })}
                placeholder="https://dav.jianguoyun.com/dav/"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">账号 / 邮箱</span>
              <input
                type="text"
                value={byos.webdav.username}
                onChange={(e) => updateByos({ webdav: { username: e.target.value } })}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">应用密码（仅存本机）</span>
              <input
                type="password"
                value={secrets.webdavPassword}
                onChange={(e) => commitSecrets({ webdavPassword: e.target.value })}
                placeholder="WebDAV 应用密码"
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block md:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">同步文件路径</span>
              <input
                type="text"
                value={byos.webdav.path}
                onChange={(e) => updateByos({ webdav: { path: e.target.value } })}
                placeholder="/zhihu-curator-sync.json"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
          </div>
        )}

        {byos.provider === 'gist' && (
          <div className="mt-4 grid grid-cols-1 gap-4 rounded-xl border border-slate-100 bg-slate-50/60 p-4 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                GitHub Personal Access Token（仅需 gist 权限，仅存本机）
              </span>
              <input
                type="password"
                value={secrets.gistToken}
                onChange={(e) => commitSecrets({ gistToken: e.target.value })}
                placeholder="ghp_..."
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">Gist ID（留空则首次推送自动创建私有 Gist）</span>
              <input
                type="text"
                value={byos.gist.gistId}
                onChange={(e) => updateByos({ gist: { gistId: e.target.value } })}
                placeholder="自动创建"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">同步文件名</span>
              <input
                type="text"
                value={byos.gist.filename}
                onChange={(e) => updateByos({ gist: { filename: e.target.value } })}
                placeholder="zhihu-curator-sync.json"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-[13px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
              />
            </label>
          </div>
        )}

        {byos.provider !== 'none' && (
          <>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-white px-4 py-3">
              <div className="flex items-center gap-3">
                <Toggle
                  checked={byos.autoSync}
                  onChange={(v) => updateByos({ autoSync: v })}
                  label="BYOS 自动同步"
                  testId="byos-autosync-toggle"
                />
                <div>
                  <div className="text-xs font-semibold text-slate-700">定时自动同步</div>
                  <div className="text-[11px] text-slate-400">后台每 30 分钟 alarm 触发合并；开启后自动拉取与推送</div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-500">
                间隔
                <select
                  value={byos.intervalMinutes}
                  onChange={(e) => updateByos({ intervalMinutes: Number(e.target.value) })}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:border-indigo-400"
                >
                  <option value={15}>15 分钟</option>
                  <option value={30}>30 分钟</option>
                  <option value={60}>60 分钟</option>
                  <option value={180}>3 小时</option>
                </select>
              </label>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleTestByos()}
                disabled={testingByos}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:border-indigo-300 hover:bg-indigo-50/50 disabled:opacity-60"
              >
                {testingByos && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />}
                测试连接
              </button>
              <button
                type="button"
                onClick={() => void handleSyncNow()}
                disabled={syncing}
                className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
              >
                立即同步到云端
              </button>
              <span className="text-xs text-slate-400">上次 BYOS 同步：{formatDateTime(syncStatus?.lastByosAt)}</span>
            </div>
            {byosResult && (
              <div
                className={`mt-3 rounded-xl border px-4 py-3 text-xs ${
                  byosResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {byosResult.ok ? '✅ ' : '⚠️ '}
                {byosResult.message}
              </div>
            )}
          </>
        )}
      </Card>

      <Card>
        <SectionTitle
          title="离线备份（JSON 导入导出）"
          subtitle="导出全部降噪规则、自定义屏蔽词、兴趣档案、黑白名单与近 7 天已读集合；不包含明文 API Key 与 WebDAV/Gist 密码。"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-testid="export-btn"
            onClick={() => void handleExport()}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:border-indigo-300 hover:bg-indigo-50/50"
          >
            ⬇ 导出备份 JSON
          </button>
          <button
            type="button"
            data-testid="import-btn"
            onClick={() => importInputRef.current?.click()}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:border-indigo-300 hover:bg-indigo-50/50"
          >
            ⬆ 导入备份 JSON
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              void handleImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </Card>
    </div>
  );
}

// ========================= Main App =========================

export function OptionsApp(): React.ReactElement {
  const [tab, setTab] = useState<TabKey>('llm');
  const [settings, setSettings] = useState<Settings | null>(null);
  const settingsRef = useRef<Settings | null>(null);
  const [secrets, setSecrets] = useState<LocalSecrets | null>(null);
  const secretsRef = useRef<LocalSecrets | null>(null);
  const [hasEncryptedApiKey, setHasEncryptedApiKey] = useState(false);
  const [profileRevisionDue, setProfileRevisionDue] = useState(false);
  const [accountStats, setAccountStats] = useState<AccountSyncStats | null>(null);
  const [dailyBudget, setDailyBudget] = useState<DailyBudgetState | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [draftProfile, setDraftProfile] = useState('');
  const profileDirtyRef = useRef(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const pendingRef = useRef<SettingsPatch>({});
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSecretsRef = useRef<Partial<LocalSecrets>>({});
  const secretsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const addToast = useCallback((text: string, kind: ToastItem['kind'] = 'success') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, text, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const refreshStatus = useCallback(async () => {
    const res = await send<any>({ type: 'GET_SYNC_STATUS' });
    if (res?.ok && res.status) setSyncStatus(res.status);
  }, []);

  const loadAll = useCallback(async () => {
    const [res, st] = await Promise.all([send<any>({ type: 'GET_SETTINGS' }), send<any>({ type: 'GET_SYNC_STATUS' })]);
    if (res?.ok && res.settings) {
      settingsRef.current = res.settings;
      setSettings(res.settings);
      secretsRef.current = res.secrets;
      setSecrets(res.secrets);
      setHasEncryptedApiKey(Boolean(res.hasEncryptedApiKey));
      setProfileRevisionDue(Boolean(res.profileRevisionDue));
      setAccountStats(res.accountStats || null);
      setDailyBudget(res.dailyBudget || null);
      if (!profileDirtyRef.current) setDraftProfile(res.settings.profile.text || '');
    }
    if (st?.ok && st.status) setSyncStatus(st.status);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const flushSave = useCallback(async () => {
    const patch = pendingRef.current;
    pendingRef.current = {};
    if (Object.keys(patch).length === 0) return;
    setSaveState('saving');
    const res = await send<any>({ type: 'SAVE_SETTINGS', payload: patch });
    if (res?.ok) {
      setSaveState('saved');
      if (patch.sync) void refreshStatus();
    } else {
      setSaveState('error');
      addToast(res?.error || '保存配置失败', 'error');
    }
  }, [addToast, refreshStatus]);

  const flushSecrets = useCallback(async () => {
    const patch = pendingSecretsRef.current;
    pendingSecretsRef.current = {};
    if (Object.keys(patch).length === 0) return;
    const res = await send<any>({ type: 'SAVE_SECRETS', payload: patch });
    if (res?.ok) {
      if (res.encryptedSynced) setHasEncryptedApiKey(true);
      if (res.encryptError) addToast(`密钥已保存本机，但加密同步失败：${res.encryptError}`, 'error');
    } else {
      addToast(res?.error || '密钥保存失败', 'error');
    }
  }, [addToast]);

  const scheduleSave = useCallback(
    (immediate = false) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      setSaveState('saving');
      saveTimerRef.current = setTimeout(
        () => {
          saveTimerRef.current = null;
          void flushSave();
        },
        immediate ? 0 : 550,
      );
    },
    [flushSave],
  );

  const commit = useCallback<CommitSettings>(
    (updater) => {
      const prev = settingsRef.current;
      if (!prev) return;
      const { next, patch } = updater(prev);
      settingsRef.current = next;
      setSettings(next);
      pendingRef.current = { ...pendingRef.current, ...patch };
      scheduleSave();
    },
    [scheduleSave],
  );

  const commitSecrets = useCallback<CommitSecrets>(
    (patch, immediate = false) => {
      const prev = secretsRef.current;
      if (!prev) return;
      const next = { ...prev, ...patch };
      secretsRef.current = next;
      setSecrets(next);
      pendingSecretsRef.current = { ...pendingSecretsRef.current, ...patch };
      if (secretsTimerRef.current) clearTimeout(secretsTimerRef.current);
      secretsTimerRef.current = setTimeout(
        () => {
          secretsTimerRef.current = null;
          void flushSecrets();
        },
        immediate ? 0 : 500,
      );
    },
    [flushSecrets],
  );

  const saveNow = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (secretsTimerRef.current) {
      clearTimeout(secretsTimerRef.current);
      secretsTimerRef.current = null;
    }
    await flushSave();
    await flushSecrets();
  }, [flushSave, flushSecrets]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (secretsTimerRef.current) clearTimeout(secretsTimerRef.current);
    };
  }, []);

  const ensureHostPermission = useCallback(async (baseUrl: string): Promise<{ ok: boolean; error?: string }> => {
    let pattern: string | null = null;
    try {
      const u = new URL(baseUrl);
      const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
      if (u.protocol === 'http:' && !isLocal) {
        return {
          ok: false,
          error: '出于安全规范，扩展仅支持授权 https:// 或本机 http://localhost / http://127.0.0.1 地址；连接局域网服务请启用 HTTPS 或本地端口转发',
        };
      }
      // Match patterns do not accept ports; strip non-default ports so http://localhost:11434 maps to http://localhost/*
      if (u.protocol === 'http:' || u.protocol === 'https:') pattern = `${u.protocol}//${u.hostname}/*`;
    } catch {
      pattern = null;
    }
    if (!pattern) return { ok: false, error: 'Base URL 格式无效，请填写完整 https:// 或 http://localhost 地址' };
    try {
      if (typeof chrome !== 'undefined' && chrome.permissions?.request) {
        const granted = await chrome.permissions.request({ origins: [pattern] });
        if (!granted) return { ok: false, error: `未授予 ${pattern} 访问权限，LLM 请求会被拦截` };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }, []);

  const onProfileDirty = useCallback((dirty: boolean) => {
    profileDirtyRef.current = dirty;
  }, []);

  const reloadFromServer = useCallback(async () => {
    await loadAll();
  }, [loadAll]);

  if (!settings || !secrets) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-indigo-500 border-t-transparent" />
          <div className="text-sm font-medium text-slate-500">正在加载 Zhihu Curator 配置…</div>
        </div>
      </div>
    );
  }

  const currentTab = TABS.find((t) => t.key === tab)!;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto flex min-h-screen max-w-[1500px]">
        {/* Sidebar */}
        <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-slate-200/80 bg-white">
          <div className="flex items-center gap-3 px-5 pb-5 pt-6">
            <img src="../icons/icon128.png" alt="Zhihu Curator" className="h-10 w-10 rounded-xl shadow-md shadow-indigo-500/20" />
            <div>
              <div className="text-[15px] font-extrabold tracking-tight text-slate-900">Zhihu Curator</div>
              <div className="text-[11px] font-medium text-slate-400">自定义推荐算法 v2.0</div>
            </div>
          </div>
          <nav className="flex-1 space-y-1 px-3">
            {TABS.map((t) => {
              const active = t.key === tab;
              return (
                <button
                  key={t.key}
                  type="button"
                  data-tab={t.key}
                  onClick={() => setTab(t.key)}
                  className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                    active
                      ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-500/20'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className={active ? 'text-white' : 'text-slate-400 group-hover:text-indigo-600'}>
                    <NavIcon name={t.key} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight">{t.label}</span>
                    <span className={`block text-[10px] leading-tight ${active ? 'text-indigo-100/85' : 'text-slate-400'}`}>
                      {t.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
          <div className="border-t border-slate-100 px-5 py-4">
            <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
              <div className="font-semibold text-slate-700">🔒 隐私边界</div>
              除你主动配置的 LLM 与自有同步存储外，插件不上传任何 Cookie、收藏夹或浏览记录。
            </div>
            <div className="mt-3 flex items-center justify-between text-[10px] text-slate-400">
              <span>Manifest V3 · Chrome 111+</span>
              <span>MIT</span>
            </div>
          </div>
        </aside>

        {/* Main */}
        <main className="min-w-0 flex-1">
          <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur-md">
            <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-8 py-4">
              <div>
                <h1 className="text-lg font-bold tracking-tight text-slate-900">{currentTab.label}</h1>
                <p className="text-xs text-slate-500">
                  {tab === 'llm' && '配置 OpenAI Chat Completions 兼容接口，驱动 L3 批量语义精排'}
                  {tab === 'profile' && '从你的知乎收藏、点赞与关注中提炼专属兴趣偏好档案'}
                  {tab === 'rules' && '细粒度控制 L1 硬过滤、时间衰减与自定义屏蔽词'}
                  {tab === 'authors' && '管理手动黑名单、关注白名单与自动连坐的营销号'}
                  {tab === 'sync' && 'Chrome 原生同步、WebDAV / GitHub Gist 全量同步与离线备份'}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  {saveState === 'saving' && (
                    <>
                      <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                      <span className="text-amber-600">保存中…</span>
                    </>
                  )}
                  {saveState === 'saved' && (
                    <>
                      <span className="h-2 w-2 rounded-full bg-emerald-500" />
                      <span className="text-emerald-600">已自动保存</span>
                    </>
                  )}
                  {saveState === 'error' && (
                    <>
                      <span className="h-2 w-2 rounded-full bg-rose-500" />
                      <span className="text-rose-600">保存失败</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm">
                  <span className={`text-xs font-semibold ${settings.enabled ? 'text-indigo-700' : 'text-slate-400'}`}>
                    {settings.enabled ? '推荐算法运行中' : '插件已暂停'}
                  </span>
                  <Toggle
                    checked={settings.enabled}
                    onChange={(v) =>
                      commit((prev) => ({
                        next: { ...prev, enabled: v },
                        patch: { enabled: v },
                      }))
                    }
                    label="全局启用"
                    testId="global-enabled-toggle"
                  />
                </div>
              </div>
            </div>
          </header>

          <div className="mx-auto max-w-5xl px-8 py-7">
            {tab === 'llm' && (
              <LlmPanel
                settings={settings}
                secrets={secrets}
                dailyBudget={dailyBudget}
                commit={commit}
                commitSecrets={commitSecrets}
                saveNow={saveNow}
                ensureHostPermission={ensureHostPermission}
                addToast={addToast}
              />
            )}
            {tab === 'profile' && (
              <ProfilePanel
                settings={settings}
                accountStats={accountStats}
                profileRevisionDue={profileRevisionDue}
                draftProfile={draftProfile}
                setDraftProfile={setDraftProfile}
                onProfileDirty={onProfileDirty}
                onReload={async () => {
                  profileDirtyRef.current = false;
                  await reloadFromServer();
                }}
                addToast={addToast}
              />
            )}
            {tab === 'rules' && <RulesPanel settings={settings} commit={commit} />}
            {tab === 'authors' && <AuthorsPanel addToast={addToast} />}
            {tab === 'sync' && (
              <SyncPanel
                settings={settings}
                secrets={secrets}
                commit={commit}
                commitSecrets={commitSecrets}
                syncStatus={syncStatus}
                refreshStatus={refreshStatus}
                hasEncryptedApiKey={hasEncryptedApiKey}
                setHasEncryptedApiKey={setHasEncryptedApiKey}
                ensureHostPermission={ensureHostPermission}
                addToast={addToast}
                onReload={async () => {
                  profileDirtyRef.current = false;
                  await reloadFromServer();
                }}
              />
            )}
          </div>
        </main>
      </div>

      {/* Toasts */}
      <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-xl border px-4 py-3 text-xs font-medium shadow-lg ${
              t.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : t.kind === 'info'
                  ? 'border-sky-200 bg-sky-50 text-sky-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {t.kind === 'error' ? '⚠️ ' : t.kind === 'info' ? 'ℹ️ ' : '✅ '}
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
