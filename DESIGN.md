# 知乎自定义推荐算法 Chrome 插件 — 完整开发文档（Zhihu Curator）

> **文档版本**：v1.1（工程评审修订版）
> **文档用途**：本文件为面向本地 Antigravity 开发流程的完整技术设计与实施规范（PRD + 架构设计 + 算法细节 + 数据模型 + 多端同步 + Prompt 模板 + 里程碑验收），作为项目根设计文档驱动分阶段编码与测试。
>
> **v1.1 关键修订点**：
> 1. 补齐知乎首页 **SSR 首屏水合兜底**与 `fetch` + `XHR` 双拦截，消除首屏无过滤盲区。
> 2. 修正预拉机制：不假设页面内直接 `fetch(paging.next)` 自动携带 `x-zse-96` 签名，改为**实测自适应（默认响应精简 + 溢出缓冲 + 原生自动补拉）**，杜绝 403 风控。
> 3. 优化 LLM 文本切片为 **「首 250 字 + 尾 150 字」**，并在时间衰减与 Prompt 中同时传入 `createdTime` 与 `updatedTime`，解决尾部软广漏杀与“改标点刷更新时间”问题。
> 4. 引入 `chrome.storage.session` 持久化 Service Worker 运行态，彻底解决 MV3 SW 30 秒休眠清零内存队列与熔断状态的问题。
> 5. 补充 `optional_host_permissions` 动态授权、Ollama 本地 `Origin` 403 处理、`data-zop` 卡片绑定键及 MV3 原生 `world: "MAIN"` IIFE 注入规范。
> 6. 新增完整的**多端同步架构（Chrome Sync 轻量同步 + WebDAV/GitHub Gist 全量云同步 + 移动端联动策略）**。

---

## 1. 项目概述与目标

### 1.1 背景与核心痛点
知乎网页端原生推荐流存在五大高频痛点：
1. **带货与隐性软广泛滥**：知乎好物卡片（MCN）、电商外链、知学堂卖课、以及“前半段科普、末尾引流公众号/评论区”的软文。
2. **过时教程频现**：历史高赞回答（如 3~6 年前的编程框架、AI 工具、软件配置、数码选购教程）仍被反复推送，甚至被通过微调标点刷新 `updated_time` 续命，实操价值已归零。
3. **盐选与低质情绪帖占比高**：故事会、编造经历、标题党、制造焦虑或引战向内容占据信息流。
4. **信息茧房与流量倾斜**：推荐池被商业流量和热榜情绪主导，高信息密度内容难以触达。
5. **反馈机制弱且跨端割裂**：点击“不感兴趣”见效慢，无法按个人显式偏好精确控流，换一台电脑又要重新调教。

### 1.2 核心设计目标
构建一个 **Chrome Extension (Manifest V3)**，充分利用用户当前知乎账号的登录态与全量历史数据（收藏夹、点赞、关注列表），在浏览器端建立一套**「三层漏斗 + 账号画像 + LLM 精排 + 多端同步」**的个人推荐系统：
* **无缝体验**：MVP 阶段直接拦截并重排知乎首页推荐流（含首屏兜底），保留原生点赞、评论、收藏、关注等全部交互；V2 阶段支持扩展自定义「精选」多路召回 Tab。
* **精准降噪**：0 成本拦截 100% 明广与好物卡片，结合营销号连坐黑名单与 LLM 首尾语义识别精准剔除隐性软广和过时教程。
* **个性化建模**：自动读取账号收藏夹、点赞、关注数据完成冷启动画像，并通过停留时长、展开全文、快速划走等隐式行为持续微调。
* **多端同步**：内置零成本 `chrome.storage.sync` 实现跨桌面端规则/画像/黑白名单自动同步；进阶支持用户自有 WebDAV（坚果云/NAS）或 GitHub Private Gist 全量同步已读与黑名单。
* **永不卡死**：任何 LLM 超时、限流、接口字段变化或解析异常均自动降级为本地规则排序，保证知乎首页零白屏。

