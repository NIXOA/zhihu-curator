# 知乎自定义推荐算法系统 — 完整开发文档（Zhihu Curator）

> **文档版本**：v2.0（基于 v1.1 已落地实现基座的增量升级版）
> **文档用途**：本文件为面向本地 Antigravity 开发流程的完整技术设计与实施规范（PRD + 双端架构 + 算法细节 + 数据模型 + 多端同步 + 本机常驻轻量判别服务 + Prompt 模板 + 里程碑验收），作为项目根设计文档驱动分阶段编码与测试。
>
> **v1.1 已实现基座（100% 保留，禁止倒退）**：
> 1. 知乎首页 **SSR 首屏水合兜底**（`ssrFallback.ts`）与 `fetch` + `XHR` 双拦截（`world: "MAIN"` 独立 IIFE），问题详情页回答流拦截（`isQuestionFeedUrl` 队列隔离）。
> 2. 签名安全补量机制（默认响应精简 + `chrome.storage.session` 持久化 `readyQueue` + 知乎前端自带签名自动补拉），彻底规避 `x-zse-96` 403 与 MV3 SW 30 秒休眠丢态。
> 3. **「首 250 字 + 尾 150 字」** 首尾切片 + `createdTime`/`updatedTime` 双时间校验（防改标点续命旧帖）+ 完整 `rawHtml` 扫描。
> 4. `optional_host_permissions` 动态授权、Ollama 本地 DNR 去 `Origin`（`ollamaDnr.ts`）、`.ContentItem[data-zop]` 精准卡片绑定。
> 5. 完整多端同步体系：Chrome 原生同步（6KB 分片 + PBKDF2/AES-GCM 加密 API Key + 软删除墓碑 LWW 合并）+ BYOS（WebDAV / GitHub Private Gist）全量同步。
>
> **v2.0 增量升级核心新增**：
> 1. **AI 回答全链路治理**：L1 原生 AI 声明 & 未清理 Markdown 源码残留初筛、全场景（首页/问题页/搜索页）**一键标记 AI 回答**（含 5 秒撤销 Toast、跨页永久回显）、AI 起号作者连坐（`aiStrikeCount` / `auto_banned_ai`）、L3 `isAiGeneratedSlop` 识别维度，以及 `ai_marked_items` 跨端同步（复用现有 Chrome Sync / WebDAV / Gist + 新本机服务）。
> 2. **问题详情页一键折叠 AI 回答 + 防跳屏 DOM 硬规范**：严禁 `element.remove()` 破坏知乎 React 虚拟 DOM，统一改用 `data-zc-collapsed="true"` + 隐藏正文 + 单行占位灰条；异步判定结果严格执行**仅静默折叠视口下方、视口内仅亮角标防跳屏**。
> 3. **Token 压缩与每日预算熔断器**：提供可选紧凑短 JSON 输出（放行项省略 `reason`）、Prefix Caching 友好排版与 `dailyCallLimit` 每日硬熔断，杜绝 API 费用失控。
> 4. **本机常驻轻量判别与多机同步服务（独立 `server/` 目录）**：`FastAPI + ONNX Runtime (bge-small-zh-v1.5 INT8) + 8 维风格特征 + 私有增量分类头 + K-Means 多中心兴趣向量 + SQLite (WAL)`，通过 **Tailscale + Bearer Token** 向你的多台电脑提供 20~300ms 毫秒级零费用判别与实时状态同步，保留 ≤10% 灰区 LLM 可选兜底与 **500ms 断线无缝降级**。

---

## 1. 项目概述与目标

### 1.1 背景与核心痛点
知乎网页端原生推荐流与问题详情页存在六大高频痛点：
1. **带货与隐性软广泛滥**：知乎好物卡片（MCN）、电商外链、知学堂卖课、以及“前半段科普、末尾引流公众号/评论区”的软文。
2. **过时教程频现**：历史高赞回答（如 3~6 年前的编程框架、AI 工具、软件配置、数码选购教程）仍被反复推送，甚至被通过微调标点刷新 `updated_time` 续命，实操价值已归零。
3. **AI 批量生成的水贴/八股文泛滥**：缺乏真实经历、直接复制大模型输出的模板化废话（空洞“总而言之/值得注意的是/1234分点”、残留未清理 Markdown 符号），以及批量起号的 AI 答主充斥推荐流与问题详情页。
4. **盐选与低质情绪帖占比高**：故事会、编造经历、标题党、制造焦虑或引战向内容占据信息流。
5. **信息茧房与流量倾斜**：推荐池被商业流量和热榜情绪主导，高信息密度内容难以触达。
6. **反馈机制弱、纯云端 API 延迟/费用与跨端割裂**：点击“不感兴趣”见效慢，全量走云端 API 有持续 Token 成本与 2~4 秒等待，多设备间黑名单、AI 标记与画像需要一致同步。

### 1.2 核心设计目标
在保持 v1.0 零服务器扩展完整可用的前提下，演进为支持**三种运行模式**的个人推荐系统：
* **模式 A — 本机常驻轻量服务模式（v2.0 新增，推荐主力）**：扩展连接本机/家庭主机上的 `server/`（通过 Tailscale 或局域网），享受 20~300ms 毫秒级零费用推理、多机实时同步与私有增量学习，仅对 ≤10% 灰区样本可选调用云端 Flash API。
* **模式 B — 纯 OpenAI 兼容直连模式（v1.0 现有模式增强）**：无需任何自建服务，直接调用 DeepSeek / Gemini Flash / Ollama，新增 AI 灌水维度、紧凑输出与每日调用预算熔断。
* **模式 C — 纯本地离线规则模式（零依赖 / 断线自动降级态）**：仅靠本地 L1 硬过滤 + IndexedDB 镜像（已标 AI、双通道连坐黑名单、自定义屏蔽词、时间衰减）；当模式 A（500ms 超时）或模式 B（8s 超时）不可用时自动无感降级，保证知乎首页零白屏。

### 1.3 推荐技术栈（保持根扩展结构不变，平级新增 `server/`）
* **浏览器扩展端（项目根目录 `src/`，保持 v1.0 布局不变）**：
  * Chrome Extension Manifest V3（Chrome 111+，`world: "MAIN"` 原生注入）
  * TypeScript 5 + React 18 + Vite 5 多入口构建 + Tailwind CSS（Shadow DOM 隔离）
  * 四层存储：`chrome.storage.session` + `chrome.storage.local` + `Dexie.js` (IndexedDB v2) + 多端同步（Chrome Sync / WebDAV / GitHub Gist / Local Server）
  * 单元测试：`Vitest`
* **本机常驻服务端（新增独立目录 `server/`，完全可选）**：
  * Python 3.11+ + `FastAPI` + `Uvicorn`
  * 轻量推理与增量学习：`onnxruntime` + `tokenizers` + `numpy` + `scikit-learn`（`LogisticRegression` + `MiniBatchKMeans`）
  * 持久化与多机同步：`SQLite`（WAL 模式，单文件零运维）
  * 常驻与安全互联：macOS `launchd` / `Docker` + **Tailscale** 加密内网 + Bearer Token 鉴权
  * 单元测试：`pytest`

---

## 2. 系统总体架构

### 2.1 三层漏斗与推荐管线

```mermaid
flowchart TD
    A0["首屏 SSR HTML 水合渲染 / 问题详情页 / 搜索页"] --> CS0["Content Script 首屏 DOM 兜底与异步扫描 (L1 + 一键标AI + 视口下方防跳屏折叠)"]
    A["知乎滚动/刷新请求推荐流与问题回答流 (fetch / XHR)"] --> B["MAIN World Hook 拦截 API"]
    B --> C["候选收集 (本次响应 + 溢出缓冲队列 / 问题页独立队列隔离)"]
    C --> D["数据适配层 ZhihuFeedAdapter (归一化 FeedItem + 首250尾150切片)"]
    D --> E["L1 极速硬过滤 (0ms / 完整 rawHtml + 原生AI声明 + Markdown残留 + 已标AI)"]
    E -- "拦截: 明广/好物/盐选/黑名单/已标AI/明显过期" --> R["拦截回收站 (IndexedDB)"]
    E -- "通过" --> F["L2 账号画像初筛 & 双通道连坐检测 (营销号 + AI起号)"]
    F -- "命中自动拉黑" --> R
    F -- "通过" --> G{"推理模式路由?"}
    G -- "模式A: 本机 Curator Server\n(ONNX Embedding + 风格特征 + 私有分类头, 20~300ms)" --> ML["L2.5 本机轻量判别器 (SQLite 实时同步)"]
    ML -- "灰区样本 & 未超每日预算" --> H["L3 LLM 批量语义精排 (首尾文本 + 双时间 + 预算熔断)"]
    ML -- "90%+ 明确样本" --> J["综合排序与多样性混排"]
    G -- "模式B: OpenAI 直连 (查缓存 + 预算熔断)" --> H
    G -- "模式C: 离线 / 500ms断线降级" --> I["本地画像规则打分"]
    H --> J
    I --> J
    J -- "低于阈值 / 隐性软广 / 过期教程 / AI灌水" --> R
    J -- "Top-N 优质条目" --> K["回填响应体 + DOM 增强 (按 data-zop 精准挂载角标 / 一键标AI / 防跳屏折叠)"]
    J -- "溢出优质条目 (仅首页)" --> Q["缓冲队列 readyQueue (chrome.storage.session)"]
    K --> L["行为采集 (停留/展开/划走/点赞/一键标AI/撤销)"]
    L -. "持续更新 & 触发私有分类头重训" .-> M["本地用户画像 & Auto-Ban / AI标记库"]
    M -. "跨设备同步" .-> S["多端同步层 (Chrome Sync / WebDAV / Gist / Curator Server)"]
    M -. "反哺" .-> F
    M -. "生成多中心兴趣向量 / 偏好摘要" .-> ML
    M -. "生成偏好摘要" .-> H
```

