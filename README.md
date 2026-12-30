# Curator for Zhihu · 知乎信息流策展与过滤

> 一款非官方、独立开源的 Chrome Manifest V3 扩展：在浏览器端为知乎网页端提供 **「三层漏斗降噪 + AI 回答折叠 + 账号兴趣画像 + 可选 BYOK LLM 精排 + 多端同步」** 的个性化策展体验。
>
> **免责声明**：本项目与知乎（Zhihu）无任何官方隶属、合作或背书关系。隐私说明详见 [PRIVACY.md](PRIVACY.md)，Chrome 商店上架说明详见 [docs/CHROME_WEB_STORE.md](docs/CHROME_WEB_STORE.md)。

<p align="center">
  <img src="public/icons/icon128.png" width="96" alt="Zhihu Curator icon" />
</p>

## ✨ 核心特性（v1.0）

- **🛡 三层漏斗过滤**
  - **L1 极速硬过滤（0 Token）**：基于完整 `rawHtml` 扫描原生广告（`feed_advert` / `ad_info`）、MCN 好物卡片（`mcn-link-card`）、电商/卖课外链、盐选付费故事、文末引流话术、自定义关键词/正则、已读去重。
  - **L2 营销号连坐（Auto-Ban）**：内容命中好物卡片/隐性软广累计带货计数，商务导流简介（`商务合作 / VX / 公众号 / 好物推荐官`）首次入库 +1；达到阈值（1~5 可调）自动拉黑，白名单作者永不自动拉黑。
  - **L3 LLM 批量语义精排**：兼容 OpenAI Chat Completions 协议（DeepSeek / Gemini / OpenAI / 硅基流动 / 本地 Ollama 预设），采用 **「首 250 字 + 尾 150 字」** 首尾切片识别「前段科普、文末引流」软广，8 秒超时熔断自动降级本地规则排序，绝不卡死页面。
- **⏳ 时间衰减与过时教程治理**
  - 同时校验 `createdTime` 与 `updatedTime`：强时效领域超过容忍月数（6~36 月可调）直接拦截或扣分警示；12~24 月轻度老化扣分并挂角标；**创建 > 36 月但近期微调（≤ 12 月）自动识别为「改标点续命」旧帖**；数学/历史/哲学等常青领域自动豁免。
- **🧠 账号画像**
  - 串行限频同步收藏夹 / 赞同 / 关注列表（每次请求 1.2~2s 随机抖动，403/429 自动进入 10 分钟风控冷却），LLM 提炼《个人兴趣与偏好档案》；接口签名受限时支持「从当前知乎页面采集」标题导入；`IntersectionObserver` 采集曝光停留、展开全文、快划、赞同等隐式反馈，每累计 30 条强反馈提示增量修订画像。
- **🖼 无侵入卡片增强与拦截回收站**
  - 按 `.ContentItem[data-zop]` 精准绑定评分角标、主题标签、时效警示与悬停快捷按钮（🚫 拉黑作者 / 📢 标记广告/过时），适配知乎浅色 / 深色主题。
  - Shadow DOM 悬浮状态胶囊 + 右侧滑出拦截回收站抽屉：支持分类筛选、误杀放行（记为正反馈）、永久拉黑作者。
  - 首屏 SSR DOM 兜底扫描（`world: "MAIN"` 注入 + `fetch`/`XHR` 双拦截），消除首屏盲区。
- **☁️ 多端同步**
  - **Chrome 原生同步（零配置）**：按 6KB 分片同步规则、兴趣档案与黑白名单（100KB 配额可视化，软删除墓碑防旧设备复活，LWW 冲突合并，`adStrikeCount` 取较大值）。可选口令 AES-GCM 加密同步 API Key。
  - **BYOS 全量云同步**：WebDAV（坚果云 / 群晖 NAS / Nextcloud / Alist）或 GitHub Private Gist，同步近 7 天已读去重集合与完整作者库；支持启动拉取、30 秒防抖推送与 30 分钟定时合并。
- **🔐 隐私与安全**
  - 最小权限：仅申请 `storage`、`alarms`、`declarativeNetRequestWithHostAccess` 与知乎域名权限；第三方 LLM/WebDAV/Gist 域名在保存配置时动态申请。
  - API Key、WebDAV 密码、Gist Token 默认仅保存在本机 `chrome.storage.local`；本地 Ollama 授权后自动通过动态 DNR 规则移除 `Origin` 头，避免 403。