### 1.3 推荐技术栈（锁定选型）
* **扩展规范**：Chrome Extension Manifest V3（要求 Chrome 111+ 以原生支持 `content_scripts` 的 `world: "MAIN"`）
* **前端与构建**：TypeScript 5 + React 18 + Vite 5 多入口构建（确保 `pageHook.ts` 独立打包为无外部 import 的 IIFE）+ Tailwind CSS（Content Script 样式注入 Shadow DOM，避免污染知乎页面）
* **四层存储体系**：
  * `chrome.storage.session`：SW 运行态（缓冲队列、熔断倒计时、会话统计）
  * `chrome.storage.local`：本机完整配置与 API Key（默认不随云同步泄露）
  * `Dexie.js`（IndexedDB）：大量已读缓存、拦截日志、作者统计、行为事件与 LLM 打分缓存
  * `chrome.storage.sync` + 可选 WebDAV/GitHub Gist：多端同步层
* **AI 接入协议**：统一采用 **OpenAI Chat Completions API** 规范（自由配置 `baseUrl` / `apiKey` / `model`，原生兼容 DeepSeek、Gemini OpenAI 兼容接口、OpenAI、硅基流动、本地 Ollama 等）
* **测试框架**：`Vitest`（核心过滤、时间衰减、打分、解析与同步合并逻辑单元测试，基于真实脱敏 Fixture）

---

## 2. 系统总体架构

### 2.1 三层漏斗与推荐管线

