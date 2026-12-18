import type { WebDavConfig } from '../../types/settings';
import type { SyncSnapshot } from '../../types/settings';

export interface CloudSyncProvider {
  readonly name: string;
  testConnection(config: unknown): Promise<{ ok: boolean; message: string }>;
  pull(config: unknown): Promise<SyncSnapshot | null>;
  push(config: unknown, snapshot: SyncSnapshot): Promise<void>;
}

export interface WebDavRuntimeConfig extends WebDavConfig {
  password: string;
}

function normalizeFileUrl(config: WebDavConfig): string {
  const base = (config.serverUrl || '').trim().replace(/\/+$/, '');
  let filePath = (config.path || '/zhihu-curator-sync.json').trim();
  if (!filePath.startsWith('/')) filePath = `/${filePath}`;
  return `${base}${filePath}`;
}

function parentUrl(fileUrl: string): string {
  const idx = fileUrl.lastIndexOf('/');
  return idx > 0 ? fileUrl.slice(0, idx) : fileUrl;
}

function authHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return `Basic ${btoa(binary)}`;
}

function describeError(status: number, fallback: string): string {
  if (status === 401) return 'WebDAV 认证失败（401），请检查账号与应用密码';
  if (status === 403) return 'WebDAV 无权限（403）';
  if (status === 404) return 'WebDAV 路径不存在（404）';
  if (status === 507) return 'WebDAV 空间不足（507）';
  return fallback;
}

export class WebDavProvider implements CloudSyncProvider {
  readonly name = 'webdav';

  private async ensureParentDirectory(fileUrl: string, headers: Record<string, string>): Promise<void> {
    const dir = parentUrl(fileUrl);
    try {
      const res = await fetch(dir, { method: 'MKCOL', headers });
      // 201 created, 405 already exists, 409 parent missing — all acceptable to ignore
      void res;
    } catch {
      // ignore
    }
  }

  async testConnection(config: unknown): Promise<{ ok: boolean; message: string }> {
    const cfg = config as WebDavRuntimeConfig;
    if (!cfg.serverUrl) return { ok: false, message: '请填写 WebDAV 服务器地址' };
    const fileUrl = normalizeFileUrl(cfg);
    try {
      const res = await fetch(parentUrl(fileUrl), {
        method: 'PROPFIND',
        headers: {
          Authorization: authHeader(cfg.username || '', cfg.password || ''),
          Depth: '0',
        },
      });
      if (res.status === 207 || res.ok) {
        return { ok: true, message: 'WebDAV 连接成功' };
      }
      return { ok: false, message: describeError(res.status, `连接失败（HTTP ${res.status}）`) };
    } catch (e) {
      return { ok: false, message: `网络错误: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  async pull(config: unknown): Promise<SyncSnapshot | null> {
    const cfg = config as WebDavRuntimeConfig;
    if (!cfg.serverUrl) return null;
    const fileUrl = normalizeFileUrl(cfg);
    const headers = { Authorization: authHeader(cfg.username || '', cfg.password || '') };
    const res = await fetch(fileUrl, { method: 'GET', headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(describeError(res.status, `WebDAV 拉取失败（HTTP ${res.status}）`));
    const text = await res.text();
    if (!text.trim()) return null;
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !data.settings) {
      throw new Error('云端同步文件格式无效');
    }
    return data as SyncSnapshot;
  }

  async push(config: unknown, snapshot: SyncSnapshot): Promise<void> {
    const cfg = config as WebDavRuntimeConfig;
    if (!cfg.serverUrl) throw new Error('请填写 WebDAV 服务器地址');
    const fileUrl = normalizeFileUrl(cfg);
    const headers: Record<string, string> = {
      Authorization: authHeader(cfg.username || '', cfg.password || ''),
      'Content-Type': 'application/json; charset=utf-8',
    };
    const body = JSON.stringify(snapshot);
    let res = await fetch(fileUrl, { method: 'PUT', headers, body });
    if (res.status === 409 || res.status === 404) {
      await this.ensureParentDirectory(fileUrl, headers);
      res = await fetch(fileUrl, { method: 'PUT', headers, body });
    }
    if (!res.ok) throw new Error(describeError(res.status, `WebDAV 推送失败（HTTP ${res.status}）`));
  }
}