## 📦 安装与构建

环境要求：Node.js 18+（推荐 20+）、Chrome 111+（支持 `content_scripts` 的 `world: "MAIN"`）。

```bash
# 1. 安装依赖
npm install

# 2. 构建扩展（输出到 dist/）
npm run build

# 3. （可选）一键打 Chrome Web Store 上传包（输出到 release/curator-for-zhihu-v2.0.0.zip）
npm run zip

# 4. 在 Chrome 中加载
# 打开 chrome://extensions → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本仓库的 dist/ 目录
```

> 构建产物结构：
> - `dist/inject/pageHook.js`：独立单文件 IIFE（`world: "MAIN"`，`document_start`）
> - `dist/content/index.js`：独立 IIFE（ISOLATED world，`document_idle`，内含 Shadow DOM 样式）
> - `dist/background/index.js`：MV3 Service Worker（ES Module）
> - `dist/options/index.html`、`dist/popup/index.html`：设置页与弹出页

## ⚙️ 配置指南

### 1. AI 模型配置（L3 语义精排）

打开扩展「设置 → AI 模型配置」，选择预设或手动填写 Base URL / API Key / Model，点击「保存并授权域名」（浏览器会弹出一次域名授权提示），再点击「测试连接」。

| 预设 | Base URL | 示例 Model |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| Gemini Flash | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
| 本地 Ollama | `http://localhost:11434/v1` | `qwen2.5:7b` |

**本地 Ollama 说明**：

```bash
ollama pull qwen2.5:7b
ollama serve
```

在设置页保存配置并授权 `http://localhost/*` 后，扩展会自动写入动态 `declarativeNetRequest` 规则移除发往本机 Ollama 的 `Origin` 请求头，避免 `403`。API Key 可留空。

### 2. 账号画像

- 点击「一键同步知乎账号画像」：后台串行限频同步收藏夹（上限 300 条）、近期赞同（上限 150 条）与关注答主（上限 300 人，自动写入白名单），随后由 LLM 提炼 300~500 字《个人兴趣与偏好档案》。
- 若接口触发知乎签名校验（403/429），扩展会进入 10 分钟冷却保护；可打开知乎个人收藏夹或赞同动态页浏览后，回到设置页点击「采集当前知乎页面」，由 Content Script 本地解析标题并更新画像（零风控）。
- 档案支持手动编辑保存（递增 `profileVersion` 并触发同步）；累计 30 条强反馈后可点击「增量修订画像」。

### 3. 降噪规则

- L1 开关：原生广告、MCN 好物卡片与电商外链、盐选付费、文末引流话术、视频卡片（默认关闭）、首屏 SSR 兜底。
- Auto-Ban 开关与阈值（1~5，默认 2）。
- 强时效教程容忍月数（6~36，默认 24）与动作切换（直接拦截 / 仅警示扣分打标）。
- 综合最低分门槛（0~90，默认 55）与自定义屏蔽关键词 / 正则。

### 4. 多端同步

- **Chrome 原生同步**：默认开启（需在 Chrome 设置中开启「扩展程序同步」）。展示 `chrome.storage.sync` 配额用量条；作者名单按 6KB 分片写入 `sync_authors_0..N`。  
- **加密同步 API Key（可选）**：开启后输入口令，通过 PBKDF2-SHA256（100,000 次迭代）+ AES-GCM 加密写入 Chrome Sync；另一台设备输入同一口令点击「从云端解密应用」。
- **云端全量同步（BYOS）**：
  - **WebDAV**：填写 Server URL（如 `https://dav.jianguoyun.com/dav/`）、账号、应用密码与同步文件路径。
  - **GitHub Private Gist**：填写带 `gist` 权限的 Personal Access Token；Gist ID 留空时首次推送会自动创建私有 Gist。
  - 合并规则：规则与档案 LWW、作者按 `updatedAt + deletedAt` 字段级合并（`adStrikeCount` 取较大值）、近 7 天已读取 Set 并集并清理过期项。
- **离线备份**：支持将规则、画像、黑白名单与近 7 天已读集合导出/导入为 JSON（不含明文 API Key 与同步密码）。

## 🧪 开发与测试

```bash
npm run dev         # Vite 开发服务器
npm test            # Vitest 全量单元测试（78 个用例，覆盖适配器/过滤/时间衰减/Auto-Ban/LLM/同步合并/管线）
npx tsc --noEmit    # TypeScript 严格类型检查
npm run build       # 多入口构建（pageHook IIFE / content IIFE / background ESM / options + popup）
npm run icons       # 重新生成 16/32/48/128 PNG 图标
```