```mermaid
flowchart TD
    A0["首屏 SSR HTML 水合渲染"] --> CS0["Content Script 首屏 DOM 兜底扫描 (L1 隐藏 + 角标挂载)"]
    A["知乎滚动/刷新请求推荐流 (fetch / XHR)"] --> B["MAIN World Hook 拦截 API"]
    B --> C["候选收集 (本次响应 + 溢出缓冲队列 / 可选安全预拉)"]
    C --> D["数据适配层 ZhihuFeedAdapter (归一化 FeedItem + 首尾切片)"]
    D --> E["L1 极速硬过滤 (0 Token / 完整 rawHtml 扫描)"]
    E -- "拦截: 明广/好物/盐选/黑名单/已读/明显过期" --> R["拦截回收站 (IndexedDB)"]
    E -- "通过" --> F["L2 账号画像初筛 & 营销号连坐检测"]
    F -- "命中自动拉黑" --> R
    F -- "通过" --> G{"是否开启 LLM 精排?"}
    G -- "是 (查缓存未命中则批量请求)" --> H["L3 LLM 批量语义精排 (首尾文本 + 创建/更新时间)"]
    G -- "否 / 超时熔断降级" --> I["本地画像规则打分"]
    H --> J["综合排序与多样性混排"]
    I --> J
    J -- "低于阈值 / 隐性软广 / 过期教程" --> R
    J -- "Top-N 优质条目" --> K["回填响应体 + DOM 增强 (按 data-zop 精准挂载角标)"]
    J -- "溢出优质条目" --> Q["缓冲队列 readyQueue (chrome.storage.session)"]
    K --> L["隐式行为采集 (停留/展开/划走/点赞)"]
    L -. "持续更新" .-> M["本地用户画像 & Auto-Ban 数据库"]
    M -. "跨设备同步" .-> S["多端同步层 (Chrome Sync / WebDAV / Gist)"]
    M -. "反哺" .-> F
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
    isPaidOrYanxuan: boolean; // 盐选/付费内容
    hasMcnCard: boolean;      // 好物推荐卡片
    hasCommerceLink: boolean; // 电商/卖课外链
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
  isLowValueEmotion: boolean;  // 是否纯情绪宣泄/编故事/标题党
  tags: string[];              // 1~2 个精炼中文主题标签
  reason: string;              // <= 18 字简短理由
}

export type FilterStage = 'L1_HARD' | 'L2_AUTOBAN' | 'L3_LLM';

export type FilterCategory =
  | 'AD_EXPLICIT'       // 明广 / 商业推广
  | 'AD_COMMERCE_CARD'  // 好物卡片 / 电商外链 / 卖课
  | 'AD_STEALTH'        // 隐性软广 / 文末引流
  | 'YANXUAN_PAID'      // 盐选 / 付费故事
  | 'OUTDATED_TUTORIAL' // 过时教程 / 陈旧选购
  | 'LOW_QUALITY'       // 低分 / 情绪水贴
  | 'BLACKLIST_AUTHOR'  // 手动或自动拉黑的作者
  | 'BLACKLIST_KEYWORD' // 自定义屏蔽词
  | 'DUPLICATE_SEEN';   // 近期已读去重

export interface FilterDecision {
  uid: string;
  passed: boolean;
  finalScore: number; // 0-100 综合排序分
  stage?: FilterStage;
  category?: FilterCategory;
  reason?: string;
  badges: Array<{
    text: string;
    variant: 'score' | 'tag' | 'warn_outdated' | 'whitelist';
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

---

### 4.3 L2 账号画像建模与营销号连坐机制（Auto-Ban）

#### A. 账号数据冷启动画像（一键同步 + 签名降级方案）
用户点击设置页「同步知乎账号画像」后，串行限频拉取：
1. 收藏夹列表 + 每个收藏夹前 30 条内容（上限 300 条，权重 `1.0`）。
2. 近 150 条赞同记录（权重 `0.6`）。
3. 关注的答主列表（上限 300 人，写入 `author_profiles` 标记 `status = 'whitelist'`）。

> **接口风控降级策略**：同步请求优先由已打开的知乎标签页上下文代理发起（带上最新 Cookie）；若实测部分 `/api/v4/` 接口强校验前端签名，则提供「一键打开知乎个人收藏/赞同页并由 Content Script 在用户翻页时自动静默采集」的辅助模式，确保 100% 可用且零风控。

**画像提炼流程**：
* 将提取出的标题、高频词、作者列表发给 LLM 做一次画像总结，生成 300~500 字的**《个人兴趣与偏好档案》**（`核心关注领域`、`偏好的内容深度与表达风格`、`明确反感的内容类型`）。
* 在设置页提供**纯文本编辑框**，支持用户随时手动增删偏好，保存时递增 `profileVersion`（同步触发云端同步）。

#### B. 营销号自动连坐黑名单（Auto-Ban）
本地 `author_profiles` 表记录每位遇到的答主状态：
* 当某答主的内容命中 `AD_COMMERCE_CARD` 或 `AD_STEALTH` 时，`adStrikeCount += 1`。
* 当答主个人简介（`headline`）命中明显商务导流正则（`/(商务合作|接广|V:|VX:|微信:|公众号:|好物推荐官)/i`）时，首次入库即额外 `+1`。
* **触发阈值**：当 `adStrikeCount >= 2`（可配 1~5）且不在白名单内时，自动置 `status = 'auto_banned'`，后续 L1 阶段 0 成本直接拦截。

#### C. 隐式用户行为反馈
Content Script 利用 `IntersectionObserver` 和点击事件监听，采集本地行为写入 `behavior_events`：
* **强正反馈**：赞同、收藏、关注答主、回收站中点击「误杀放行」。
* **弱正反馈**：点击「阅读全文」且有效页面可见停留时长 > 30 秒。
* **弱负反馈**：视口曝光后 < 2 秒快速划走且未展开。
* **强负反馈**：点击注入按钮「屏蔽此作者」或「标记软广/过时」。
* **增量进化**：每累计 30 条新的强正/强负反馈，提示用户（或按设置静默）用 LLM 对《个人兴趣与偏好档案》做一次增量修订。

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
5. isLowValueEmotion (boolean): 是否为编故事、贩卖焦虑、性别/地域对立引战、纯情绪宣泄或低质标题党。
6. tags: 1~2个极简中文主题标签（每个不超过4个字）。
7. reason: 不超过18字的中文评语（若拦截则说明具体原因）。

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
      "isLowValueEmotion": false,
      "tags": ["端侧AI", "架构"],
      "reason": "深度剖析端侧推理优化，时效性新"
    }
  ]
}
```

#### C. 综合排序公式与过滤阈值
拿到 `LlmItemScore` 后，先执行 L3 布尔过滤：
* `isStealthAd === true` → 拦截（`AD_STEALTH`），并对作者执行 `adStrikeCount += 1`。
* `isOutdatedTutorial === true` → 拦截（`OUTDATED_TUTORIAL`，或在“仅警示”模式下扣分打标放行）。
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