### 2.2 Chrome MV3 运行时模块通信拓扑

```mermaid
sequenceDiagram
    participant Page as 知乎网页 (MAIN World IIFE Hook)
    participant CS as Content Script (ISOLATED World)
    participant BG as Background Service Worker
    participant Session as chrome.storage.session
    participant DB as IndexedDB (Dexie)
    participant LLM as LLM Endpoint (云端 / Ollama)

    Note over Page,CS: 首屏加载完成时，CS 先对 SSR DOM 执行一次 L1 兜底扫描与角标挂载
    Page->>Page: 拦截 fetch / XHR (/api/v3/feed/topstory/recommend)
    Page->>CS: postMessage(FEED_INTERCEPT_REQ, rawResponse, nextUrl)
    CS->>BG: chrome.runtime.sendMessage(PROCESS_FEED)
    BG->>Session: 读取 readyQueue / 熔断冷却状态
    BG->>DB: 查已读表 / 黑白名单 / LLM 缓存
    BG->>BG: 执行 L1 硬过滤 + L2 画像初筛
    BG->>LLM: 批量发送待精排候选 (首250+尾150字, 超时熔断 8s)
    LLM-->>BG: 返回 Structured JSON 评分与标记
    BG->>DB: 写入 LLM 缓存 / 拦截回收站 / 更新营销号计数
    BG->>Session: 写回溢出 readyQueue 与会话统计
    BG-->>CS: 返回重排后的原始 Item 列表 + Decision Map
    CS-->>Page: postMessage(FEED_INTERCEPT_RES, modifiedResponse)
    Page->>Page: 构造新的 Response 交还知乎 React 渲染
    CS->>CS: MutationObserver 按 data-zop 精准挂载评分角标 / 警示 / 快捷操作
```

> [!IMPORTANT]
> **MV3 核心架构约束说明**
> 1. **为何由 MAIN World 原生注入（`world: "MAIN"` + `document_start`）**：绕开页面 CSP 限制，确保在知乎业务代码执行前完成 `fetch` 和 `XMLHttpRequest` 代理；打包为独立无依赖 IIFE。
> 2. **为何由 Background Service Worker 调 LLM 与云同步**：绕过知乎网页的 CSP 和 CORS 限制，配合 `optional_host_permissions` 动态授权任意第三方 API 域名。
> 3. **为何不用 SW 内存保存运行态**：MV3 Service Worker 空闲 ~30 秒即会被浏览器终止，所有缓冲队列、限频窗口与熔断截止时间必须持久化在 `chrome.storage.session` 或 IndexedDB。

---

## 3. 数据模型与接口适配层

### 3.1 核心 TypeScript 类型定义

```typescript
// src/types/feed.ts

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
    isPaidOrYanxuan: boolean;  // 盐选/付费内容
    hasMcnCard: boolean;       // 好物推荐卡片
    hasCommerceLink: boolean;  // 电商/卖课外链
    /** v2.0 新增：知乎原生“内容由 AI 生成/辅助”创作声明 */
    hasNativeAiLabel: boolean;
    /** v2.0 新增：正文含未清理的 AI Markdown 复制残留（如 **粗体** / 行首 ### ） */
    hasMarkdownLeak: boolean;
  };
  /** 保留原始 JSON 对象引用，用于回填给知乎前端无缝渲染 */
  rawEntry: Record<string, unknown>;
}

export interface LlmItemScore {
  uid: string;
  relevanceScore: number;      // 0-10，与用户画像匹配度
  qualityScore: number;        // 0-10，信息密度与内容质量
  isStealthAd: boolean;        // 是否隐性带货/软文/文末引流
  isOutdatedTutorial: boolean; // 是否已过时的教程/选购建议
  /** v2.0 新增：是否为模板化低质 AI 灌水八股文 */
  isAiGeneratedSlop: boolean;
  isLowValueEmotion: boolean;  // 是否纯情绪宣泄/编故事/标题党
  /** v2.0 新增（本机判别器返回）：0.0-1.0 概率置信度 */
  aiSlopProb?: number;
  stealthAdProb?: number;
  source?: 'local_ml' | 'llm_fallback' | 'llm_direct' | 'cache';
  tags: string[];              // 1~2 个精炼中文主题标签
  reason: string;              // <= 18 字简短理由（紧凑模式放行时可为空）
}

export type FilterStage = 'L1_HARD' | 'L2_AUTOBAN' | 'L2_LOCAL_ML' | 'L3_LLM' | 'USER_MANUAL';

export type FilterCategory =
  | 'AD_EXPLICIT'       // 明广 / 商业推广
  | 'AD_COMMERCE_CARD'  // 好物卡片 / 电商外链 / 卖课
  | 'AD_STEALTH'        // 隐性软广 / 文末引流
  | 'YANXUAN_PAID'      // 盐选 / 付费故事
  | 'OUTDATED_TUTORIAL' // 过时教程 / 陈旧选购
  | 'AI_GENERATED_SLOP' // v2.0 新增：手动标记或模型判定的 AI 生成低质回答
  | 'LOW_QUALITY'       // 低分 / 情绪水贴
  | 'BLACKLIST_AUTHOR'  // 手动或自动拉黑的作者（含营销号 / AI起号连坐）
  | 'BLACKLIST_KEYWORD' // 自定义屏蔽词
  | 'DUPLICATE_SEEN';   // 近期已读去重

/** v2.0 新增：跨页回显与多端同步的 AI 回答标记实体 */
export interface AiMarkedRecord {
  uid: string;
  url: string;
  title: string;
  authorId: string;
  authorName: string;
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
  badges: Array<{
    text: string;
    variant: 'score' | 'tag' | 'warn_outdated' | 'warn_ai' | 'whitelist';
  }>;
  llmScore?: LlmItemScore;
}
```

### 3.2 知乎 API 与首屏 DOM 适配清单

所有知乎原始字段必须经过 `src/core/adapter/zhihuAdapter.ts` 归一化：

| 用途 | 来源 / 端点（相对 `https://www.zhihu.com`） | 说明与关键字段 |
| :--- | :--- | :--- |
| **首屏 SSR 兜底** | 页面 DOM `.TopstoryItem` / `script#js-initialData` | 首次打开首页不触发推荐流 API 时，由 `ssrFallback.ts` 提取 `data-zop` 与卡片内容执行 L1 隐藏及角标挂载 |
| **首页推荐流拦截** | `/api/v3/feed/topstory/recommend`（兼容 `fetch` / `XHR`） | 拦截响应 `{ data: Entry[], paging: { next, is_end } }` |
| **DOM 卡片精准绑定** | `.ContentItem[data-zop]` 与 `meta[itemprop="url"]` | 从 `data-zop` 解析 `itemId` 与 `type` 拼出 `uid`（如 `answer_123456`），与 `FilterDecision` 精准映射，不依赖 DOM 顺序 |
| **当前用户信息** | `/api/v4/me` | 获取 `url_token`、`name`，作为同步收藏/点赞/关注的入口 |
| **收藏夹列表** | `/api/v4/members/{url_token}/favlists` | 获取用户所有收藏夹 ID 与标题（最高纯度正样本；404 时降级 `self/favlists`） |
| **收藏夹明细** | `/api/v4/collections/{id}/items` | 限频拉取收藏夹内的高质量回答与专栏文章 |
| **点赞与近期动态** | `/api/v3/moments/{url_token}/activities?desktop=true` | 提取 `verb` 含 `VOTE` 的赞同回答/文章（按 `paging.next` 游标翻页） |
| **关注答主列表** | `/api/v4/members/{url_token}/followees` | 构建优质答主白名单（V2 可进一步拉取动态做二度召回） |
| **不感兴趣反哺（V2 可选）** | 知乎原生负反馈操作 | 默认关闭；开启后严格限频（≥ 3 秒/次），可用于间接净化手机 App 推荐流 |

