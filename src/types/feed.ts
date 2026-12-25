export type ContentType = 'answer' | 'article' | 'zvideo' | 'pin' | 'ad' | 'unknown';

export interface FeedItem {
  /** 内部唯一键，如 "answer_123456" */
  uid: string;
  /** 知乎原始对象 ID */
  id: string;
  type: ContentType;
  title: string;
  /** 清理 HTML 后的完整纯文本（用于关键词规则与切片生成） */
  plainText: string;
  /** 送给 LLM 的首尾拼接摘要：若正文 <= 420 字则传全文，否则取「前 250 字 + \n...\n + 后 150 字」 */
  llmExcerpt: string;
  /** 完整原始 HTML（优先取 target.content，其次 excerpt，用于精准扫描文末 MCN 好物卡片与外链） */
  rawHtml: string;
  url: string;
  author: {
    id: string;
    urlToken: string;
    name: string;
    headline: string;
    isOrg: boolean;
  };
  stats: {
    voteupCount: number;
    commentCount: number;
    thanksCount?: number;
  };
  timestamps: {
    createdTime: number; // Unix 秒（关键：防旧帖微调续命）
    updatedTime: number; // Unix 秒
  };
  flags: {
    isAd: boolean;
    isPaidOrYanxuan: boolean; // 盐选/付费内容
    hasMcnCard: boolean; // 好物推荐卡片
    hasCommerceLink: boolean; // 电商/卖课外链
    /** v2.0 新增：知乎原生“内容由 AI 生成/辅助”声明 */
    hasNativeAiLabel?: boolean;
    /** v2.0 新增：正文含未清理的 AI Markdown 复制残留（如 **粗体** / 行首 ###） */
    hasMarkdownLeak?: boolean;
  };
  /** 保留原始 JSON 对象引用，用于回填给知乎前端无缝渲染 */
  rawEntry: Record<string, unknown>;
}

export interface LlmItemScore {
  uid: string;
  relevanceScore: number; // 0-10，与用户画像匹配度
  qualityScore: number; // 0-10，信息密度与内容质量
  isStealthAd: boolean; // 是否隐性带货/软文/文末引流
  isOutdatedTutorial: boolean; // 是否已过时的教程/选购建议
  /** v2.0 新增：是否为模板化低质 AI 灌水八股文 */
  isAiGeneratedSlop?: boolean;
  isLowValueEmotion: boolean; // 是否纯情绪宣泄/编故事/标题党
  /** v2.0 预留（本机轻量判别器返回概率） */
  aiSlopProb?: number;
  stealthAdProb?: number;
  source?: 'local_ml' | 'llm_fallback' | 'llm_direct' | 'cache';
  tags: string[]; // 1~2 个精炼中文主题标签
  reason: string; // <= 18 字简短理由
}

export type FilterStage = 'L1_HARD' | 'L2_AUTOBAN' | 'L2_LOCAL_ML' | 'L3_LLM' | 'USER_MANUAL';

export type FilterCategory =
  | 'AD_EXPLICIT' // 明广 / 商业推广
  | 'AD_COMMERCE_CARD' // 好物卡片 / 电商外链 / 卖课
  | 'AD_STEALTH' // 隐性软广 / 文末引流
  | 'YANXUAN_PAID' // 盐选 / 付费故事
  | 'OUTDATED_TUTORIAL' // 过时教程 / 陈旧选购
  | 'AI_GENERATED_SLOP' // v2.0 新增：手动标记或自动识别的 AI 生成低质回答
  | 'LOW_QUALITY' // 低分 / 情绪水贴
  | 'BLACKLIST_AUTHOR' // 手动或自动拉黑的作者（含营销号 / AI起号连坐）
  | 'BLACKLIST_KEYWORD' // 自定义屏蔽词
  | 'DUPLICATE_SEEN'; // 近期已读去重

export type BadgeVariant = 'score' | 'tag' | 'warn_outdated' | 'warn_ai' | 'whitelist';

export interface DecisionBadge {
  text: string;
  variant: BadgeVariant;
}

export interface AiMarkedRecord {
  uid: string;
  url: string;
  title: string;
  authorId: string;
  authorName: string;
  authorUrlToken: string;
  source: 'manual' | 'local_ml' | 'llm' | 'native_label';
  markedAt: number;
  updatedAt: number;
  /** 软删除墓碑时间戳（支持多端撤销标记防复活） */
  deletedAt?: number | null;
}

export interface FilterDecision {
  uid: string;
  passed: boolean;
  finalScore: number; // 0-100 综合排序分
  stage?: FilterStage;
  category?: FilterCategory;
  reason?: string;
  /** v2.0 新增：是否应被问题详情页「一键折叠 AI」开关命中 */
  isAiCollapsible?: boolean;
  badges: DecisionBadge[];
  llmScore?: LlmItemScore;
  /** 便于卡片快捷操作定位作者（可选） */
  authorId?: string;
  authorName?: string;
  authorUrlToken?: string;
  /** 被拦截条目的展示元数据（回填回收站用） */
  meta?: {
    title?: string;
    url?: string;
    createdAt?: number;
    updatedAt?: number;
  };
}

export type DecisionMap = Record<string, FilterDecision>;

export interface FilteredLog {
  uid: string;
  title: string;
  url: string;
  authorId: string;
  authorName: string;
  authorUrlToken: string;
  category: FilterCategory;
  stage: FilterStage;
  reason: string;
  score: number;
  createdAt?: number;
  updatedAt?: number;
  filteredAt: number;
  /** 是否属于保底展示回填（不展示在回收站） */
  fallback?: boolean;
}