#### D. 降级与容错策略
* 单次 LLM 请求设置 **8 秒超时**（`AbortController`）。
* 响应解析使用容错提取器（自动剥离可能误带的 ```` ```json ```` 包裹，按 `uid` 局部容错，单条字段缺失不影响同批其余条目）。
* 若超时、断网、401/403 或余额不足：自动降级为 `L1 + L2` 结果放行，右下角胶囊显示黄色感叹号提示，不弹窗阻塞浏览。

---

## 5. 存储架构与多端同步设计

### 5.1 四层本地存储划分

| 存储介质 | 存放数据 | 生命周期与原因 |
| :--- | :--- | :--- |
| **`chrome.storage.session`** | `readyQueue`（缓冲队列）、`cooldownUntil`（风控冷却时间戳）、`sessionStats`（本次拦截统计） | 浏览器会话内持久，跨 Service Worker 30 秒休眠不丢失，关闭浏览器自动清理 |
| **`chrome.storage.local`** | `localSecrets`（LLM `apiKey`、WebDAV 密码 / Gist Token）、本机配置镜像、同步游标 `lastSyncCursor` | 永久存于本机，默认不随 Chrome 云端同步，防止密钥泄露 |
| **`IndexedDB (Dexie.js)`** | `seen_items`、`filtered_logs`、`llm_cache`、`author_profiles`、`behavior_events`、`user_profile` | 承载大容量高频读写与索引查询 |
| **`chrome.storage.sync` / 云同步** | 过滤规则、《个人兴趣档案》、自定义屏蔽词、黑白名单（以及可选全量云同步数据） | 负责跨设备自动同步与冲突合并 |

#### Dexie 数据库结构（`ZhihuCuratorDB`）

| 表名 | 主键与索引 | 用途与清理策略 |
| :--- | :--- | :--- |
| `seen_items` | `&uid, seenAt` | 已展示内容，默认 7 天内去重；定期清理超过 30 天的记录 |
| `filtered_logs` | `&uid, category, filteredAt` | 拦截回收站数据源；保留最近 500 条 |
| `llm_cache` | `&cacheKey, cachedAt` | Key 为 `${uid}_${updatedTime}_${profileVersion}`；保留 14 天 |
| `author_profiles` | `&authorId, urlToken, status, adStrikeCount, updatedAt` | 作者状态（`whitelist` / `blacklist` / `auto_banned` / `normal`）、带货计数、软删除时间 `deletedAt`（供多端同步合并） |
| `behavior_events` | `++id, uid, authorId, type, createdAt` | 隐式与显式行为日志（保留最近 1000 条） |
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
  1. **WebDAV**：原生兼容坚果云、群晖 NAS、Nextcloud、Alist（配置 Server URL + 账号 + 应用密码）。
  2. **GitHub Private Gist**：仅需一个带 `gist` 权限的 Personal Access Token，读写单个私有 Gist 文件 `zhihu-curator-sync.json`。
* **同步内容与触发时机**：
  * 同步包包含：`settings` + `profile` + 全量 `author_profiles` + 近 7 天 `seen_items` 的 `uid` 集合。
  * 触发时机：浏览器启动时拉取一次、设置/黑白名单变更防抖 30 秒后推送、以及每 30 分钟（通过 `chrome.alarms`）后台增量合并一次；支持设置页手动“立即同步”。
  * **合并规则**：`seen_items` 取并集（并清理超过 7 天的旧项）；`author_profiles` 按 `authorId` 的 `updatedAt` + `deletedAt` 合并（`adStrikeCount` 取较大值）；规则与档案按 `updatedAt` 取最新。

#### 层级 3：与手机端（移动端浏览器 & 知乎原生 App）的联动说明
* **手机端浏览器**：
  * Android 端支持 Chrome 扩展的浏览器（如 Edge Canary、Kiwi、Lemur、Firefox Android）可直接安装本插件，并通过 **WebDAV / GitHub Gist** 与电脑端共享配置、画像和黑名单。
  * iOS 端可通过 Xcode `safari-web-extension-converter` 后续移植为 Safari 扩展（共享同一套核心逻辑与 WebDAV/Gist 同步协议）。
* **手机端知乎原生 App**：
  * 受限于系统沙盒，Chrome 插件无法直接注入或修改原生 App 的推荐流。
  * 间接改善方案：在 Phase 4 提供**「受限频原生负反馈反哺」**实验性开关——PC 端拦截高置信度广告号/低质内容时，按严格节流（≥ 3 秒/次）同步向知乎服务端触发一次原生“不感兴趣”或拉黑，从而让知乎云端算法减少向同一账号的手机 App 推送同类内容。

---

## 6. UI/UX 交互设计规范

### 6.1 信息流卡片无侵入增强（Content Script + Shadow DOM）
在知乎原生卡片（`.TopstoryItem`）顶部/元信息行轻量化注入（严格适配浅色与深色主题），**严格通过 `.ContentItem[data-zop]` 提取 `uid` 与 `FilterDecision` 绑定**：
* **正面角标**：`⭐ 8.9`（综合分映射 10 分制）、`#端侧AI`（1~2 个 LLM 标签）、白名单答主标 `✓ 关注`。
* **时效警示**：对 12~24 个月或“旧帖微调”且未拦截的强时效内容，显示琥珀色胶囊 `⚠️ 2024年更新 · 注意时效`。
* **悬停快捷按钮**：卡片右上角提供两个极简图标按钮：
  1. `🚫 拉黑作者`：立刻隐藏卡片并将作者加入本地黑名单（支持撤销，同时触发多端同步）。
  2. `📢 标记广告/过时`：隐藏卡片、写入负反馈并触发该作者 `adStrikeCount + 1`。