> [!NOTE]
> **适配层防脆弱设计**：
> 1. Phase 1 动工前须先从真实知乎首页抓取一份脱敏后的 `/api/v3/feed/topstory/recommend` 响应 JSON 作为 `tests/fixtures/recommend.sample.json`，确保所有字段解析贴合线上真实结构。
> 2. 兼容 `entry.target` 嵌套与扁平结构，兼容 `answer`、`article`、`zvideo`、`pin`、`feed_advert`、`ad` 等多种类型，任何字段缺失均提供安全默认值，绝不抛出未捕获异常阻塞原生流。

---

## 4. 核心算法与过滤引擎详细设计

### 4.1 推荐流补量、签名兼容与缓冲策略（重要修订）

知乎单次推荐流请求仅返回 6~10 条，且分页 URL 往往受 `x-zse-96` 等前端签名头约束（在 MAIN World 直接调用原生 `fetch(paging.next)` 只会携带 Cookie，**不会**自动生成知乎前端 JS 计算的自定义签名头）。

因此采用**「自适应双模式 + 持久化缓冲队列」**策略：
1. **默认安全模式（推荐，零风控风险）**：
   * 不强行用原生 `fetch` 手动翻页预拉，直接处理本次拦截到的 6~10 条候选。
   * 若通过数 ≥ 本页目标展示数（如 6 条），将前 6 条回填本次响应，溢出条目存入 `chrome.storage.session` 的 `readyQueue`。
   * 若通过数在 `1 ~ 5` 条，优先从 `readyQueue` 补齐；不足时直接返回已通过的条目——知乎前端检测到视口未填满时，会**自动使用自身完整的签名逻辑**立刻发起下一页请求，天然规避 403 风险。
   * **保底兜底**：仅当本批过滤后 **0 条通过且 `readyQueue` 为空**时，从 `LOW_QUALITY` 中取最高分的 2 条（打上灰标提示）返回，防止知乎前端因连续收到空数组而中止无限滚动。
2. **可选主动预拉模式（需实测验证放行后开启）**：
   * 若实测确认当前知乎版本对 `paging.next` 不校验 `x-zse-96`，可在设置页开启「主动预拉 1~2 页（间隔 600~1000ms）」，一次性攒齐 15~20 条合并送入 LLM 精排，并把最后一次预拉的 `paging.next` 写回响应体。
   * 一旦触发 HTTP `403` / `429`，立即自动降级回「默认安全模式」并进入 10 分钟熔断冷却。

---

### 4.2 L1 极速硬过滤规则引擎（零 Token）

#### A. 明广与带货卡片检测（基于完整 `rawHtml` 与 `plainText`）
命中以下任意一条即拦截并记录对应 `FilterCategory`：
1. **原生广告结构**：`entry.type === 'feed_advert'`、`Boolean(entry.ad_info)`、`Boolean(target.promotion_extra)`、`entry.card_type === 'ad'`。
2. **MCN 好物与商业卡片（正则扫描完整 `rawHtml`）**：
   * 包含 `data-draft-type="mcn-link-card"`、`mcn-link-card` 或 `zhihu.com/mcn`。
   * 包含电商/导购域名：`jd.com`、`u.jd.com`、`item.jd.com`、`taobao.com`、`s.click.taobao.com`、`tmall.com`、`pinduoduo.com`、`yangkeduo.com`、`suning.com`。
   * 包含知乎商业化/卖课组件：`zhihu.com/xen/`、`zhihu.com/education/`、`知学堂`、`付费咨询` 卡片标记。
3. **盐选与付费故事**：
   * `target.paid_info` 存在、`target.is_labeled === true` 且含盐选/故事标识、付费墙截断标记，或作者/专栏属于盐选官方号。
4. **引流与软广高频话术（扫描完整 `plainText`，尤其命中末尾段落；支持用户自定义增删）**：
   * 默认正则示例：`/(评论区|置顶评论).{0,8}(领取|链接|资料|干货|福利)|关注公众号.{0,12}回复|私信.{0,6}(发你|领取)|某宝.{0,6}搜|加.{0,4}(微信|vx|V信)/i`

#### B. 分领域时间衰减与「过时教程」治理（防微调续命）
同时计算**创建距今月数** `createdAgeMonths = (now - createdTime) / (30 * 86400)` 与**更新距今月数** `updatedAgeMonths = (now - updatedTime) / (30 * 86400)`：
1. **强时效领域识别**：标题或前 200 字命中强时效词典（可配置）：
   * 技术/工具类：`教程, 安装, 配置, 部署, 搭建, 环境, 报错, API, SDK, Python, React, Vue, Docker, Linux, Mac, Windows, AI, 大模型, LLM, Cursor, 插件, 工具推荐`
   * 消费/决策类：`选购, 推荐, 值得买, 避坑, 攻略, 排行榜, 性价比, 哪款好, 手机, 笔记本, 显卡, 耳机, 相机, 考研, 留学, 政策, 求职`
2. **衰减策略（默认阈值可配）**：
   * **强过时直接触发**：命中强时效词典，且 `updatedAgeMonths > 24`（默认 2 年）→ L1 阶段直接标记 `OUTDATED_TUTORIAL`（支持设为“直接拦截”或“强降权 -40 分 + 红标警示”）。
   * **疑似“改标点续命”检测**：命中强时效词典，且 `createdAgeMonths > 36` 但 `updatedAgeMonths <= 12` → 在进入 L3 时显式传给 LLM 核查是否属于旧内容微调；若未开启 LLM，则自动挂载 `⚠️ 创建于 YYYY年 · 注意时效` 警示角标。
   * **轻度老化区间**：命中强时效词典且 `12 < updatedAgeMonths <= 24` → 送入 L3 由 LLM 判定；即使放行，也在卡片顶部挂载 `⚠️ YYYY年更新 · 可能过时` 警示角标。
   * **常青领域豁免**：未命中强时效词典（数学、历史、哲学、文学、底层原理）免时间衰减惩罚。

#### C. AI 回答瞬时初筛（v2.0 新增，0ms 离线可用）
1. **已手动标记的 AI 回答**：查询本地 `ai_marked_items` 表命中有效（未软删除）的 `source === 'manual'` 记录，直接按用户配置拦截、折叠或挂 `🤖 已标AI` 醒目红标。
2. **知乎原生 AI 声明**：检测 `target.content_sign` / 创作声明字段（含“AI 辅助创作” / “内容由 AI 生成”），开启 `blockNativeAiLabel` 时直接拦截或默认打 `🤖 AI声明` 角标。
3. **未清理的 AI Markdown 复制残留**：正则扫描 `plainText` 中高频出现未渲染的 `**...**` 成对加粗或行首 `### ` / `#### ` 标题源码，命中置 `hasMarkdownLeak = true`，挂 `🤖 疑似AI粘贴` 警示并作为本机判别器/LLM 的强特征信号。

---

### 4.3 L2 账号画像建模、双通道连坐与一键标记 AI 回答

#### A. 账号数据冷启动画像（一键同步 + 签名降级方案）
用户点击设置页「同步知乎账号画像」后，串行限频拉取：
1. 收藏夹列表 + 每个收藏夹前 30 条内容（上限 300 条，权重 `1.0`）。
2. 近 150 条赞同记录（权重 `0.6`）。
3. 关注的答主列表（上限 300 人，写入 `author_profiles` 标记 `status = 'whitelist'`）。

> **接口风控降级策略**：同步请求优先由已打开的知乎标签页上下文代理发起（带上最新 Cookie）；若实测部分 `/api/v4/` 接口强校验前端签名，则提供「一键打开知乎个人收藏/赞同页并由 Content Script 在用户翻页时自动静默采集」的辅助模式，确保 100% 可用且零风控。

**双路径画像提炼**：
* **模式 B（OpenAI 直连）**：由 LLM 总结为 300~500 字《个人兴趣与偏好档案》，支持手动编辑并递增 `profileVersion`。
* **模式 A（本机 Curator Server，v2.0 新增）**：同步数据一并上报 `POST /v1/profile/sync`，由服务端使用 `bge-small-zh-v1.5` 编码并执行 **K-Means 多中心聚类（$K=6\sim 10$ 个兴趣簇中心向量）**，彻底避免单一均值向量把跨领域兴趣糊成一团。

#### B. 双通道自动连坐黑名单（营销号 + AI 起号）
本地 `author_profiles` 表记录每位遇到的答主状态：
* **带货营销号连坐（v1.0 已有）**：
  * 命中 `AD_COMMERCE_CARD` 或 `AD_STEALTH` 时 `adStrikeCount += 1`；商务导流简介首次入库额外 `+1`；达到 `autoBanThreshold`（默认 2，可配 1~5）且非白名单时自动置 `status = 'auto_banned'`。
