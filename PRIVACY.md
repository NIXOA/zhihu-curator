# 隐私政策 / Privacy Policy

> **最后更新 / Last Updated**：2026-12-30
> **适用扩展 / Extension**：Curator for Zhihu（非官方知乎网页端内容策展与个性化过滤扩展）
> **开源仓库 / Source Code**：https://github.com/NIXOA/zhihu-curator

---

## 中文版

### 1. 免责与独立声明
**Curator for Zhihu** 是一款独立开源的浏览器扩展，与知乎（Zhihu）无任何官方隶属、合作或背书关系。

### 2. 核心隐私承诺
* **无中心服务器**：扩展开发者不运营任何后端服务器，不收集、不存储、不追踪、不出售用户的任何个人身份信息、Cookie、浏览历史或 API 密钥。
* **本地优先（Local-First）**：所有过滤规则、已读去重记录、拦截回收站日志、黑白名单、兴趣偏好档案与本地行为统计默认仅存储在你的浏览器本地（`IndexedDB`、`chrome.storage.local`、`chrome.storage.session`）。
* **无第三方统计与广告**：扩展内不包含任何第三方分析脚本、遥测 SDK 或广告代码。

### 3. 数据访问与使用说明
为实现核心内容策展功能，扩展仅在 `https://www.zhihu.com/*` 与 `https://api.zhihu.com/*` 上下文中处理以下数据：
1. **网页信息流内容**：在浏览器本地读取知乎首页推荐流及问题回答页的内容标题、摘要、作者与时间戳，用于本地规则降噪（过滤推广卡片、过时教程、黑名单作者与 AI 模版回答）及展示卡片角标。
2. **账号兴趣样本（仅用户手动触发）**：仅当你主动点击「同步知乎账号画像」时，扩展会使用你当前的知乎浏览器登录态，在本地限频读取你的收藏夹、近期赞同与关注答主列表，用于生成可编辑的《个人兴趣与偏好档案》。知乎 Cookie 仅由浏览器自动用于请求知乎官网，绝不会被提取或发送给任何第三方。

### 4. 用户主动配置的外部服务（BYOK / BYOS）
仅当你主动在设置页填写凭证并开启对应开关时，扩展才会向**你自行指定的端点**发送必要数据：
* **自定义 LLM 接口（如 DeepSeek、OpenAI、Gemini、本地 Ollama 等）**：仅发送通过本地初筛的候选内容标题、首尾截断摘要（前 250 字 + 后 150 字）、作者昵称、时间与用户自编辑的《个人兴趣档案》用于批量打分；不包含你的知乎 Cookie 或密码。数据处理受你所选模型服务商的隐私政策约束。
* **自托管本地 Curator Server**：仅向你本机（`http://localhost` / `http://127.0.0.1`）或你自配 HTTPS 地址发送内容特征与反馈用于本地推理与增量训练。
* **多端同步（可选）**：
  * **Chrome 原生同步（`chrome.storage.sync`）**：同步过滤规则、兴趣档案与精简黑白名单；明文 API Key 默认永不写入 `chrome.storage.sync`（仅当你主动启用“口令加密同步”并输入口令时，才以 PBKDF2-SHA256 + AES-GCM 加密后存储）。
  * **BYOS 云同步（WebDAV / GitHub Private Gist）**：向你自己的存储空间同步配置快照、黑白名单与近 7 天已读 UID 集合，不含明文密码与 API Key。

### 5. 权限说明
* `storage`：保存用户配置、会话缓冲队列及可选 Chrome 同步数据。
* `alarms`：驱动定时数据清理与后台增量同步。
* `declarativeNetRequestWithHostAccess`：仅在你授权 `http://localhost/*` 或 `http://127.0.0.1/*` 且配置本地 Ollama 时，移除发往本机 Ollama 的 `Origin` 头以避免 403 拦截。
* `optional_host_permissions`（`https://*/*`、`http://localhost/*`、`http://127.0.0.1/*`）：仅在你主动配置并保存第三方 LLM、WebDAV、GitHub Gist 或本地服务地址时，按单域名动态申请权限。

### 6. 数据控制与删除
你可以随时在扩展「设置页」中编辑/清空兴趣档案、解封或清空黑白名单、清空本地拦截日志，或直接卸载扩展以彻底删除全部本地存储数据。

### 7. 联系方式
如有隐私相关问题，请在 GitHub 仓库提交 Issue：https://github.com/NIXOA/zhihu-curator/issues

---

## English Version

### 1. Independence Disclaimer
**Curator for Zhihu** is an independent, open-source browser extension and is not affiliated with, endorsed by, or officially connected to Zhihu.

### 2. Core Privacy Principles
* **No Developer Servers**: We do not operate any backend servers and never collect, store, track, sell, or share your personal information, cookies, browsing history, or API keys.
* **Local-First Storage**: All filtering rules, deduplication records, filter logs, allow/block lists, interest profiles, and behavioral signals are stored locally in your browser (`IndexedDB`, `chrome.storage.local`, and `chrome.storage.session`).
* **No Analytics or Ads**: The extension contains zero third-party analytics, telemetry, or advertising scripts.

### 3. Website Content Access
To provide feed curation and filtering on `https://www.zhihu.com/*` and `https://api.zhihu.com/*`, the extension processes:
1. **Feed & Answer Content**: Titles, excerpts, author metadata, and timestamps on Zhihu feed and question pages are processed locally to filter commercial cards, outdated tutorials, blocked authors, and AI-generated template answers.
2. **Account Interest Samples (User-Initiated Only)**: Only when you explicitly trigger account profile sync, the extension uses your existing browser session to read your Zhihu collections, recent upvotes, and followees locally to build your editable interest profile. Your Zhihu cookies are never extracted or sent to any third party.

### 4. User-Configured External Endpoints (BYOK / BYOS)
Data leaves your browser **only** when you explicitly configure and enable an external service:
* **LLM Providers (e.g., DeepSeek, OpenAI, Gemini, local Ollama)**: Only truncated candidate excerpts (head/tail), titles, timestamps, and your editable interest profile are sent to your chosen endpoint for scoring. No Zhihu cookies or credentials are transmitted.
* **Self-Hosted Local Curator Server**: Only communicates with `http://localhost`, `http://127.0.0.1`, or your own HTTPS server when explicitly enabled.
* **Cross-Device Sync (Optional)**:
  * `chrome.storage.sync`: Syncs rules, profile text, and compact author lists. Plaintext API keys are never synced by default (optional passphrase-based AES-GCM encryption is opt-in).
  * WebDAV / GitHub Private Gist: Syncs snapshots solely to your own storage endpoint using credentials stored locally on your device.

### 5. Chrome Web Store Limited Use Disclosure
The use of information received from browser APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.

### 6. Data Deletion & Contact
You can clear or export your data at any time in the extension Options page, or uninstall the extension to remove all local storage. For questions, open an issue at https://github.com/NIXOA/zhihu-curator/issues.
