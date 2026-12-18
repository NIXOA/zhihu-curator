export type AuthorStatus = 'normal' | 'whitelist' | 'blacklist' | 'auto_banned';

export interface AuthorProfile {
  authorId: string;
  urlToken: string;
  name: string;
  headline: string;
  status: AuthorStatus;
  adStrikeCount: number;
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
}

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

export interface Settings {
  enabled: boolean;
  rules: NoiseRules;
  llm: LlmConfig;
  profile: UserInterestProfile;
  sync: SyncSettings;
  updatedAt: number;
}

/** 仅存本机的敏感凭据（默认永不同步，API Key 可选口令加密同步） */
export interface LocalSecrets {
  llmApiKey: string;
  webdavPassword: string;
  gistToken: string;
  syncPassphrase: string;
}

export interface SyncableSettings {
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