* **AI 批量起号连坐（v2.0 新增）**：
  * 回答被用户**一键标记为 AI 回答**、或被本机判别器/LLM 判定为 `AI_GENERATED_SLOP` 时，`aiStrikeCount += 1`。
  * 达到 `aiAutoBanThreshold`（默认 2，可配 1~5）且非白名单时自动置 `status = 'auto_banned_ai'`：后续首页推荐流 L1 阶段 0ms 直接拦截，问题详情页默认自动折叠为单行灰条 `🤖 高频AI作者（已折叠）`。

#### C. 全场景一键标记 AI 回答 & 问题详情页防跳屏一键折叠（v2.0 新增）
1. **一键标记 AI 回答（首页卡片 + 问题详情页 + 搜索结果页）**：
   * 点击 `🤖 标记AI` 后执行 4 步原子联动：
     1. **即时视觉反馈 + 5 秒撤销 Toast**：按 `oneClickAiAction`（`collapse` 原地折叠灰条 / `hide` 隐藏入回收站 / `badge` 原地置灰打标）立即响应；点击 Toast「撤销」完整回滚 `ai_marked_items`（写软删除墓碑）、`aiStrikeCount` 与 DOM 状态。
     2. **跨页永久记忆与多端同步**：写入 `ai_marked_items`（`source: 'manual'`），无论在首页、问题页还是搜索页再次刷到同一 `uid` 自动回显，并触发多端同步（Chrome Sync / WebDAV / Gist / 本机 Server）。
     3. **作者连坐计数**：`aiStrikeCount += 1`，达到阈值时 Toast 追加提示已触发 `auto_banned_ai`。
     4. **训练样本沉淀**：连同 `plainText` 切片上报本机 `POST /v1/feedback`（或在模式 B 记入 `behavior_events`），持续提升后续识别精度。
2. **问题详情页「一键折叠所有 AI 回答」与防跳屏 DOM 硬规范**：
   * 在右下角悬浮胶囊与问题页顶部提供全局切换开关：`🤖 折叠 AI 回答 (N)`。
   * **异步无感扫描 + 防跳屏策略**：打开问题页不阻塞渲染；Content Script 捕获视口及下方预加载的回答送往推理端（本机服务约 100ms 返回）。结果回来后判断卡片位置 `rect.top`：
     * **位于当前视口下方（`rect.top > window.innerHeight`）**：静默自动折叠，向下滚动时已整洁收起，零跳屏；
     * **位于当前视口内或上方**：绝不突然塌陷高度把读者视线顶飞，仅在卡片右上角亮起 `🤖 疑似AI (92%) [折叠]` 胶囊。
   * **防 React 崩溃 DOM 规范（硬约束）**：**严禁对知乎 `.TopstoryItem` / `.AnswerItem` 调用 `element.remove()`**；统一通过给外层卡片打 `data-zc-collapsed="true"` 属性 + CSS 隐藏 `.RichContent` 正文容器 + 在顶部插入轻量占位灰条实现折叠，点击「临时展开」仅移除属性，100% 不破坏知乎 React 虚拟 DOM。

#### D. 隐式用户行为反馈
Content Script 利用 `IntersectionObserver` 和点击事件监听，采集本地行为写入 `behavior_events`：
* **强正反馈**：赞同、收藏、关注答主、回收站中点击「误杀放行 / 取消AI标记」。
* **弱正反馈**：点击「阅读全文」且有效页面可见停留时长 > 30 秒。
* **弱负反馈**：视口曝光后 < 2 秒快速划走且未展开。
* **强负反馈**：点击注入按钮「一键标 AI」「屏蔽此作者」或「标记软广/过时」。
* **增量进化**：模式 B 下每累计 30 条强反馈提示 LLM 增量修订画像；模式 A 下每累计 10 条新反馈由本机服务端异步秒级重训私有分类头。

---

### 4.4 L3 LLM 批量语义精排引擎

#### A. 请求规范与「首尾拼接」切片策略
* 每次批量发送 **10~15 条**通过 L1/L2 的候选内容（默认安全模式下按单次通过条数成批发送，不空等凑满）。
* 单条正文采用**首尾拼接**而非仅截头部，防止放过“前段科普、文末带货/引流”的隐性软广；同时传入 `created` 与 `updated` 双时间：
```json
{
  "uid": "answer_3456789",
  "title": "如何看待 2026 年的端侧大模型发展？",
  "excerpt": "正文前 250 字...\n[...略...]\n...正文末尾 150 字",
  "author": "张三 (AI系统架构师)",
  "created": "2026-09",
  "updated": "2026-10",
  "votes": 420,
  "comments": 65
}
```
（单条约 160~220 tokens，使用 DeepSeek / Gemini Flash 单批调用成本极低，不到 ¥0.003）

#### B. 内置 Prompt 模板（`src/core/llm/prompts.ts`）

**System Prompt：**
```text
你是一个高标准的信息流策展与反垃圾评估引擎。当前时间是 {{CURRENT_YEAR_MONTH}}。
你的任务是根据用户的个人兴趣档案，对一批知乎候选内容进行批量打分与风险识别。

【用户个人兴趣与偏好档案】
{{USER_INTEREST_PROFILE}}

【核心评估标准】
1. relevanceScore (0-10): 与用户兴趣档案的契合度。高度契合 8-10，有一定扩展价值 5-7，无关 0-4。
2. qualityScore (0-10): 信息密度、逻辑严谨度与原创含金量。硬核干货/深度分析 8-10，普通讨论 5-7，水贴/洗稿/复读机 0-4。
3. isStealthAd (boolean): 是否为隐性带货、软文评测、卖课引流、理财/培训营销、或伪装成科普的商业推广。请特别留意 excerpt 末尾部分是否出现引流公众号、评论区领资料、推荐具体店铺/品牌/课程等话术。
4. isOutdatedTutorial (boolean): 结合当前时间 ({{CURRENT_YEAR_MONTH}}) 与 created/updated 时间判断——如果内容属于软件配置、编程框架、AI工具、数码选购、政策攻略等强时效领域且明显已过时（警惕创建于多年前但近期仅微调的旧帖），标为 true；基础学科/历史/人文等常青内容标为 false。
5. isAiGeneratedSlop (boolean): 是否为典型的低质 AI 生成/模板化洗稿八股文（表现为：缺乏真实第一人称经历或具体数据、大量空洞套话如“总而言之/值得注意的是/综上所述”、机械堆砌“首先/其次/再次”分点且无实质信息增量、或残留未清理的 Markdown 符号）。注意：若作者借助 AI 排版但包含真实独到经验与高信息密度，标为 false。
6. isLowValueEmotion (boolean): 是否为编故事、贩卖焦虑、性别/地域对立引战、纯情绪宣泄或低质标题党。
7. tags: 1~2个极简中文主题标签（每个不超过4个字）。
8. reason: 不超过18字的中文评语（紧凑模式下仅在任意风险标记为 true 或低分拦截时输出，正常放行可输出空字符串以节省输出 Token）。

【输出要求】
严格输出合法的 JSON 对象，不要包含任何 Markdown 代码块标记或额外说明，格式如下：
{
  "results": [
    {
      "uid": "输入中的uid",
      "relevanceScore": 8.5,
      "qualityScore": 9.0,
      "isStealthAd": false,
      "isOutdatedTutorial": false,
      "isAiGeneratedSlop": false,
      "isLowValueEmotion": false,
      "tags": ["端侧AI", "架构"],
      "reason": ""
    }
  ]
}
```

#### C. 综合排序公式与过滤阈值
拿到 `LlmItemScore`（或本机判别器评分）后，先执行布尔/高置信度过滤：
* `isStealthAd === true`（或本机 `stealthAdProb >= 0.72`）→ 拦截（`AD_STEALTH`），`adStrikeCount += 1`。
* `isOutdatedTutorial === true` → 拦截（`OUTDATED_TUTORIAL`，或在“仅警示”模式下扣分打标放行）。
* `isAiGeneratedSlop === true`（或本机 `aiSlopProb >= 0.72`）→ 按 `aiSlopAction` 拦截（`AI_GENERATED_SLOP`）或强降权 `-30` 分并打 `🤖 疑似AI` 警示标（同时在问题页支持一键折叠），写入 `ai_marked_items` 并执行 `aiStrikeCount += 1`。
* `isLowValueEmotion === true` → 拦截（`LOW_QUALITY`）。

对剩余通过的内容，计算 0~100 综合排序分：