### 6.2 右下角悬浮状态胶囊 & 拦截回收站抽屉
* **状态胶囊**：固定在知乎页面右下角（可拖动/可最小化），展示本次会话统计（读取自 `chrome.storage.session`），如：`🛡️ 已拦 18（广7 · 旧5 · 低6）`；LLM 降级时显示黄色状态点与悬停原因。
* **拦截回收站抽屉**：点击胶囊后从右侧滑出（Shadow DOM 渲染）：
  * 顶部支持按分类 Tab 筛选（全部 / 带货广告 / 过时教程 / 盐选低质 / 黑名单）。
  * 每条展示：标题（新标签页打开）、作者、创建/更新时间、拦截阶段与具体理由（如 `L3: 伪科普，文末引流公众号卖课`）。
  * 操作按钮：`误杀放行`（移除并记为正反馈） / `永久拉黑作者`。

### 6.3 独立配置页（Options Page）
1. **AI 模型配置**：预设快捷模板（DeepSeek / Gemini Flash / OpenAI / 硅基流动 / 本地 Ollama），填写 Base URL、API Key、Model，保存/测试时自动触发 `chrome.permissions.request` 申请域名权限，内置「测试连接」按钮与 Ollama 本地配置指引。
2. **账号画像中心**：
   * 「一键同步知乎收藏夹 / 点赞 / 关注」按钮 + 实时进度条与限频状态展示（附页面辅助采集兜底入口）。
   * 可编辑的《个人兴趣与偏好档案》文本框（支持一键重新生成或手动编辑保存）。
3. **降噪规则面板**：
   * 开关：明广与好物卡片、盐选内容、视频卡片、自动连坐拉黑（阈值滑块 1~5）、首屏 SSR 兜底过滤。
   * 强时效教程容忍月数滑块（6~36 个月）与动作切换（直接拦截 vs 仅打警示标）。
   * 综合最低分门槛滑块（0~90）与自定义屏蔽关键词/正则编辑器。
4. **黑白名单与多端同步面板**：
   * 查看/解封被 Auto-Ban 或手动拉黑的作者列表。
   * **Chrome 原生同步**：开关 + 当前 `chrome.storage.sync` 配额用量进度条（如 `14.2 KB / 100 KB`）+ 可选“加密同步 API Key”开关。
   * **云端全量同步（BYOS）**：选择 WebDAV / GitHub Gist，配置凭证、同步频率与「立即同步 / 查看上次同步时间」。
   * 离线备份：导出/导入全部规则与名单为 JSON 文件。

---

## 7. 安全、防风控与权限设计

