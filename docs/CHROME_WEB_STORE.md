# Chrome Web Store 上架清单与填写模板

本文档汇总将 **Curator for Zhihu** 提交至 Chrome Web Store（支持 `Public` 公开上架或 `Unlisted` 仅凭链接安装）所需的全部审核材料与直接可复制的表单文案。

---

## 1. 一键打包可上传 ZIP

```bash
npm run zip
```

产物位于 `release/curator-for-zhihu-v2.0.0.zip`（已自动排除 `node_modules`、`src`、源码与临时文件，仅包含验证过的 `dist/` 内容）。

---

## 2. 商店基本信息（Store Listing）

* **扩展名称（与 `manifest.json` 保持一致）**：`Curator for Zhihu - 知乎信息流策展与过滤`
* **类别（Category）**：`Productivity`（生产工具）
* **隐私政策链接（Privacy Policy URL）**：
  `https://github.com/NIXOA/zhihu-curator/blob/main/PRIVACY.md`
* **主页 / 支持链接（Homepage / Support URL）**：
  `https://github.com/NIXOA/zhihu-curator`
* **商店简介开头建议保留免责声明**：
  > 免责声明：本扩展为独立开源的第三方辅助工具，与知乎（Zhihu）无任何官方隶属或合作关系。
  >
  > Curator for Zhihu 在浏览器本地为知乎网页端提供可定制的内容策展与信息流降噪：自动过滤推广卡片、过时技术/选购教程与低质水贴，支持 AI 模版回答防跳屏折叠与一键标记，支持按个人收藏/点赞/关注建立可编辑兴趣档案，并可选接入自定义 OpenAI 兼容 LLM（BYOK）或本地服务完成语义精排，支持 Chrome Sync / WebDAV / GitHub Gist 多端同步。所有数据本地优先，不经过任何开发者服务器。

---

## 3. Privacy Practices（隐私实践审核表单直接可填文案）

### Single Purpose（单一用途描述）
> Provide customizable content curation, noise filtering, AI-answer folding, and personalized ranking for Zhihu web feeds and question pages directly in the user's browser.

### Permission Justifications（逐项权限理由）

* **`storage`**：
  > Stores user filtering rules, editable interest profile, local API credentials (`chrome.storage.local`), ephemeral service-worker queue/cooldown state (`chrome.storage.session`), and optional cross-device rule/blocklist sync (`chrome.storage.sync`).
* **`alarms`**：
  > Schedules periodic IndexedDB cache cleanup (expired seen items and filter logs) and optional background cross-device sync intervals.
* **`declarativeNetRequestWithHostAccess`**：
  > Used strictly when the user configures a local Ollama endpoint (`http://localhost` / `http://127.0.0.1`) and grants host permission: removes the `Origin: chrome-extension://...` header on requests to localhost so local Ollama servers do not reject requests with HTTP 403.
* **`host_permissions` (`https://www.zhihu.com/*`, `https://api.zhihu.com/*`)**：
  > Required to intercept and filter Zhihu web recommendation/question feeds in the browser, enhance cards with curation badges and quick block controls, and optionally read the user's own Zhihu collections/upvotes/followees on user action to build a local interest profile.
* **`optional_host_permissions` (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`)**：
  > Requested dynamically per single origin only when the user explicitly configures and saves a custom OpenAI-compatible LLM endpoint, a self-hosted local scoring server, or a personal WebDAV / GitHub Gist sync endpoint. Never requested globally.
* **Remote Code（远程代码声明）**：
  > 选择 **No, I am not using Remote code**（所有脚本包括 `world: "MAIN"` 的 `inject/pageHook.js` 均静态打包在扩展包内，无远程 JS 加载与 `eval`）。

### Data Usage（数据使用披露勾选）
* 勾选：**Website content**（仅用于读取知乎网页信息流/回答文本执行过滤与用户主动开启的 BYOK LLM 评分）。
* 底部三项合规承诺（Limited Use Policy）：**全部勾选**。

---

## 4. 宣传图与截图准备清单
* 图标：已内置 `public/icons/icon128.png`（128×128）
* 商店截图（1280×800 PNG，建议 4~5 张）：
  1. 知乎首页推荐流卡片增强（评分/标签/快捷操作栏无遮挡效果）
  2. 右侧滑出拦截回收站抽屉（浅色/深色对比）
  3. 设置页 - AI 模型配置（BYOK / Ollama 预设与每日预算护栏）
  4. 设置页 - 账号兴趣画像与降噪规则
  5. 设置页 - 多端同步（Chrome Sync 配额 + WebDAV / GitHub Gist）
* 小宣传图（Small promo tile）：440×280 PNG