$$
S_{\text{final}} = \left( 0.55 \times R + 0.45 \times Q \right) \times 10 + B_{\text{whitelist}} - P_{\text{decay}} + \epsilon_{\text{explore}}
$$

* $R$ = `relevanceScore` (0~10)，$Q$ = `qualityScore` (0~10)
* $B_{\text{whitelist}}$：白名单作者加权（默认 `+8` 分）
* $P_{\text{decay}}$：强时效内容轻度老化惩罚（12~24 个月扣 `8~15` 分）
* $\epsilon_{\text{explore}}$：防茧房探索微扰（对 `qualityScore >= 8.0` 且 `relevanceScore` 在 4~6 的跨界高质内容给予 `+6` 分破圈奖励，每批最多 1 条）
* **最低展示阈值**：默认 `S_final >= 55`（设置页 0~90 可调）。

#### D. 降级、Token 压缩与每日预算熔断（v2.0 增强）
* **Prefix Caching 友好**：System Prompt 与用户画像固定置顶，仅变化末尾候选数组，充分利用 DeepSeek / Gemini / OpenAI 自动前缀缓存折扣（输入降价 50%~90%）。
* **每日调用预算硬熔断**：在 `chrome.storage.local`（模式 B）或服务端 `daily_budget` 表（模式 A）按自然日记录调用次数与估算 Token；达到用户设定的 `dailyCallLimit`（如默认 30 次/天）自动熔断并降级为本机轻量判别器/本地规则，绝不超支。
* **超时与异常容错**：云端 LLM 保持 8 秒超时熔断，本机常驻服务设置 500ms 健康探测 / 2.5s 推理超时与 60 秒熔断冷却；响应解析保留容错提取器，任何异常自动无感降级不卡页面。

---

### 4.5 本机常驻轻量判别与多机同步服务（`server/`，v2.0 新增）

> 本模块完全可选：不部署时扩展依然以 v1.0 纯前端模式完整运行；部署在本机或家庭常驻 Mac/NAS 后，可通过 Tailscale 为你的所有电脑提供 **20~300ms 毫秒级零费用判别 + 实时多机同步 + 私有增量学习**。

#### A. 轻量模型选型与推理管线（ONNX Runtime，内存 400~800MB）

| 组件 | 推荐模型（可配置替换） | 大小 / 单批15条耗时 | 职责 |
| :--- | :--- | :--- | :--- |
| **语义 Embedding** | `BAAI/bge-small-zh-v1.5` (ONNX INT8)<br>*(高配可选 `bge-m3`)* | ~50MB<br>CPU ~80ms / MPS ~20ms | 1. 编码收藏夹/点赞构建多中心兴趣向量<br>2. 作为私有增量分类头的 512 维语义输入 |
| **AI 文本基础判别器** | 开源多语言 AI 文本检测 Encoder（XLM-RoBERTa / DeBERTa-v3 微调 ONNX 版，按开关懒加载） | ~280MB<br>CPU ~180ms / MPS ~45ms | 提供冷启动阶段的零样本 AI 生成基础概率 `baseAiProb` |
| **风格统计特征提取器** | 纯 Python/Numpy 8 维特征（0ms） | <1MB / ~1ms | 分点编号密度、AI 套话词频（“总而言之/值得注意的是/综上所述/双刃剑/赋能”）、Markdown 残留、句长标准差、第一人称细节词密度、段落对称度、文末导流词频、内容月龄 |
| **私有增量分类头** | `scikit-learn` `LogisticRegression`（L2 正则，分别拟合 `ai_slop` 与 `stealth_ad`） | <5MB / <2ms | 输入：`concat(bge_embedding_512d, style_features_8d, baseAiProb)`；累计新增 ≥ 10 条手动反馈即后台秒级重训（< 0.5s），持续贴合知乎语境 |

#### B. 多中心兴趣原型向量（K-Means）
将账号收藏夹（权重 `1.0`）与近 150 条赞同（权重 `0.6`）编码后通过 `MiniBatchKMeans` 聚为 $K = 6 \sim 10$ 个兴趣簇中心向量 $\vec{c}_k$，推理时取候选向量 $\vec{v}$ 与最近兴趣簇的加权余弦相似度映射到 0~10 分：

$$
R = \text{clip}\left( \frac{\max_{k} \cos(\vec{v}, \vec{c}_k) - \tau_{\min}}{\tau_{\max} - \tau_{\min}} \times 10,\ 0,\ 10 \right)
$$

（默认校准区间 $\tau_{\min} = 0.35,\ \tau_{\max} = 0.80$）。

#### C. 灰区 LLM 兜底路由（可选，≤ 10% 流量）
仅当服务端开启灰区兜底且未超当日 `daily_budget` 时，对以下不确定样本按需调用便宜云端 Flash API 做终审：
1. 判别器置信度落在灰区：`0.40 <= aiSlopProb <= 0.70` 或 `0.40 <= stealthAdProb <= 0.70`；或
2. 命中强时效词典且 `12 < updatedAgeMonths <= 24`（或“改标点续命”旧帖）。

#### D. 服务端 REST API 契约与 SQLite Schema

除 `/v1/health` 外均须携带 `Authorization: Bearer <CURATOR_TOKEN>`（首次启动自动在 `~/.zhihu-curator/config.json` 生成 32 字节高熵 Token）：

| 方法与路径 | 说明 | 核心请求 / 响应摘要 |
| :--- | :--- | :--- |
| `GET /v1/health` | 健康检查与版本探测 | 响应：`{ status: "ok", modelsLoaded, syncVersion, llmBudgetRemaining }` |
| `POST /v1/score` | 批量毫秒级判别与重排 | 请求：`{ deviceId, pageContext: "feed" \| "question", items }`；响应：`{ results, syncVersion, latencyMs }` |
| `POST /v1/feedback` | 上报标 AI / 撤销 / 拉黑 / 放行 | 请求：`{ deviceId, action, item, author }`；响应：`{ ok, syncVersion, authorStrike }` |
| `GET /v1/sync/state` | 多机增量拉取黑名单与 AI 库 | `?since={syncVersion}` → `{ syncVersion, aiMarked, authors, deletedUids }` |
| `POST /v1/profile/sync` | 上传收藏/点赞/关注重建兴趣簇 | `{ collections, votes, followees }` → `{ ok, centroidCount, whitelistCount, profileVersion }` |
| `POST /v1/retrain` | 手动触发私有分类头重训 | `{}` → `{ ok, aiSamples, adSamples, durationMs }` |

**SQLite (`curator.db`, WAL 模式) 核心表**：
`ai_marked_items`（含软删除支持多机撤销）、`author_profiles`（`ad_strike_count` + `ai_strike_count`）、`feedback_samples`（含预计算 Embedding 供秒级重训）、`interest_centroids`、`score_cache`（14 天 TTL）、`daily_budget`、`sync_meta`。

#### E. 多机安全互联与开机常驻
* **组网方式**：推荐 **Tailscale** 私有加密内网（插件填 `http://<MagicDNS主机名>:8765` + Bearer Token），备选局域网静态 IP 或 Cloudflare Tunnel；**严禁公网无加密裸奔端口**。
* **常驻进程**：提供 `scripts/install_launchd.sh`（macOS `~/Library/LaunchAgents/com.zhihucurator.server.plist` 开机自启 + 崩溃拉起）与 `server/docker-compose.yml`。

---

## 5. 存储架构与多端同步设计

### 5.1 四层本地存储划分

| 存储介质 | 存放数据 | 生命周期与原因 |
| :--- | :--- | :--- |
| **`chrome.storage.session`** | `readyQueue`（缓冲队列）、`cooldownUntil`（风控冷却时间戳）、`sessionStats`（本次拦截统计） | 浏览器会话内持久，跨 Service Worker 30 秒休眠不丢失，关闭浏览器自动清理 |
| **`chrome.storage.local`** | `localSecrets`（LLM `apiKey`、WebDAV 密码 / Gist Token）、本机配置镜像、同步游标 `lastSyncCursor` | 永久存于本机，默认不随 Chrome 云端同步，防止密钥泄露 |
| **`IndexedDB (Dexie.js)`** | `seen_items`、`filtered_logs`、`llm_cache`、`author_profiles`、`behavior_events`、`user_profile` | 承载大容量高频读写与索引查询 |
| **`chrome.storage.sync` / 云同步** | 过滤规则、《个人兴趣档案》、自定义屏蔽词、黑白名单（以及可选全量云同步数据） | 负责跨设备自动同步与冲突合并 |

#### Dexie 数据库结构（`ZhihuCuratorDB`，v2.0 升级至 `version(2)` 平滑迁移）

