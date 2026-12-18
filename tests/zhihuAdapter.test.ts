import { describe, expect, it } from 'vitest';
import {
  buildLlmExcerpt,
  extractFeedEntries,
  normalizeFeedEntry,
  parseZhihuTime,
  rebuildFeedResponse,
  stripHtml,
} from '../src/core/adapter/zhihuAdapter';
import { fixtureEntries, fixtureItem, itemByTargetId, loadFixture, NOW_SEC } from './helpers';

describe('zhihuAdapter', () => {
  it('归一化真实结构 fixture 的所有条目且不抛异常', () => {
    const entries = fixtureEntries();
    expect(entries.length).toBeGreaterThanOrEqual(10);
    for (const entry of entries) {
      expect(() => normalizeFeedEntry(entry)).not.toThrow();
    }
  });

  it('归一化普通干货 answer：字段、URL、作者、统计与双时间', () => {
    const item = itemByTargetId(1001);
    expect(item.uid).toBe('answer_1001');
    expect(item.id).toBe('1001');
    expect(item.type).toBe('answer');
    expect(item.title).toBe('如何系统理解分布式共识算法 Raft？');
    expect(item.author.id).toBe('author_zhang');
    expect(item.author.urlToken).toBe('zhang-arch');
    expect(item.author.name).toBe('张三');
    expect(item.author.headline).toBe('分布式系统工程师');
    expect(item.author.isOrg).toBe(false);
    expect(item.stats.voteupCount).toBe(420);
    expect(item.stats.commentCount).toBe(65);
    expect(item.stats.thanksCount).toBe(80);
    expect(item.url).toBe('https://www.zhihu.com/question/9001/answer/1001');
    expect(item.timestamps.createdTime).toBe(Date.UTC(2026, 7, 1, 12) / 1000);
    expect(item.timestamps.updatedTime).toBe(Date.UTC(2026, 9, 12, 12) / 1000);
    expect(item.flags).toEqual({
      isAd: false,
      isPaidOrYanxuan: false,
      hasMcnCard: false,
      hasCommerceLink: false,
    });
    expect(item.rawHtml).toContain('Raft 将分布式共识问题拆解');
    expect(item.plainText).not.toMatch(/<[^>]+>/);
    expect(item.rawEntry).toEqual(entriesOf(1001));
    const original = fixtureEntries()[0];
    expect(normalizeFeedEntry(original).rawEntry).toBe(original);
  });

  it('长文首尾切片：首 250 字 + 尾 150 字，保留文末关键信息', () => {
    const item = itemByTargetId(1001);
    expect(item.plainText.length).toBeGreaterThan(420);
    expect(item.llmExcerpt).toBe(
      `${item.plainText.slice(0, 250)}\n...\n${item.plainText.slice(-150)}`,
    );
    expect(item.llmExcerpt).toContain('\n...\n');
    expect(item.llmExcerpt.startsWith(item.plainText.slice(0, 250))).toBe(true);
    expect(item.llmExcerpt.endsWith('选举与日志提交过程。')).toBe(true);
  });

  it('短文 llmExcerpt 保留全文；stripHtml / buildLlmExcerpt 边界', () => {
    const zvideo = itemByTargetId(9009);
    expect(zvideo.type).toBe('zvideo');
    expect(zvideo.plainText.length).toBeLessThan(420);
    expect(zvideo.llmExcerpt).toBe(zvideo.plainText);

    expect(buildLlmExcerpt('短文本')).toBe('短文本');
    const long = 'A'.repeat(300) + 'B'.repeat(300);
    expect(buildLlmExcerpt(long)).toBe(`${'A'.repeat(250)}\n...\n${'B'.repeat(150)}`);
  });

  it('article 类型与专栏 URL', () => {
    const article = itemByTargetId(2002);
    expect(article.type).toBe('article');
    expect(article.uid).toBe('article_2002');
    expect(article.url).toBe('https://zhuanlan.zhihu.com/p/2002');
    expect(article.flags.hasCommerceLink).toBe(false);
  });

  it('feed_advert 识别为广告并标记电商链接', () => {
    const item = itemByTargetId(3003);
    expect(item.type).toBe('ad');
    expect(item.uid).toBe('ad_3003');
    expect(item.flags.isAd).toBe(true);
    expect(item.flags.hasCommerceLink).toBe(true);
    expect(item.rawHtml).toContain('item.jd.com');
  });

  it('文末 MCN 好物卡片：完整 rawHtml 保留且 flags 命中', () => {
    const item = itemByTargetId(4004);
    expect(item.type).toBe('answer');
    expect(item.flags.hasMcnCard).toBe(true);
    expect(item.flags.hasCommerceLink).toBe(true);
    expect(item.rawHtml).toContain('data-draft-type="mcn-link-card"');
    expect(item.rawHtml).toContain('u.jd.com');
    // stripHtml 移除 HTML 但保留文字
    expect(item.plainText).not.toContain('data-draft-type');
    expect(item.plainText).toContain('好物推荐');
  });

  it('盐选 / 付费内容识别', () => {
    const item = itemByTargetId(5005);
    expect(item.flags.isPaidOrYanxuan).toBe(true);
    expect(item.type).toBe('answer');
  });

  it('字段缺失异常条目安全降级', () => {
    const missing = normalizeFeedEntry({ type: 'feed', card_id: 'broken_1', target: { type: 'unknown', id: 9999 } });
    expect(missing.uid).toBe('unknown_9999');
    expect(missing.title).toBe('无标题');
    expect(missing.plainText).toBe('');
    expect(missing.llmExcerpt).toBe('');
    expect(missing.rawHtml).toBe('');
    expect(missing.url).toBe('');
    expect(missing.stats.voteupCount).toBe(0);
    expect(missing.timestamps).toEqual({ createdTime: 0, updatedTime: 0 });
    expect(missing.author.name).toBe('匿名用户');
    expect(missing.flags.isAd).toBe(false);

    const noTarget = normalizeFeedEntry({ card_id: 'broken_2' });
    expect(noTarget.uid).toBe('unknown_broken_2');
    expect(noTarget.title).toBe('无标题');

    expect(() => normalizeFeedEntry(null)).not.toThrow();
    expect(() => normalizeFeedEntry('oops')).not.toThrow();
    expect(normalizeFeedEntry(null).uid.startsWith('unknown_')).toBe(true);
  });

  it('parseZhihuTime 兼容秒 / 毫秒 / ISO 字符串 / 非法值', () => {
    expect(parseZhihuTime(1785542400)).toBe(1785542400);
    expect(parseZhihuTime(1785542400000)).toBe(1785542400);
    expect(parseZhihuTime('1785542400')).toBe(1785542400);
    expect(parseZhihuTime('2026-09-20T00:00:00Z')).toBe(Date.UTC(2026, 8, 20) / 1000);
    expect(parseZhihuTime('2026-09-20 12:00:00')).toBeGreaterThan(0);
    expect(parseZhihuTime('not-a-date')).toBe(0);
    expect(parseZhihuTime(0)).toBe(0);
    expect(parseZhihuTime(-5)).toBe(0);
    expect(parseZhihuTime(undefined)).toBe(0);
    expect(parseZhihuTime(null)).toBe(0);
  });

  it('stripHtml 清理 script/style、换行与实体解码', () => {
    const html = '<style>.x{}</style><p>Hello&nbsp;World &amp; &#x4F60;&#22909;</p><script>alert(1)</script><p>第二段<br/>换行</p>';
    const text = stripHtml(html);
    expect(text).not.toContain('alert');
    expect(text).not.toContain('.x{}');
    expect(text).toContain('Hello World & 你好');
    expect(text).toContain('第二段\n换行');
    expect(text).not.toContain('<p>');
  });

  it('extractFeedEntries / rebuildFeedResponse 保留响应包装与 paging', () => {
    const fixture = loadFixture();
    const entries = extractFeedEntries(fixture);
    expect(entries.length).toBe(fixture.data.length);
    expect(extractFeedEntries(JSON.stringify(fixture)).length).toBe(fixture.data.length);
    expect(extractFeedEntries('not json')).toEqual([]);
    expect(extractFeedEntries({ data: 'nope' })).toEqual([]);

    const rebuilt = rebuildFeedResponse(fixture, entries.slice(0, 2)) as any;
    expect(rebuilt.data.length).toBe(2);
    expect(rebuilt.paging).toEqual(fixture.paging);
    const rebuiltStr = rebuildFeedResponse(JSON.stringify(fixture), entries.slice(0, 3)) as string;
    expect(typeof rebuiltStr).toBe('string');
    expect(JSON.parse(rebuiltStr).data.length).toBe(3);
  });

  it('时间戳相对测试基准（NOW）符合预期', () => {
    const react = normalizeFeedEntry(fixtureEntries().find((e) => e.target?.id === 6006));
    expect((NOW_SEC - react.timestamps.updatedTime) / (30 * 86400)).toBeGreaterThan(60);
  });

  it('普通回答带 is_labeled=true 且正文提及“付费/专栏/故事”不被误杀为盐选', () => {
    const normalLabeled = normalizeFeedEntry({
      type: 'feed',
      target: {
        type: 'answer',
        id: '2115923699757073030',
        is_labeled: true,
        url: 'https://api.zhihu.com/answers/2115923699757073030',
        question: {
          id: '2115900000000000000',
          title: '如何评价 2026 年新发布的开源模型？',
          url: 'https://api.zhihu.com/questions/2115900000000000000',
        },
        content: '<p>这款模型在免费与付费 API 场景下都很强，写技术专栏和长篇故事都不错。</p>',
        author: { id: 'u1', url_token: 'agi-coming', name: 'AGI-Coming' },
      },
    });
    expect(normalLabeled.flags.isPaidOrYanxuan).toBe(false);
    expect(normalLabeled.url).toBe('https://www.zhihu.com/question/2115900000000000000/answer/2115923699757073030');
  });

  it('api.zhihu.com 接口 URL 自动转换为可点击网页 URL', () => {
    const art = normalizeFeedEntry({
      type: 'feed',
      target: {
        type: 'article',
        id: '2043759620297118710',
        title: '测试专栏文章',
        url: 'https://api.zhihu.com/articles/2043759620297118710',
        content: '<p>正文内容</p>',
      },
    });
    expect(art.url).toBe('https://zhuanlan.zhihu.com/p/2043759620297118710');

    const ansNoQid = normalizeFeedEntry({
      type: 'feed',
      target: {
        type: 'answer',
        id: '987654',
        url: 'https://api.zhihu.com/answers/987654',
        content: '<p>正文</p>',
      },
    });
    expect(ansNoQid.url).toBe('https://www.zhihu.com/answer/987654');
  });

  it('feed_advert 从 ad_json 提取标题与品牌，缺失时不污染匿名作者', () => {
    const withAdJson = normalizeFeedEntry({
      type: 'feed_advert',
      id: 'AD_134652_17976111053470',
      ad_json: JSON.stringify({
        ad: {
          brand: { name: '某品牌官方' },
          creatives: [{ title: '新品限时优惠', landing_url: 'https://example.com/promo' }],
        },
      }),
    });
    expect(withAdJson.type).toBe('ad');
    expect(withAdJson.title).toBe('新品限时优惠');
    expect(withAdJson.author.name).toBe('某品牌官方');
    expect(withAdJson.author.id.startsWith('ad_brand_')).toBe(true);
    expect(withAdJson.url).toBe('https://example.com/promo');

    const bareAd = normalizeFeedEntry({
      type: 'feed_advert',
      id: 'AD_99999_17976111053470',
    });
    expect(bareAd.type).toBe('ad');
    expect(bareAd.title).toBe('知乎商业推广');
    expect(bareAd.author.name).toBe('广告推广');
    expect(bareAd.author.id.startsWith('ad_brand_')).toBe(true);
  });
});

function entriesOf(id: number) {
  return fixtureEntries().find((e) => e.target?.id === id);
}