1. **严格限频与持久化熔断（Rate Limiter）**：
   * 后台串行限频队列：账号画像同步每次分页间隔 `1200ms ~ 2000ms` 随机抖动。
   * 默认不开启强行预拉；若开启主动预拉，单次最多补拉 2 页且间隔 ≥ `600ms`。
   * **熔断退避**：一旦捕获 HTTP `403`、`429` 或风控验证码特征，立即将 `cooldownUntil = now + 10min` 写入 `chrome.storage.session`，暂停所有后台同步与预拉任务，原生浏览不受任何影响。
2. **最小权限与动态域名授权（`manifest.json`）**：
   * `permissions`：`storage`、`alarms`、`declarativeNetRequestWithHostAccess`（用于解决本地 Ollama `Origin` 403）。
   * `host_permissions`：仅声明 `https://www.zhihu.com/*`、`https://api.zhihu.com/*`。
   * `optional_host_permissions`：`["https://*/*", "http://localhost/*", "http://127.0.0.1/*"]`——用户在设置页配置自定义 LLM 接口或 WebDAV/Gist 域名时，动态请求该单域权限。
   * **Ollama 403 处理**：授权 `http://localhost/*` 或 `http://127.0.0.1/*` 时，通过动态 `declarativeNetRequest` 规则移除发往本地 Ollama 端口的 `Origin` 请求头，避免因 `Origin: chrome-extension://...` 被 Ollama 拒绝。
3. **MAIN World 注入安全**：
   * 在 `manifest.json` 中使用原生 `content_scripts` 配置 `"world": "MAIN"` 与 `"run_at": "document_start"`，并将 `pageHook.ts` 独立构建为无任何外部 chunk 引用的 IIFE，避免页面 CSP 拦截与加载竞态。
4. **隐私与数据边界**：
   * 除用户主动配置并开启的 LLM 接口及用户自有同步存储（Chrome Sync / WebDAV / Gist）外，严禁向任何第三方上传 Cookie、收藏夹或浏览历史；明文 API Key 默认永不离开本机。

---

## 8. 项目目录结构

```text
zhihu-curator/
├── DESIGN.md                         # 本设计文档
├── manifest.json                     # Chrome MV3 清单（含 world: MAIN 与 optional_host_permissions）
├── package.json
├── tsconfig.json
├── vite.config.ts                    # Vite 多入口构建（pageHook 独立 IIFE + CS + BG + Options + Popup）
├── tailwind.config.ts
├── src/
│   ├── types/
│   │   ├── feed.ts                   # FeedItem / LlmItemScore / FilterDecision 类型
│   │   ├── settings.ts               # 插件配置、画像与多端同步配置类型
│   │   └── messages.ts               # Page <-> CS <-> BG 消息协议定义
│   ├── storage/
│   │   ├── db.ts                     # Dexie IndexedDB 实例与表结构
│   │   ├── settingsStore.ts          # chrome.storage.local + chrome.storage.sync 读写封装
│   │   ├── sessionState.ts           # chrome.storage.session 封装（readyQueue / 熔断 / 会话统计）
│   │   └── sync/
│   │       ├── mergeStrategy.ts      # 多端冲突合并算法（LWW + 软删除墓碑 + Set 并集）
│   │       ├── chromeSyncAdapter.ts  # Chrome Sync 分片读写与配额管理
│   │       ├── webdavProvider.ts     # WebDAV（坚果云/NAS）全量同步客户端
│   │       └── gistProvider.ts       # GitHub Private Gist 全量同步客户端
│   ├── core/
│   │   ├── adapter/
│   │   │   └── zhihuAdapter.ts       # 知乎 API 原始数据归一化、首尾切片与防崩溃容错
│   │   ├── filter/
│   │   │   ├── l1HardFilter.ts       # 明广 / MCN卡片 / 盐选 / 引流正则（完整 rawHtml 扫描）
│   │   │   ├── timeDecay.ts          # 强时效词典、双时间校验（created/updated）与过时衰减
│   │   │   └── l2AutoBan.ts          # 营销号连坐计数与黑白名单判定
│   │   ├── llm/
│   │   │   ├── client.ts             # OpenAI 兼容客户端（超时熔断 + JSON 容错）
│   │   │   ├── prompts.ts            # 批量精排 Prompt 与账号画像总结 Prompt
│   │   │   └── scorer.ts             # 批量分片、查缓存、综合公式算分
│   │   ├── profile/
│   │   │   └── accountSyncer.ts      # 收藏夹 / 点赞 / 关注限频同步与画像生成
│   │   ├── pipeline.ts               # L1 -> L2 -> L3 漏斗总编排器与缓冲队列调度
│   │   └── rateLimiter.ts            # 基于 sessionState 的全局限频与 403/429 熔断器
│   ├── inject/
│   │   └── pageHook.ts               # MAIN world IIFE 脚本：Hook fetch & XHR 与响应改写
│   ├── content/
│   │   ├── index.ts                  # Content Script 入口：消息桥接 + DOM 观察器
│   │   ├── ssrFallback.ts            # 首屏 SSR DOM 兜底解析与 L1 过滤
│   │   ├── cardEnhancer.ts           # 按 data-zop 精准注入评分角标 / 过期警示 / 快捷拉黑
│   │   ├── behaviorTracker.ts        # IntersectionObserver 停留时长与展开埋点
│   │   └── ui/
│   │       ├── FloatingDrawer.tsx    # Shadow DOM 悬浮胶囊 + 拦截回收站抽屉
│   │       └── styles.css
│   ├── background/
│   │   ├── index.ts                  # Service Worker：消息路由、Pipeline、定时同步与权限规则
│   │   └── ollamaDnr.ts              # 动态 declarativeNetRequest 规则（移除本地 Ollama Origin 头）
│   ├── options/
│   │   ├── index.html
│   │   ├── main.tsx
│   │   └── OptionsApp.tsx            # 设置页（LLM / 画像 / 规则 / 黑白名单 / 多端同步）
│   └── popup/
│       ├── index.html
│       ├── main.tsx
│       └── PopupApp.tsx              # 快捷开关、今日拦截概览、同步状态与设置页入口
└── tests/
    ├── fixtures/
    │   └── recommend.sample.json     # 脱敏后的真实知乎推荐流响应样例
    ├── zhihuAdapter.test.ts
    ├── l1HardFilter.test.ts
    ├── timeDecay.test.ts
    ├── llmClient.test.ts
    ├── mergeStrategy.test.ts         # 多端同步冲突合并单元测试
    └── pipeline.test.ts
```

