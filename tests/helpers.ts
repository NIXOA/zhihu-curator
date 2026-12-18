import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeedItem } from '../src/types/feed';
import { normalizeFeedEntry } from '../src/core/adapter/zhihuAdapter';

const here = path.dirname(fileURLToPath(import.meta.url));

export const NOW = 1797595200000; // 2026-12-18T12:00:00Z
export const NOW_SEC = Math.floor(NOW / 1000);
export const DAY = 86400;

export function loadFixture(): { data: Array<Record<string, any>>; paging: Record<string, unknown> } {
  const text = fs.readFileSync(path.join(here, 'fixtures/recommend.sample.json'), 'utf-8');
  return JSON.parse(text);
}

export function fixtureEntries(): Array<Record<string, any>> {
  return loadFixture().data;
}

export function fixtureItem(predicate: (entry: Record<string, any>) => boolean): FeedItem {
  const entry = fixtureEntries().find(predicate);
  if (!entry) throw new Error('fixture entry not found');
  return normalizeFeedEntry(entry);
}

export function itemByTargetId(id: number | string): FeedItem {
  return fixtureItem((e) => String(e?.target?.id) === String(id));
}

export function makeAnswerEntry(opts: {
  id: number;
  title: string;
  content: string;
  created?: number;
  updated?: number;
  authorId?: string;
  authorName?: string;
  headline?: string;
  votes?: number;
  comments?: number;
}): Record<string, any> {
  const created = opts.created ?? NOW_SEC - 30 * DAY;
  const updated = opts.updated ?? created;
  return {
    type: 'feed',
    id: `feed_${opts.id}`,
    card_id: `Q_${opts.id}_ans_${opts.id}`,
    target: {
      type: 'answer',
      id: opts.id,
      title: opts.title,
      question: {
        id: 800000 + opts.id,
        title: opts.title,
        url: `https://www.zhihu.com/question/${800000 + opts.id}`,
      },
      content: opts.content,
      excerpt: '',
      created_time: created,
      updated_time: updated,
      voteup_count: opts.votes ?? 100,
      comment_count: opts.comments ?? 12,
      author: {
        id: opts.authorId ?? `author_${opts.id}`,
        url_token: opts.authorId ?? `author-${opts.id}`,
        name: opts.authorName ?? `作者${opts.id}`,
        headline: opts.headline ?? '普通创作者',
        is_org: false,
      },
    },
  };
}