| 表名 | 主键与索引 | 用途与清理策略 |
| :--- | :--- | :--- |
| `seen_items` | `&uid, seenAt` | 已展示内容，默认 7 天内去重；定期清理超过 30 天的记录 |
| `filtered_logs` | `&uid, category, filteredAt` | 拦截回收站数据源；保留最近 500 条 |
| `llm_cache` | `&cacheKey, cachedAt` | Key 为 `${uid}_${updatedTime}_${profileVersion}`；保留 14 天 |
| `author_profiles` | `&authorId, urlToken, status, adStrikeCount, aiStrikeCount, updatedAt` | 作者状态（`whitelist` / `blacklist` / `auto_banned` / `auto_banned_ai` / `normal`）、带货计数、AI 灌水计数、软删除时间 `deletedAt` |
| `ai_marked_items` *(v2.0 新增)* | `&uid, authorId, source, markedAt, updatedAt` | 持久化手动标记与自动识别的 AI 回答（含 `deletedAt` 软删除墓碑），用于首页/问题页/搜索页跨页回显与多端同步 |
| `behavior_events` | `++id, uid, authorId, type, createdAt` | 隐式与显式行为日志（含 `mark_ai` / `unmark_ai`，保留最近 1000 条） |
| `user_profile` | `&key` | 冷启动统计、LLM 总结的《个人兴趣档案》及 `profileVersion` |

---

### 5.2 多端同步架构（跨桌面端 + 可选全量云同步 + 移动端联动）

针对不同用户的多端场景，设计**三层渐进式同步方案**，无需搭建中心服务器，完全保留数据隐私：

#### 层级 1：内置零成本 Chrome 原生同步（`chrome.storage.sync`，Phase 3 交付）
只要多台电脑（Mac / Windows / Linux）登录同一个 Chrome 账号并开启“扩展程序同步”，**开箱即用、零配置**：
* **配额约束与分片设计**：`chrome.storage.sync` 总上限 100 KB，单 Key 上限 8 KB。按业务拆分为独立 Key：
  * `sync_rules_v1`（~2 KB）：降噪开关、时间阈值、最低分门槛、自定义屏蔽词、LLM `baseUrl` & `model`（**不含 `apiKey`**）。
  * `sync_profile_v1`（~2 KB）：《个人兴趣与偏好档案》正文、`profileVersion`、`updatedAt`。
  * `sync_authors_0` ~ `sync_authors_N`（每片 ≤ 6 KB，最多占用 ~60 KB）：精简序列化后的手动黑名单、白名单与高频 Auto-Ban 营销号（仅存 `[authorId, status, adStrikeCount, updatedAt, deletedAt?]`，可轻松容纳 800+ 名作者）。
* **安全策略**：LLM `apiKey` **默认不同步**（仅存本机 `chrome.storage.local`）；若用户明确想省去多台设备重复填写的麻烦，可在设置页开启「通过口令加密后同步 API Key」（前端 AES-GCM 加密后写入 sync，另一台设备输入口令解密）。
* **冲突合并策略**：
  * **配置与兴趣档案**：采用 **LWW（Last-Write-Wins，按 `updatedAt` 取新）**。
  * **黑白名单与屏蔽词**：采用 **字段级语义合并**（以 `authorId` 为键按 `updatedAt` 合并，支持 `deletedAt` 软删除墓碑避免已解封的作者从旧设备“复活”）。

#### 层级 2：自带存储全量云同步（BYOS — WebDAV / GitHub Private Gist，Phase 4 交付）
若希望跨设备同步**全量已读去重（`seen_items`）**、**完整 Auto-Ban 营销号库（不限 100 KB）** 以及跨浏览器（如 Chrome ↔ Edge ↔ Arc）同步：
* **支持后端**（通过统一接口 `SyncProvider` 扩展）：
  1. **WebDAV**（v1.0 已有）：原生兼容坚果云、群晖 NAS、Nextcloud、Alist（配置 Server URL + 账号 + 应用密码）。
  2. **GitHub Private Gist**（v1.0 已有）：仅需一个带 `gist` 权限的 Personal Access Token，读写单个私有 Gist 文件 `zhihu-curator-sync.json`。
  3. **本机常驻 Curator Server（v2.0 新增，`provider: 'local_server'`）**：通过 Tailscale / 局域网与服务端 SQLite 实时双向同步，支持秒级增量拉取（`/v1/sync/state?since=N`）与全量 `ai_marked_items`、`author_profiles` 共享。
* **同步内容与触发时机**：
  * 同步包包含：`settings` + `profile` + 全量 `author_profiles`（含 `aiStrikeCount` 与 `auto_banned_ai`）+ 全量 `ai_marked_items`（v2.0 新增）+ 近 7 天 `seen_items` 的 `uid` 集合。
  * 触发时机：浏览器启动时拉取一次、设置/黑白名单/标 AI 变更防抖推送（`local_server` 模式下标 AI 实时直推）、以及定时后台增量合并；支持设置页手动“立即同步”。
  * **合并规则**：`seen_items` 取并集（清理超 7 天旧项）；`author_profiles` 按 `updatedAt` + `deletedAt` 合并（`adStrikeCount` 与 `aiStrikeCount` 均取较大值）；`ai_marked_items` 按 `uid` 的 `updatedAt` + `deletedAt` 合并（防撤销复活）；规则与档案 LWW 取最新。

#### 层级 3：与手机端（移动端浏览器 & 知乎原生 App）的联动说明
* **手机端浏览器**：
  * Android 端支持 Chrome 扩展的浏览器（如 Edge Canary、Kiwi、Lemur、Firefox Android）可直接安装本插件，并通过 **WebDAV / GitHub Gist** 与电脑端共享配置、画像和黑名单。
  * iOS 端可通过 Xcode `safari-web-extension-converter` 后续移植为 Safari 扩展（共享同一套核心逻辑与 WebDAV/Gist 同步协议）。
* **手机端知乎原生 App**：
  * 受限于系统沙盒，Chrome 插件无法直接注入或修改原生 App 的推荐流。
  * 间接改善方案：在 Phase 4 提供**「受限频原生负反馈反哺」**实验性开关——PC 端拦截高置信度广告号/低质内容时，按严格节流（≥ 3 秒/次）同步向知乎服务端触发一次原生“不感兴趣”或拉黑，从而让知乎云端算法减少向同一账号的手机 App 推送同类内容。

---

## 6. UI/UX 交互设计规范

### 6.1 信息流卡片与问题详情页无侵入增强（Content Script + Shadow DOM）
在知乎原生信息流卡片（`.TopstoryItem`）、问题详情页回答项（`.List-item` / `.QuestionAnswer-content`）及搜索结果卡片轻量化注入（严格适配浅色与深色模式），**严格通过 `.ContentItem[data-zop]` 提取 `uid` 与 `FilterDecision` / `ai_marked_items` 绑定**：
* **正面角标**：`⭐ 8.9`、`#端侧AI`、白名单答主标 `✓ 关注`。
* **风险警示角标**：
  * 时效警示：`⚠️ 2024年更新 · 注意时效`。
  * AI 警示（v2.0 新增）：`🤖 已标AI` / `🤖 疑似AI (92%)`；命中折叠条件时按防跳屏规则收起为单行灰条（`data-zc-collapsed="true"`，含 `[临时展开]` 与 `[取消AI标记]`）。
* **快捷操作按钮**：
  1. `🤖 标记AI`（v2.0 新增一级高频按钮；已标态显示高亮 `🤖 已标AI` 可撤销，点击触发 5 秒撤销 Toast 与多端同步）。
  2. `🚫 拉黑作者`：立刻隐藏卡片并将作者加入本地黑名单（支持撤销与多端同步）。
  3. `📢 标记广告/过时`：隐藏卡片、写入负反馈并触发该作者 `adStrikeCount + 1`。

### 6.2 右下角悬浮状态胶囊 & 拦截回收站抽屉
* **状态胶囊**：固定在知乎页面右下角（可拖动/可最小化），展示推理连接灯（🟢 本机服务 86ms / 🔵 云端 LLM / 🟡 离线降级）与会话统计 `🛡️ 已拦 21（广7 · 旧5 · AI 4 · 低5）`；**在问题详情页附带一键开关 `🤖 折叠AI (4)`**。
* **拦截回收站抽屉**：点击胶囊后从右侧滑出（Shadow DOM 渲染）：
  * 顶部支持按分类 Tab 筛选（全部 / 带货广告 / AI 回答 / 过时教程 / 盐选低质 / 黑名单）。
  * 每条展示：标题（新标签页打开）、作者、创建/更新时间、拦截阶段与具体理由。
  * 操作按钮：`误杀放行 / 取消AI标记`（移出回收站与 `ai_marked_items` 并记为正反馈） / `永久拉黑作者`。