---

## 9. 分阶段实施路线（适配本地开发与真机迭代）

严格按以下 **4 个里程碑**递进，每完成一个阶段即在 Chrome 中加载 `dist/` 实测验证：

### Phase 1：MVP 骨架 + L1 硬过滤 + 首屏兜底与拦截回收站
* **前置验证**：从真实知乎首页抓取一份脱敏推荐流 JSON 作为 `tests/fixtures/recommend.sample.json`，并实测验证 `paging.next` 与 `/api/v4/me` 的签名要求。
* **交付内容**：
  1. 初始化 Vite 多入口 + React + TypeScript + Tailwind + Dexie 工程与 MV3 `manifest.json`。
  2. 实现 `pageHook.ts`（`world: "MAIN"` IIFE，兼容 `fetch` & `XHR` 拦截与响应改写）与 `sessionState.ts`。
  3. 实现 `zhihuAdapter.ts`（含首尾切片）、`l1HardFilter.ts`（完整 `rawHtml` 扫描）、`timeDecay.ts`（双时间校验）与 `ssrFallback.ts`（首屏兜底）。
  4. 实现 Shadow DOM 悬浮状态胶囊 + 「拦截回收站」抽屉。
* **验收标准**：在 `zhihu.com` 首屏刷新与向下滚动，明广、好物卡片、盐选及超过 2 年的陈旧教程被自动移除并进入回收站，页面无白屏、无控制台报错。

### Phase 2：L3 LLM 批量精排引擎 + 卡片增强 + 自适应补量
* **交付内容**：
  1. 实现 `llm/client.ts`（8 秒超时降级 + 容错 JSON 解析）、`llm_cache` 缓存与 `rateLimiter.ts`。
  2. 实现 `OptionsApp.tsx` 中的 LLM 配置、`optional_host_permissions` 动态授权、连通性测试与 `ollamaDnr.ts`。
  3. 实现 `pipeline.ts` 中的溢出缓冲队列（存 `chrome.storage.session`）与综合排序公式。
  4. 实现 `cardEnhancer.ts`：按 `data-zop` 精准为知乎卡片注入匹配分角标、主题标签、过期警示与快捷拉黑按钮。