### 目录结构

```text
zhihu-curator/
├── manifest.json                 # Chrome MV3 清单（world: MAIN + optional_host_permissions）
├── vite.config.ts                # 多入口构建配置
├── public/icons/                 # 扩展图标
├── scripts/generate-icons.mjs    # 零依赖 PNG 图标生成脚本
├── src/
│   ├── types/                    # feed / settings / messages 类型
│   ├── storage/                  # Dexie DB、session/local 存储、同步适配器与合并策略
│   │   └── sync/                 # Chrome Sync 分片 + AES-GCM、WebDAV、Gist、syncManager
│   ├── core/
│   │   ├── adapter/              # 知乎响应归一化与首尾切片
│   │   ├── filter/               # L1 硬过滤、时间衰减、L2 Auto-Ban
│   │   ├── llm/                  # Prompt、OpenAI 兼容客户端、L3 打分与缓存
│   │   ├── profile/              # 账号画像同步与页采导入
│   │   ├── pipeline.ts           # L1 → L2 → L3 漏斗总编排与缓冲队列
│   │   └── rateLimiter.ts        # 全局串行限频与 403/429 熔断
│   ├── inject/pageHook.ts        # MAIN world IIFE：fetch / XHR 拦截与响应改写
│   ├── content/                  # SSR 兜底、卡片增强、行为埋点、Shadow DOM 回收站
│   ├── background/               # Service Worker：消息路由、alarm、Ollama DNR
│   ├── options/                  # 设置页（AI / 画像 / 规则 / 名单 / 同步）
│   └── popup/                    # 弹出页
└── tests/                        # Vitest 单元测试 + 真实结构脱敏 Fixture
```

## 🗺 Roadmap

### v1.0（当前版本）
- [x] Phase 1：MV3 骨架、L1 硬过滤、时间衰减、首屏 SSR 兜底、拦截回收站与悬浮胶囊
- [x] Phase 2：L3 LLM 批量精排与缓存、动态域名授权、Ollama DNR、溢出缓冲队列、卡片增强
- [x] Phase 3：账号画像同步、Auto-Ban 连坐、行为埋点与增量修订、Chrome 原生多端同步
- [x] BYOS：WebDAV / GitHub Private Gist 全量云同步、离线 JSON 备份
- [x] 单元测试、类型检查、构建产物 IIFE 核验与浏览器 UI 实测截图

### v2.0（规划中，详见 [DESIGN.md](DESIGN.md)）
- [ ] **AI 回答全链路治理**：L1 原生 AI 声明 / Markdown 源码残留初筛、全场景一键标记 AI 回答（5 秒撤销 + 跨页回显）、AI 起号连坐（`aiStrikeCount` / `auto_banned_ai`）、L3 `isAiGeneratedSlop` 维度与 `ai_marked_items` 多端同步。
- [ ] **问题详情页一键折叠 AI 回答**：防 React 崩溃 `data-zc-collapsed` 占位灰条 + 异步判定仅静默折叠视口下方（防跳屏）+ 悬浮胶囊全局折叠开关。
- [ ] **Token 压缩与每日调用预算硬熔断**：支持紧凑输出、Prefix Caching 友好排版与 `dailyCallLimit` 预算保护。
- [ ] **本机常驻轻量判别与多机同步服务（`server/`）**：FastAPI + ONNX `bge-small-zh-v1.5` + 8 维风格特征 + 私有增量分类头 + K-Means 多中心兴趣向量 + SQLite WAL，通过 Tailscale 加密内网服务多台设备（500ms 断线无缝降级 + 可选灰区 LLM 兜底）。
- [ ] **知乎导航栏「智能精选」多路召回 Tab**：融合关注人二度动态（40%）+ 高频兴趣话题精华（40%）+ 原生推荐探索（20%），独立于首页推荐流。
- [ ] **实验性「知乎原生负反馈反哺」开关**（默认关闭）：PC 端拦截高置信度广告号/低质内容时，按严格节流（≥ 3 秒/次）向知乎服务端触发原生「不感兴趣」，间接净化同一账号的手机 App 推荐流。
- [ ] Safari / Android 移动端浏览器扩展移植与同步联动。

## 📄 License

[MIT](LICENSE)