### 6.3 独立配置页（Options Page）
1. **推理引擎与模型配置（v2.0 升级）**：
   * 模式切换：`本机常驻轻量服务 (Curator Server)` / `OpenAI 兼容直连 (云端/Ollama)` / `纯本地离线规则`。
   * 本机服务面板：填写 Tailscale / 局域网地址与 Bearer Token，支持动态域名授权、「测试连接（显示模型加载状态、延迟与同步版本）」及「手动触发私有分类头重训」。
   * 云端/Ollama 面板：保留 DeepSeek / Gemini Flash / OpenAI / 硅基流动 / 本地 Ollama 预设，新增 **每日调用预算上限（`dailyCallLimit`）**、今日用量进度条与「紧凑输出省 Token」开关。
2. **账号画像中心**：
   * 「一键同步知乎收藏夹 / 点赞 / 关注」按钮 + 实时进度条（附页面辅助采集兜底）；在模式 A 下同步推送服务端重建 K-Means 多中心兴趣簇。
   * 可编辑的《个人兴趣与偏好档案》文本框。
3. **降噪与 AI 回答治理面板**：
   * 原有开关保留 + v2.0 新增：**AI 回答治理区**（知乎原生 AI 声明拦截、一键标 AI 默认动作 `原地折叠 / 隐藏入回收站 / 置灰打标`、问题页自动静默折叠视口下方 AI 开关、AI 概率阈值滑块、AI 起号连坐阈值 1~5）。
   * 强时效教程容忍月数、综合最低分门槛与自定义屏蔽关键词/正则编辑器。
4. **黑白名单、AI 标记库与多端同步面板**：
   * 查看/解封被 Auto-Ban 的营销号与高频 AI 答主列表、检索已标记 AI 回答清单。
   * Chrome 原生同步 + BYOS（WebDAV / GitHub Gist / Local Server）+ 离线 JSON 导入导出（含 `ai_marked_items`）。

---

## 7. 安全、防风控与权限设计

1. **严格限频与持久化熔断（Rate Limiter）**：
   * 后台串行限频队列：账号画像同步每次分页间隔 `1200ms ~ 2000ms` 随机抖动。
   * 默认不开启强行预拉；若开启主动预拉，单次最多补拉 2 页且间隔 ≥ `600ms`。
   * **熔断退避**：一旦捕获 HTTP `403`、`429` 或风控验证码特征，立即将 `cooldownUntil = now + 10min` 写入 `chrome.storage.session`，暂停所有后台同步与预拉任务，原生浏览不受任何影响。
2. **最小权限与动态域名授权（`manifest.json`）**：
   * `permissions`：`storage`、`alarms`、`declarativeNetRequestWithHostAccess`（用于解决本地 Ollama `Origin` 403）。
   * `host_permissions`：仅声明 `https://www.zhihu.com/*`、`https://api.zhihu.com/*`。
   * `optional_host_permissions`：`["https://*/*", "http://*/*", "http://localhost/*", "http://127.0.0.1/*"]`——保留最小静态权限，仅在用户保存自定义 LLM、WebDAV、Gist 或 **Tailscale/局域网本机常驻服务地址**时，按需动态申请该单域权限。
   * **Ollama 403 处理**：授权 `http://localhost/*` 或 `http://127.0.0.1/*` 时，通过动态 `declarativeNetRequest` 规则移除发往本地 Ollama 端口的 `Origin` 请求头，避免因 `Origin: chrome-extension://...` 被 Ollama 拒绝。
3. **MAIN World 注入安全**：
   * 在 `manifest.json` 中使用原生 `content_scripts` 配置 `"world": "MAIN"` 与 `"run_at": "document_start"`，并将 `pageHook.ts` 独立构建为无任何外部 chunk 引用的 IIFE，避免页面 CSP 拦截与加载竞态。
4. **隐私与数据边界**：
   * 除用户主动配置并开启的 LLM 接口及用户自有同步存储（Chrome Sync / WebDAV / Gist）外，严禁向任何第三方上传 Cookie、收藏夹或浏览历史；明文 API Key 默认永不离开本机。

---

## 8. 项目目录结构

```text
zhihu-curator/                        # 保持 v1.0 根扩展目录不变，平级新增 server/
├── DESIGN.md                         # 本设计文档 (v2.0)
├── manifest.json                     # Chrome MV3 清单（optional_host_permissions 补 http://*/*）
├── package.json
├── tsconfig.json
├── vite.config.ts                    # Vite 多入口构建（pageHook IIFE / content IIFE / BG / pages）
├── tailwind.config.ts
├── scripts/
│   ├── generate-icons.mjs            # [v1.0 已有] 零依赖 PNG 图标生成
│   ├── download_models.py            # [v2.0 新增] 准备 bge-small-zh-v1.5 等 ONNX INT8 模型
│   └── install_launchd.sh            # [v2.0 新增] macOS 开机常驻自启安装脚本
├── src/                              # Chrome 扩展源码（v1.0 基座 + v2.0 增量模块）
│   ├── types/
│   │   ├── feed.ts                   # [v2.0 扩展] 新增 AI 标记、isAiGeneratedSlop、aiSlopProb
│   │   ├── settings.ts               # [v2.0 扩展] 新增 inferenceMode、localServer、aiStrikeCount、预算熔断
│   │   └── messages.ts               # [v2.0 扩展] 新增 MARK_AI / UNMARK_AI / SCORE_QUESTION_ITEMS
│   ├── storage/
│   │   ├── db.ts                     # [v2.0 升级] Dexie version(2) 新增 ai_marked_items
│   │   ├── settingsStore.ts          # [v2.0 扩展] 每日预算账本与 localServerToken
│   │   ├── sessionState.ts           # [v1.0 已有] readyQueue / 熔断 / 会话统计
│   │   └── sync/
│   │       ├── mergeStrategy.ts      # [v2.0 扩展] aiStrikeCount 取大 + ai_marked_items 墓碑合并
│   │       ├── chromeSyncAdapter.ts  # [v1.0 已有]
│   │       ├── webdavProvider.ts     # [v1.0 已有]
│   │       ├── gistProvider.ts       # [v1.0 已有]
│   │       ├── localServerProvider.ts# [v2.0 新增] 本机 Curator Server 实时增量同步适配
│   │       └── syncManager.ts        # [v2.0 扩展] 统一调度四端同步
│   ├── core/
│   │   ├── adapter/zhihuAdapter.ts   # [v2.0 扩展] 识别原生 AI 声明与 Markdown 源码残留
│   │   ├── filter/
│   │   │   ├── l1HardFilter.ts       # [v2.0 扩展] 已标 AI / auto_banned_ai / 原生 AI 声明初筛
│   │   │   ├── timeDecay.ts          # [v1.0 已有] 双时间防改标点续命
│   │   │   ├── aiDetector.ts         # [v2.0 新增] Markdown 残留检测、一键标AI联动与撤销
│   │   │   └── l2AutoBan.ts          # [v2.0 扩展] 营销号 + AI起号双通道连坐
│   │   ├── client/
│   │   │   └── localServerClient.ts  # [v2.0 新增] 本机常驻服务客户端 + 500ms 断线熔断
│   │   ├── llm/
│   │   │   ├── client.ts             # [v2.0 扩展] 每日预算硬熔断 + 紧凑输出解析
│   │   │   ├── prompts.ts            # [v2.0 扩展] isAiGeneratedSlop 评估维度
│   │   │   └── scorer.ts             # [v2.0 扩展] 统一路由 local_server / openai_direct / offline
│   │   ├── profile/accountSyncer.ts  # [v2.0 扩展] 同步推送服务端构建多中心兴趣簇
│   │   ├── pipeline.ts               # [v2.0 扩展] 支持 AI 标记回显与本机判别路由
│   │   └── rateLimiter.ts            # [v1.0 已有]
│   ├── inject/pageHook.ts            # [v1.0 已有]
│   ├── content/
│   │   ├── index.ts                  # [v2.0 扩展] 首页 + 问题页 + 搜索页全场景入口
│   │   ├── ssrFallback.ts            # [v1.0 已有]
│   │   ├── cardEnhancer.ts           # [v2.0 升级] 一键标AI、data-zc-collapsed 防跳屏一键折叠
│   │   ├── behaviorTracker.ts        # [v1.0 已有]
│   │   └── ui/FloatingDrawer.tsx     # [v2.0 升级] 连接状态灯、问题页折叠AI开关、AI回答Tab
│   ├── background/                   # [v2.0 扩展] 路由标AI/本机同步/预算熔断
│   ├── options/OptionsApp.tsx        # [v2.0 升级] 推理模式、本机服务配置、AI治理与预算面板
│   └── popup/PopupApp.tsx            # [v2.0 升级] 连接灯、今日预算与一键折叠快捷入口
├── tests/                            # Vitest 单元测试（保留 78 个现有用例 + 新增 v2.0 用例）
│   ├── aiDetector.test.ts            # [v2.0 新增]
│   ├── localServerClient.test.ts     # [v2.0 新增]
│   └── ...                           # [v1.0 已有]
└── server/                           # [v2.0 新增] 本机常驻轻量判别与多机同步服务
    ├── pyproject.toml
    ├── Dockerfile
    ├── docker-compose.yml
    ├── app/
    │   ├── main.py                   # FastAPI 入口、Bearer Token 鉴权与生命周期
    │   ├── config.py                 # 自动生成高熵 Token、模型路径与每日预算上限
    │   ├── db.py                     # SQLite (WAL) 初始化与增量同步表操作
    │   ├── schemas.py                # Pydantic 契约模型
    │   ├── ml/
    │   │   ├── embedder.py           # bge-small-zh-v1.5 ONNX INT8 批量推理
    │   │   ├── style_features.py     # 8 维 AI/软广文本风格统计特征
    │   │   ├── ai_classifier.py      # 基础 AI 判别器 + 私有增量分类头秒级重训
    │   │   └── interest_model.py     # K-Means 多中心兴趣向量拟合与打分
    │   ├── llm_fallback.py           # 可选灰区 Flash API 兜底 + Prefix Caching + 每日预算熔断
    │   └── routers/
    │       ├── score.py              # POST /v1/score
    │       ├── feedback.py           # POST /v1/feedback & /v1/retrain
    │       ├── sync.py               # GET /v1/sync/state & POST /v1/profile/sync
    │       └── health.py             # GET /v1/health
    └── tests/
        ├── test_style_features.py
        ├── test_scorer.py
        ├── test_incremental_train.py
        └── test_sync_api.py
```

