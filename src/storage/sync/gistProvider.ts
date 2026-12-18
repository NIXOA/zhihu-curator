import type { GistConfig, SyncSnapshot } from '../../types/settings';
import type { CloudSyncProvider } from './webdavProvider';

export interface GistRuntimeConfig extends GistConfig {
  token: string;
}

const GIST_API = 'https://api.github.com';

function headers(token: string): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function describeGistError(status: number, text: string): string {
  if (status === 401) return 'GitHub Token 无效或已过期（401）';
  if (status === 403) return 'GitHub Token 缺少 gist 权限或触发限流（403）';
  if (status === 404) return 'Gist 不存在（404），请检查 Gist ID';
  if (status === 422) return `Gist 请求参数错误（422）: ${text.slice(0, 120)}`;
  return `GitHub API 错误（HTTP ${status}）: ${text.slice(0, 160)}`;
}

export class GistProvider implements CloudSyncProvider {
  readonly name = 'gist';
  private onGistCreated?: (gistId: string) => void;

  constructor(onGistCreated?: (gistId: string) => void) {
    this.onGistCreated = onGistCreated;
  }

  async testConnection(config: unknown): Promise<{ ok: boolean; message: string }> {
    const cfg = config as GistRuntimeConfig;
    if (!cfg.token) return { ok: false, message: '请填写 GitHub Personal Access Token（需 gist 权限）' };
    try {
      const res = await fetch(`${GIST_API}/user`, { headers: headers(cfg.token) });
      if (res.ok) {
        const data = await res.json();
        return { ok: true, message: `GitHub 连接成功（${data.login || '已认证'}）` };
      }
      return { ok: false, message: describeGistError(res.status, await res.text()) };
    } catch (e) {
      return { ok: false, message: `网络错误: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  async pull(config: unknown): Promise<SyncSnapshot | null> {
    const cfg = config as GistRuntimeConfig;
    if (!cfg.token || !cfg.gistId) return null;
    const filename = cfg.filename || 'zhihu-curator-sync.json';
    const res = await fetch(`${GIST_API}/gists/${encodeURIComponent(cfg.gistId)}`, {
      headers: headers(cfg.token),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(describeGistError(res.status, await res.text()));
    const data = await res.json();
    const file = data?.files?.[filename];
    if (!file) return null;
    let content: string = file.content || '';
    if (file.truncated && file.raw_url) {
      const rawRes = await fetch(file.raw_url, { headers: headers(cfg.token) });
      if (rawRes.ok) content = await rawRes.text();
    }
    if (!content.trim()) return null;
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
      throw new Error('Gist 同步文件格式无效');
    }
    return parsed as SyncSnapshot;
  }

  async push(config: unknown, snapshot: SyncSnapshot): Promise<void> {
    const cfg = config as GistRuntimeConfig;
    if (!cfg.token) throw new Error('请填写 GitHub Token');
    const filename = cfg.filename || 'zhihu-curator-sync.json';
    const content = JSON.stringify(snapshot);
    const body = JSON.stringify({
      description: 'Zhihu Curator sync snapshot',
      files: { [filename]: { content } },
    });

    if (!cfg.gistId) {
      const res = await fetch(`${GIST_API}/gists`, {
        method: 'POST',
        headers: headers(cfg.token),
        body: JSON.stringify({
          description: 'Zhihu Curator sync snapshot (private)',
          public: false,
          files: { [filename]: { content } },
        }),
      });
      if (!res.ok) throw new Error(describeGistError(res.status, await res.text()));
      const data = await res.json();
      if (data?.id) {
        (cfg as GistRuntimeConfig).gistId = data.id;
        this.onGistCreated?.(data.id);
      }
      return;
    }

    let res = await fetch(`${GIST_API}/gists/${encodeURIComponent(cfg.gistId)}`, {
      method: 'PATCH',
      headers: headers(cfg.token),
      body,
    });
    if (res.status === 404) {
      // Gist was deleted: recreate private gist and notify new ID
      res = await fetch(`${GIST_API}/gists`, {
        method: 'POST',
        headers: headers(cfg.token),
        body: JSON.stringify({
          description: 'Zhihu Curator sync snapshot (private)',
          public: false,
          files: { [filename]: { content } },
        }),
      });
      if (!res.ok) throw new Error(describeGistError(res.status, await res.text()));
      const data = await res.json();
      if (data?.id) {
        (cfg as GistRuntimeConfig).gistId = data.id;
        this.onGistCreated?.(data.id);
      }
      return;
    }
    if (!res.ok) throw new Error(describeGistError(res.status, await res.text()));
  }
}
