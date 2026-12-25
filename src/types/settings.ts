import type { AiMarkedRecord } from './feed';

export type AuthorStatus = 'normal' | 'whitelist' | 'blacklist' | 'auto_banned' | 'auto_banned_ai';

export interface AuthorProfile {
  authorId: string;
  urlToken: string;
  name: string;
  headline: string;
  status: AuthorStatus;
  adStrikeCount: number;
  /** v2.0 新增：AI 灌水回答命中计数（达到阈值触发 auto_banned_ai） */
  aiStrikeCount?: number;
  createdAt: number;
  updatedAt: number;
  /** 软删除墓碑时间戳（用于多端同步防止旧设备复活已解封作者） */
  deletedAt?: number | null;
}

export interface CustomKeywordRule {
  id: string;
  pattern: string;
  isRegex: boolean;
  enabled: boolean;
}

export interface LlmConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  /** 0~90 最低展示分门槛 */
  minScore: number;
  /** 过时教程判定后的动作：直接拦截 / 仅警示扣分 */
  outdatedTutorialMode: 'block' | 'warn';
  /** 单次请求批量条数（10~15） */
  batchSize: number;
  /** v2.0 新增：每日 LLM 批量调用次数上限（0 表示不限制，默认 30） */
  dailyCallLimit: number;
  /** v2.0 新增：紧凑输出模式（正常放行条目省略 reason，降低输出 Token） */
  compactOutput: boolean;
}

export type OneClickAiAction = 'collapse' | 'hide' | 'badge';

export interface NoiseRules {
  blockExplicitAds: boolean;
  blockCommerceCards: boolean;
  blockYanxuan: boolean;
  blockVideos: boolean;
  enableAutoBan: boolean;
  autoBanThreshold: number; // 1~5
  enableSsrFallback: boolean;
  /** 强时效领域容忍月数（6~36，默认 24） */
  timeDecayMonths: number;
  /** 超过容忍月数后的动作 */
  timeDecayAction: 'block' | 'warn';
  blockStealthKeywords: boolean;
  customKeywords: CustomKeywordRule[];
  /** v2.0 新增：拦截知乎原生“AI 辅助创作/AI 生成”声明内容 */
  blockNativeAiLabel: boolean;
  /** v2.0 新增：直接拦截含未清理 Markdown 源码残留的回答（关闭时仅挂警示标） */
  blockMarkdownLeak: boolean;
  /** v2.0 新增：启用 AI 批量起号作者连坐（auto_banned_ai） */
  enableAiAutoBan: boolean;
  /** v2.0 新增：AI 起号连坐阈值（1~5，默认 2） */
  aiAutoBanThreshold: number;
  /** v2.0 新增：点击「一键标 AI」后的默认页面动作 */
  oneClickAiAction: OneClickAiAction;
  /** v2.0 新增：LLM 判定为 AI 低质八股文时的处理动作 */
  aiSlopAction: 'block' | 'warn';
  /** v2.0 新增：问题详情页自动静默折叠视口下方的 AI 回答 */
  autoCollapseAiOnQuestionPage: boolean;
}

export interface DailyBudgetState {
  date: string;
  calls: number;
  estInputTokens: number;
  estOutputTokens: number;
}

export interface UserInterestProfile {
  text: string;
  profileVersion: number;
  updatedAt: number;
}

export type ByosProviderType = 'none' | 'webdav' | 'gist';

export interface WebDavConfig {
  serverUrl: string;
  username: string;
  path: string;
}

export interface GistConfig {
  gistId: string;
  filename: string;
}

export interface SyncSettings {
  chromeSyncEnabled: boolean;
  encryptApiKey: boolean;
  byos: {
    provider: ByosProviderType;
    autoSync: boolean;
    intervalMinutes: number;
    webdav: WebDavConfig;
    gist: GistConfig;
  };
}

export type InferenceMode = 'local_server' | 'openai_direct' | 'offline_only';

export interface LocalServerConfig {
  baseUrl: string;
  timeoutMs: number;
  healthTimeoutMs: number;
  syncIntervalSec: number;
}

export interface Settings {
  enabled: boolean;
  /** v2.0 新增：三种运行模式切换（本机常驻服务 / OpenAI直连 / 纯离线） */
  inferenceMode: InferenceMode;
  localServer: LocalServerConfig;
  rules: NoiseRules;
  llm: LlmConfig;
  profile: UserInterestProfile;
  sync: SyncSettings;
  updatedAt: number;
}

/** 仅存本机的敏感凭据（默认永不同步，API Key 可选口令加密同步） */
export interface LocalSecrets {
  llmApiKey: string;
  localServerToken: string;
  webdavPassword: string;
  gistToken: string;
  syncPassphrase: string;
}

export interface SyncableSettings {
  inferenceMode?: InferenceMode;
  localServer?: LocalServerConfig;
  rules: NoiseRules;
  llm: LlmConfig;
  updatedAt: number;
}

export interface SeenSyncItem {
  uid: string;
  seenAt: number;
}

/** 多端同步快照（Chrome Sync 轻量同步 / BYOS 全量同步共用） */
export interface SyncSnapshot {
  version: 1;
  settings: SyncableSettings;
  profile: UserInterestProfile;
  authors: AuthorProfile[];
  seenItems: SeenSyncItem[];
  /** v2.0 新增：跨端同步的 AI 回答标记库（含软删除墓碑） */
  aiMarkedItems?: AiMarkedRecord[];
  exportedAt: number;
}

export interface AccountSyncStats {
  collections: number;
  collectionItems: number;
  votes: number;
  followees: number;
  lastSyncedAt: number;
}

export interface AccountSyncProgress {
  running: boolean;
  stage: string;
  current: number;
  total: number;
  message: string;
  error?: string;
  finishedAt?: number;
}

export interface AccountSamples {
  collections: Array<{ title: string; items: Array<{ title: string; author?: string }> }>;
  votes: Array<{ title: string; author?: string }>;
  followees: Array<{ authorId: string; urlToken: string; name: string; headline: string }>;
  collectedAt: number;
  source: 'api' | 'page';
}

export const SETTINGS_VERSION = 1;
export const DEFAULT_LLM_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_LLM_MODEL = 'deepseek-chat';
