import type {
  AuthorProfile,
  AuthorStatus,
  DailyBudgetState,
  LocalSecrets,
  Settings,
  SyncSnapshot,
} from './settings';
import type { AiMarkedRecord, DecisionMap, FilterCategory, FilteredLog, FilterStage } from './feed';

export const PAGE_MSG_SOURCE = 'zhihu-curator-page';
export const CS_MSG_SOURCE = 'zhihu-curator-cs';
export const FEED_INTERCEPT_REQ = 'ZC_FEED_INTERCEPT_REQ';
export const FEED_INTERCEPT_RES = 'ZC_FEED_INTERCEPT_RES';

export interface FeedInterceptRequest {
  source: typeof PAGE_MSG_SOURCE;
  type: typeof FEED_INTERCEPT_REQ;
  requestId: string;
  url: string;
  rawResponse: string;
}

export interface FeedInterceptResponse {
  source: typeof CS_MSG_SOURCE;
  type: typeof FEED_INTERCEPT_RES;
  requestId: string;
  modifiedResponse: string | null;
}

export interface ProcessFeedResult {
  ok: boolean;
  response: unknown;
  decisions: DecisionMap;
  blockedCount: number;
  passedCount: number;
  fallbackUsed: boolean;
  llmDegraded: boolean;
  llmDegradedReason?: string;
}

export interface TodayStats {
  date: string;
  totalBlocked: number;
  totalPassed: number;
  byCategory: Record<FilterCategory, number>;
  llmDegraded: boolean;
  llmDegradedReason?: string;
  cooldownUntil: number;
}

export interface ChromeSyncQuota {
  bytesInUse: number;
  quota: number;
  itemCount: number;
  chunkCount: number;
}

export interface SyncStatus {
  lastSyncAt: number;
  lastError?: string;
  syncing: boolean;
  chromeSyncEnabled: boolean;
  chromeQuota?: ChromeSyncQuota;
  byosProvider: string;
  byosConfigured: boolean;
  lastByosAt: number;
  pendingPush: boolean;
}

export interface ProcessClientMessage {
  type: string;
  payload?: any;
}

export interface ProcessFeedMessage {
  type: 'PROCESS_FEED';
  payload: { rawResponse: string | Record<string, unknown>; url?: string };
}

export interface SsrEntryMessage {
  type: 'PROCESS_SSR_ITEMS';
  payload: { entries: Array<Record<string, unknown>> };
}

export interface SsrResult {
  ok: boolean;
  decisions: DecisionMap;
}

export interface SaveSettingsMessage {
  type: 'SAVE_SETTINGS';
  payload: Partial<Settings>;
}

export interface SaveSecretsMessage {
  type: 'SAVE_SECRETS';
  payload: Partial<LocalSecrets>;
}

export interface TestLlmMessage {
  type: 'TEST_LLM';
  payload: { baseUrl: string; apiKey: string; model: string };
}

export interface GetSettingsResponse {
  ok: boolean;
  settings: Settings;
  secrets: LocalSecrets;
  hasEncryptedApiKey?: boolean;
}

export interface GetLogsMessage {
  type: 'GET_FILTERED_LOGS';
  payload?: { categories?: FilterCategory[]; limit?: number };
}

export interface ReleaseBlockedMessage {
  type: 'RELEASE_BLOCKED';
  payload: { uid: string };
}

export interface AuthorActionMessage {
  type: 'BLACKLIST_AUTHOR' | 'UNBLACKLIST_AUTHOR' | 'WHITELIST_AUTHOR' | 'UNWHITELIST_AUTHOR';
  payload: {
    authorId: string;
    urlToken?: string;
    name?: string;
    headline?: string;
    reason?: string;
  };
}

export interface GetAuthorsMessage {
  type: 'GET_AUTHORS';
  payload?: { statuses?: AuthorStatus[]; search?: string };
}

export interface BehaviorEventMessage {
  type: 'BEHAVIOR_EVENT';
  payload: {
    uid?: string;
    authorId?: string;
    type: string;
    dwellMs?: number;
    detail?: string;
    createdAt?: number;
  };
}

export interface ReportFeedbackMessage {
  type: 'REPORT_FEEDBACK';
  payload: {
    uid: string;
    authorId: string;
    authorName?: string;
    authorUrlToken?: string;
    type: 'mark_ad_outdated' | 'block_author';
    category?: FilterCategory;
    reason?: string;
  };
}

export interface SyncNowMessage {
  type: 'SYNC_NOW';
  payload?: { manual?: boolean };
}

export interface UpdateProfileMessage {
  type: 'UPDATE_PROFILE';
  payload: { text: string };
}

export interface LogsResponse {
  ok: boolean;
  logs: FilteredLog[];
  error?: string;
}

export interface AuthorsResponse {
  ok: boolean;
  authors: AuthorProfile[];
}

export interface SyncNowResponse {
  ok: boolean;
  pulled?: number;
  pushed?: boolean;
  error?: string;
  status?: SyncStatus;
}

export interface MarkAiAnswerMessage {
  type: 'MARK_AI_ANSWER';
  payload: {
    uid: string;
    url?: string;
    title?: string;
    authorId: string;
    authorName?: string;
    authorUrlToken?: string;
    source?: AiMarkedRecord['source'];
  };
}

export interface UnmarkAiAnswerMessage {
  type: 'UNMARK_AI_ANSWER';
  payload: {
    uid: string;
    rollbackStrike?: boolean;
  };
}

export interface ExportData {
  version: 1;
  exportedAt: number;
  settings: Omit<Settings, 'sync'> & { sync?: Settings['sync'] };
  authors: AuthorProfile[];
  seenItems: Array<{ uid: string; seenAt: number }>;
  aiMarkedItems?: AiMarkedRecord[];
  encryptedApiKey?: string;
}

export type { DailyBudgetState };

export type SyncProviderName = 'webdav' | 'gist';

export interface ProviderSyncResult {
  ok: boolean;
  snapshot?: SyncSnapshot | null;
  error?: string;
}

export interface LlmDegradeState {
  degraded: boolean;
  reason?: string;
  at: number;
}

export type { FilterStage };
