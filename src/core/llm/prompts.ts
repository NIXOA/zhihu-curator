import type { FeedItem } from '../../types/feed';

export const DEFAULT_PROFILE_PLACEHOLDER =
  '（用户尚未生成兴趣档案：请优先保留信息密度高、逻辑严谨、有长期价值的原创内容，降低情绪宣泄、编故事、标题党与商业推广权重）';

export interface PromptFeedItem {
  uid: string;
  title: string;
  excerpt: string;
  author: string;
  created: string;
  updated: string;
  votes: number;
  comments: number;
}

function formatYearMonth(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return '未知';
  const d = new Date(unixSeconds * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function currentYearMonth(now: number = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function toPromptFeedItem(item: FeedItem): PromptFeedItem {
  const authorHeadline = item.author.headline ? ` (${item.author.headline})` : '';
  return {
    uid: item.uid,
    title: item.title,
    excerpt: item.llmExcerpt,
    author: `${item.author.name}${authorHeadline}`,
    created: formatYearMonth(item.timestamps.createdTime),
    updated: formatYearMonth(item.timestamps.updatedTime),
    votes: item.stats.voteupCount,
    comments: item.stats.commentCount,
  };
}

/**
 * L3 批量语义精排 System Prompt（严格按 DESIGN.md 4.4 B）
 * 注意：excerpt 已包含首 250 字 + 尾 150 字，便于识别文末引流。
 */
export function buildScoringSystemPrompt(
  profileText: string,
  now: number = Date.now(),
  compactOutput: boolean = true,
): string {
  const yearMonth = currentYearMonth(now);
  const profile = profileText && profileText.trim() ? profileText.trim() : DEFAULT_PROFILE_PLACEHOLDER;
  const reasonRule = compactOutput
    ? '不超过18字的中文评语；为节省输出，仅当任一风险布尔值为 true 或综合低分拦截时填写原因，正常放行请直接输出空字符串 ""。'
    : '不超过18字的中文评语（若拦截则说明具体原因）。';
  return `你是一个高标准的信息流策展与反垃圾评估引擎。当前时间是 ${yearMonth}。
你的任务是根据用户的个人兴趣档案，对一批知乎候选内容进行批量打分与风险识别。

【用户个人兴趣与偏好档案】
${profile}

【核心评估标准】
1. relevanceScore (0-10): 与用户兴趣档案的契合度。高度契合 8-10，有一定扩展价值 5-7，无关 0-4。
2. qualityScore (0-10): 信息密度、逻辑严谨度与原创含金量。硬核干货/深度分析 8-10，普通讨论 5-7，水贴/洗稿/复读机 0-4。
3. isStealthAd (boolean): 是否为隐性带货、软文评测、卖课引流、理财/培训营销、或伪装成科普的商业推广。请特别留意 excerpt 末尾部分是否出现引流公众号、评论区领资料、推荐具体店铺/品牌/课程等话术。
4. isOutdatedTutorial (boolean): 结合当前时间 (${yearMonth}) 与 created/updated 时间判断——如果内容属于软件配置、编程框架、AI工具、数码选购、政策攻略等强时效领域且明显已过时（警惕创建于多年前但近期仅微调的旧帖），标为 true；基础学科/历史/人文等常青内容标为 false。
5. isAiGeneratedSlop (boolean): 是否为典型的低质 AI 生成/模板化洗稿八股文（特征：缺乏真实第一人称经历或具体数据、大量空洞套话如“总而言之/值得注意的是/综上所述”、机械堆砌“首先/其次/再次”分点且无实质信息增量、或残留未清理的 Markdown 符号）。注意：若作者借助 AI 排版但包含真实独到经验与高信息密度，标为 false。
6. isLowValueEmotion (boolean): 是否为编故事、贩卖焦虑、性别/地域对立引战、纯情绪宣泄或低质标题党。
7. tags: 1~2个极简中文主题标签（每个不超过4个字）。
8. reason: ${reasonRule}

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
      "reason": ${compactOutput ? '""' : '"深度剖析端侧推理优化，时效性新"'}
    }
  ]
}`;
}

export function buildScoringUserPrompt(items: FeedItem[]): string {
  const payload = items.map(toPromptFeedItem);
  return `请对以下 ${payload.length} 条候选内容逐一评估，并严格按指定 JSON 格式返回 results 数组（uid 必须与输入完全一致）：\n${JSON.stringify(payload, null, 2)}`;
}

export function buildScoringMessages(
  items: FeedItem[],
  profileText: string,
  now: number = Date.now(),
  compactOutput: boolean = true,
): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    { role: 'system', content: buildScoringSystemPrompt(profileText, now, compactOutput) },
    { role: 'user', content: buildScoringUserPrompt(items) },
  ];
}

// ---------- 账号画像总结 / 增量修订 Prompt ----------

export interface ProfileSummaryInput {
  collectionTitles: string[];
  voteTitles: string[];
  followees: Array<{ name: string; headline?: string }>;
  topAuthors?: string[];
}

export function buildProfileSummarySystemPrompt(): string {
  return `你是一名用户兴趣建模专家。请根据用户在知乎的收藏夹、点赞（赞同）记录与关注答主列表，提炼一份 300~500 字的《个人兴趣与偏好档案》。

档案必须包含以下三个小节：
1. 核心关注领域：列出 3~6 个高度聚焦的领域，并说明偏好深度（入门/进阶/硬核）。
2. 偏好的内容深度与表达风格：如偏好数据与原理、反感标题党、喜欢第一手实践等。
3. 明确反感的内容类型：从点赞/收藏中未出现或明显偏离的内容推断（如带货软文、情绪故事、过时教程等）。

要求：只输出档案正文，使用简洁中文，不要输出 Markdown 代码块标记或额外解释。`;
}

export function buildProfileSummaryUserPrompt(input: ProfileSummaryInput): string {
  const collections = input.collectionTitles.slice(0, 120);
  const votes = input.voteTitles.slice(0, 120);
  const followees = input.followees.slice(0, 80);
  return `【收藏夹内容标题（${collections.length} 条，权重最高）】
${collections.map((t, i) => `${i + 1}. ${t}`).join('\n') || '（无）'}

【近期赞同内容标题（${votes.length} 条）】
${votes.map((t, i) => `${i + 1}. ${t}`).join('\n') || '（无）'}

【关注的答主（${followees.length} 位）】
${followees.map((f) => `- ${f.name}${f.headline ? `：${f.headline}` : ''}`).join('\n') || '（无）'}

请生成《个人兴趣与偏好档案》。`;
}

export function buildProfileRevisionSystemPrompt(): string {
  return `你是一名用户兴趣建模专家。用户已有《个人兴趣与偏好档案》，现在积累了新的显式/隐式行为反馈（如赞同、收藏、展开长读、快速划走、拉黑作者、标记广告或误杀放行）。
请对现有档案做一次“增量修订”：保留仍然成立的偏好，只根据新反馈做必要的增删与微调，不要推翻重写，保持 300~500 字。

只输出修订后的档案正文，不要输出 Markdown 代码块标记或额外解释。`;
}

export function buildProfileRevisionUserPrompt(
  currentProfile: string,
  feedbackSummary: string,
): string {
  return `【当前档案】
${currentProfile || '（空）'}

【近期新反馈摘要】
${feedbackSummary || '（无具体反馈）'}

请输出修订后的《个人兴趣与偏好档案》。`;
}