---

## 9. 分阶段实施路线

### v1.0 基座（已完成交付 ✅）
* Phase 1~3 + BYOS：MV3 骨架、L1 硬过滤、首尾切片、双时间防续命、首屏 SSR 兜底、L2 营销号连坐、L3 OpenAI 兼容精排、Ollama DNR、账号画像与页采、Chrome Sync + WebDAV + GitHub Gist 多端同步、78 个 Vitest 单元测试。

### v2.0 增量升级路线（按 4 个 Phase 递进，每阶段保持向后兼容）

#### v2-Phase 1：扩展端 AI 回答全链路治理 + 问题页防跳屏一键折叠（零服务端依赖）
* **交付内容**：
  1. 升级 `feed.ts` / `settings.ts` / `db.ts`（Dexie `version(2)` 新增 `ai_marked_items`）与 `mergeStrategy.ts`（AI 标记墓碑合并 + `aiStrikeCount` 取大值），无缝接入现有 Chrome Sync / WebDAV / Gist。
  2. 实现 `aiDetector.ts`（原生 AI 声明、未清理 Markdown 残留、一键标 AI / 5 秒撤销原子联动）与 `l2AutoBan.ts` 双通道连坐（`auto_banned_ai`）。
  3. 升级 `cardEnhancer.ts` 与 `FloatingDrawer.tsx`：首页/问题页/搜索页注入 `🤖 标记AI`、严格使用 `data-zc-collapsed="true"` + 占位灰条实现「一键折叠本页 AI 回答」与视口下方静默防跳屏折叠、回收站新增「AI 回答」Tab。
  4. 升级 `prompts.ts` 与 `llm/client.ts`：加入 `isAiGeneratedSlop`、可选紧凑输出与每日调用预算硬熔断器；`manifest.json` 补全 `http://*/*` 可选域名权限。
* **验收标准**：原有 78 个单测全部绿灯 + 新增 AI 治理单测通过；在知乎首页与问题详情页标 AI、撤销、一键折叠、跨页回显与多端同步均稳定无 React 报错。

#### v2-Phase 2：本机常驻轻量判别与多机同步服务（`server/` MVP）
* **交付内容**：
  1. 搭建 `server/`（FastAPI + SQLite WAL + Bearer Token 自动生成 + `download_models.py` 准备 `bge-small-zh-v1.5` ONNX INT8）。
  2. 实现 `style_features.py`、基础 AI 判别、`/v1/score`、`/v1/feedback`、`/v1/sync/state`、`/v1/health` 与 `install_launchd.sh` / `docker-compose.yml`。
  3. 扩展端实现 `localServerClient.ts`（500ms 断线快熔断 + 60s 冷却降级）与 `localServerProvider.ts`，设置页支持切换 `local_server` 模式并展示延迟与同步版本。
* **验收标准**：本机批量推理 15 条耗时 < 300ms、常驻内存 < 1GB；通过 Tailscale 联调两台电脑，A 电脑标 AI / 拉黑后 B 电脑自动同步；关停服务端后扩展 500ms 内无感降级为离线规则。

#### v2-Phase 3：多中心兴趣向量 + 私有增量学习闭环
* **交付内容**：
  1. 实现 `interest_model.py`（K-Means $K=6\sim 10$ 多中心兴趣原型向量），联动 `accountSyncer.ts` 上报 `POST /v1/profile/sync`。
  2. 实现 `ai_classifier.py` 私有增量分类头（`LogisticRegression` 融合 Embedding + 8 维风格特征），每累计 10 条反馈自动秒级重训，并支持设置页手动触发 `/v1/retrain`。
* **验收标准**：同步账号画像后首页按多中心兴趣显著重排；连续标记 10+ 条 AI 水贴重训耗时 < 1 秒，同类模板水贴识别率明显提高。

#### v2-Phase 4（进阶）：灰区 LLM 兜底 + 首页「智能精选」多路召回 Tab
* **交付内容**：
  1. 实现服务端 `llm_fallback.py`（仅兜底 ≤10% 灰区样本 + 每日预算硬熔断）。
  2. 知乎首页导航栏注入独立「智能精选」Tab，融合关注人二度动态（40%）+ 高频兴趣话题精华（40%）+ 原生推荐探索（20%）。
  3. （可选）受限频保护（≥ 3 秒/次）的「知乎原生负反馈反哺」实验开关，间接净化手机 App 推荐流。

---

## 10. 测试与验收清单

### 10.1 自动化单元测试
* **扩展端（Vitest，保留现有 78 用例并新增）**：
  * 现有回归：`zhihuAdapter`、`l1HardFilter`、`timeDecay`、`l2AutoBan`、`llmClient`、`mergeStrategy`、`pipeline`。
  * `aiDetector.test.ts`：验证原生 AI 声明、未清理 Markdown 残留检测、一键标 AI 与撤销对 `ai_marked_items`（含软删除墓碑）及 `aiStrikeCount` 的原子更新。
  * `mergeStrategy.test.ts` 扩展：验证 `ai_marked_items` 并发标记/撤销防复活，以及 `aiStrikeCount` 合并取较大值。
  * `localServerClient.test.ts`：验证 Bearer 鉴权、500ms 断线熔断降级、60s 冷却恢复及 `dailyCallLimit` 预算硬熔断。
* **服务端（`server/tests/`，pytest）**：
  * `test_style_features.py`：验证典型 AI 八股文与真实人类口语长文在 8 维特征上的区分度。
  * `test_scorer.py`：验证 ONNX 批量推理输出范围、多中心兴趣相似度映射、缓存命中与响应延迟。
  * `test_incremental_train.py`：验证注入正负标注样本后私有分类头重训收敛与权重持久化。
  * `test_sync_api.py`：验证 Bearer 鉴权拦截、`syncVersion` 递增与跨设备软删除同步一致性。

### 10.2 真机 E2E 手动验收清单
- [ ] Chrome `chrome://extensions` 加载 `dist/` 无 Manifest 或 CSP 报错，Dexie v1→v2 数据迁移无损保留既有黑名单与配置。
- [ ] 打开 `https://www.zhihu.com/`，首屏及连续滚动 5 屏无空白卡顿、无重复卡片、原有点赞/评论/收藏交互正常。
- [ ] 在首页推荐流与问题详情页点击 `🤖 标记AI`：按配置原地折叠/隐藏并弹 5 秒撤销 Toast；刷新或换页后标记持久回显；同一作者标满阈值后触发 `auto_banned_ai`。
- [ ] 打开热门问题详情页：后台异步判 AI 不阻塞首屏；**当前视口内回答不跳屏**，向下滚动时下方 AI 回答已静默折叠为单行灰条；点击悬浮胶囊「🤖 折叠 AI」可整体收起/展开且知乎 React 无报错。
- [ ] 本机通过 `launchd`（或 Docker）常驻运行 `server/`，常驻内存 < 1GB；通过 Tailscale 联调两台电脑，A 电脑标 AI / 拉黑后 B 电脑实时同步；停止服务端后 500ms 内无感降级。
- [ ] 验证每日预算上限熔断生效，超过阈值后自动回退本机判别/本地规则，不再向云端 API 发请求。