* **验收标准**：配置云端 API 或本地 Ollama 后，推荐流按综合分重排，文末隐性软广与微调旧教程被准确识破写入回收站；断网或错误 Key 时 8 秒内平滑降级不卡顿。

### Phase 3：账号画像同步 + Auto-Ban 连坐 + Chrome 原生多端同步
* **交付内容**：
  1. 实现 `accountSyncer.ts`（低频同步收藏夹/赞同/关注 + 签名受限时的页面辅助采集降级）与画像自动提炼/手动编辑。
  2. 实现 `l2AutoBan.ts`（带货命中计数 ≥ 2 自动拉黑，设置页可查看与解封）。
  3. 实现 `behaviorTracker.ts`（展开、停留、快划、误杀放行埋点）及画像增量修订。
  4. 实现 `chromeSyncAdapter.ts` 与 `mergeStrategy.ts`（跨桌面端自动同步规则、兴趣档案与黑白名单，支持分片与配额显示）。
* **验收标准**：一键同步完成无风控报错，画像准确反映账号偏好；同一带货答主命中 2 次后自动拉黑；另一台登录同 Chrome 账号的设备安装插件后自动拉取规则、画像与黑名单。

### Phase 4（V2 进阶）：BYOS 全量云同步 + 多路召回「精选」Tab + 移动端反哺
* **交付内容**：
  1. 实现 `webdavProvider.ts`（坚果云/NAS）与 `gistProvider.ts`（GitHub Private Gist），支持全量黑名单与近 7 天已读去重跨设备/跨浏览器同步。
  2. 在知乎首页导航栏注入独立「智能精选」Tab，融合关注人二度动态（40%）+ 高频兴趣话题精华（40%）+ 原生推荐探索（20%）。
  3. （可选）提供受限频保护的「自动向知乎发送不感兴趣」实验性开关，间接改善手机端知乎 App 推荐流。

---

## 10. 测试与验收清单

### 10.1 自动化单元测试（Vitest）
* `zhihuAdapter.test.ts`：基于真实脱敏 Fixture，覆盖 `answer`、`article`、`feed_advert`、`zvideo`、首尾切片（短文与长文尾部软广保留）及字段缺失容错。
* `l1HardFilter.test.ts`：验证文末 MCN 好物卡片 HTML、电商外链、盐选标记、引流话术正则命中及正常技术长文零误杀。
* `timeDecay.test.ts`：验证“2021 年 React 配置教程”被判过时、“2020 年创建但 2026 年微调的旧教程”触发续命警示、“2019 年线性代数科普”被豁免。
* `llmClient.test.ts`：Mock 正常 JSON、Markdown 包裹 JSON、部分条目缺失、网络超时 4 种场景，验证熔断与降级行为。
* `mergeStrategy.test.ts`：验证多端并发修改黑名单、解封软删除墓碑（防旧设备复活）、配置 LWW 与已读 Set 并集合并。
* `pipeline.test.ts`：验证 `sessionState` 缓冲队列消费、综合排序公式计算及全被拦截时的保底 2 条返回机制。

### 10.2 真机 E2E 手动验收清单
- [ ] Chrome `chrome://extensions` 加载 `dist/` 无 Manifest 或 CSP 报错。
- [ ] 打开 `https://www.zhihu.com/`，首屏及连续滚动 5 屏无空白卡顿、无重复卡片、首屏广告已过滤。
- [ ] 点赞、评论、收藏、展开全文、进入问题详情页等知乎原生交互全部正常。
- [ ] 切换知乎浅色 / 深色主题，角标与回收站抽屉样式清晰可读。
- [ ] 拦截回收站准确展示被拦条目与理由，点击「误杀放行」状态正常更新。
- [ ] 设置页切换云端 DeepSeek ↔ 本地 Ollama 并点击「测试连接」成功（无 CORS/403 错误）。
- [ ] 模拟 Service Worker 手动终止后再次滚动，缓冲队列与熔断冷却状态不丢失。
- [ ] 验证多端同步（Chrome Sync / WebDAV / Gist）拉取与冲突合并符合预期。
