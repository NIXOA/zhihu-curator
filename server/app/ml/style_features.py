from __future__ import annotations

import math
import re
import time

AI_CLICHE_PATTERNS = [
    r"总而言之",
    r"值得注意的是",
    r"综上所述",
    r"不可否认",
    r"归根结底",
    r"这是一把双刃剑",
    r"是一把双刃剑",
    r"从某种程度上来说",
    r"显而易见",
    r"需要指出的是",
    r"赋能",
    r"底层逻辑",
    r"多维度",
    r"全链路",
    r"总的来说",
    r"换句话说",
    r"与此同时",
    r"在这个背景下",
    r"随着科技的飞速发展",
]

AI_CLICHE_RE = re.compile("|".join(AI_CLICHE_PATTERNS))

BULLET_RE = re.compile(
    r"(?:^|\n)\s*(?:\d+[.、)）]|[一二三四五六七八九十]+[、.]|[-•*]\s+|首先[，,：:]|其次[，,：:]|再次[，,：:]|最后[，,：:])"
)

FIRST_PERSON_CONCRETE_RE = re.compile(
    r"我去年|我前几天|我司|我们团队|实测|踩过.{0,4}坑|亲身|老板|同事|面试|压测|延迟|报错|截图|吐槽|讲真|说实话|其实我|刚买|用了.{0,4}(?:个月|年|周)"
)

COMMERCE_CUE_RE = re.compile(
    r"评论区|置顶链接|公众号.{0,8}回复|私信|某宝|京东|淘宝|拼多多|性价比|闭眼入|领券|好物推荐|知学堂|免费领资料|扫码"
)

MARKDOWN_BOLD_RE = re.compile(r"\*\*[^*\n]{2,40}\*\*")
MARKDOWN_HEADING_RE = re.compile(r"(?:^|\n)\s*#{3,4}\s+[^\n]{2,50}")

SENTENCE_SPLIT_RE = re.compile(r"[。！？!?;\n]+")

STRONG_TIME_RE = re.compile(
    r"教程|安装|配置|部署|搭建|环境|报错|API|SDK|Python|React|Vue|Docker|Linux|Mac|Windows|AI|大模型|LLM|Cursor|插件|选购|推荐|值得买|避坑|攻略|排行榜|性价比|手机|笔记本|显卡|耳机|相机|考研|留学|政策|求职",
    re.IGNORECASE,
)

DOMAIN_TAGS: list[tuple[str, re.Pattern[str]]] = [
    ("AI", re.compile(r"\b(?:AI|LLM|GPT)\b|大模型|端侧|推理|神经网络|机器学习", re.IGNORECASE)),
    ("架构", re.compile(r"分布式|架构|微服务|高可用|系统设计|一致性|内核")),
    ("编程", re.compile(r"编程|React|Vue|Python|TypeScript|Docker|Linux|代码|算法|前端|后端|教程", re.IGNORECASE)),
    ("数学", re.compile(r"数学|线性代数|矩阵|微积分|概率|几何|数论")),
    ("数码", re.compile(r"数码|手机|笔记本|显卡|耳机|相机|键盘|选购")),
    ("经济", re.compile(r"经济|金融|投资|商业|市场|宏观")),
    ("人文", re.compile(r"历史|哲学|文学|心理学|社会学")),
]


def detect_markdown_leak(text: str) -> bool:
    if not text or len(text) < 30:
        return False
    cleaned = re.sub(r"```[\s\S]*?```", " ", text)
    bold_hits = len(MARKDOWN_BOLD_RE.findall(cleaned))
    heading_hits = len(MARKDOWN_HEADING_RE.findall(cleaned))
    return bold_hits >= 2 or heading_hits >= 2 or (bold_hits >= 1 and heading_hits >= 1)


def infer_tags(title: str, excerpt: str) -> list[str]:
    sample = f"{title}\n{excerpt[:350]}"
    tags: list[str] = []
    for name, pat in DOMAIN_TAGS:
        if pat.search(sample):
            tags.append(name)
            if len(tags) >= 2:
                break
    return tags


def extract_style_features(
    title: str,
    excerpt: str,
    updated_time: int = 0,
    has_markdown_leak: bool = False,
    now_sec: float | None = None,
) -> list[float]:
    """
    Extract 8 deterministic stylistic features (<1ms):
    0: bullet_density          (分点编号/首先其次密度)
    1: ai_cliche_density       (高频 AI 套话密度)
    2: markdown_leak           (未清理 Markdown 源码残留 0/1)
    3: sent_len_uniformity     (句长均匀度: 越接近 1 越像 AI 均质节奏)
    4: first_person_concrete   (真实人类第一人称具体经验/口语密度)
    5: para_symmetry           (段落字数对称度)
    6: commerce_cue_density    (引流/带货话术密度)
    7: age_months_norm         (内容更新月龄归一化 0~1)
    """
    text = (excerpt or "").strip()
    full = f"{title}\n{text}"
    char_len = max(len(text), 1)
    scale = max(char_len / 200.0, 1.0)

    bullets = len(BULLET_RE.findall(text))
    bullet_density = min(1.0, bullets / (2.5 * scale))

    cliches = len(AI_CLICHE_RE.findall(text))
    ai_cliche_density = min(1.0, cliches / (2.0 * scale))

    md_leak = 1.0 if (has_markdown_leak or detect_markdown_leak(text)) else 0.0

    sentences = [s.strip() for s in SENTENCE_SPLIT_RE.split(text) if len(s.strip()) >= 4]
    if len(sentences) >= 3:
        lens = [len(s) for s in sentences]
        mean_l = sum(lens) / len(lens)
        var_l = sum((x - mean_l) ** 2 for x in lens) / len(lens)
        cv = math.sqrt(var_l) / max(mean_l, 1.0)
        # 人类口语长短句交替通常 cv > 0.55，AI 模板句长均匀 cv 常 < 0.35
        sent_len_uniformity = max(0.0, min(1.0, 1.0 - cv / 0.85))
    else:
        sent_len_uniformity = 0.3

    concrete_hits = len(FIRST_PERSON_CONCRETE_RE.findall(full))
    first_person_concrete = min(1.0, concrete_hits / (2.0 * scale))

    paras = [p.strip() for p in text.split("\n") if len(p.strip()) >= 15]
    if len(paras) >= 3:
        plens = [len(p) for p in paras]
        pmean = sum(plens) / len(plens)
        pstd = math.sqrt(sum((x - pmean) ** 2 for x in plens) / len(plens))
        pcv = pstd / max(pmean, 1.0)
        para_symmetry = max(0.0, min(1.0, 1.0 - pcv / 0.75))
    else:
        para_symmetry = 0.25

    commerce_hits = len(COMMERCE_CUE_RE.findall(full))
    commerce_cue_density = min(1.0, commerce_hits / 2.0)

    now_s = now_sec if now_sec is not None else time.time()
    if updated_time and updated_time > 0:
        age_months = max(0.0, (now_s - updated_time) / (30.0 * 86400.0))
        age_norm = min(1.0, age_months / 36.0)
    else:
        age_norm = 0.0

    return [
        round(bullet_density, 4),
        round(ai_cliche_density, 4),
        md_leak,
        round(sent_len_uniformity, 4),
        round(first_person_concrete, 4),
        round(para_symmetry, 4),
        round(commerce_cue_density, 4),
        round(age_norm, 4),
    ]


def heuristic_priors(
    features: list[float],
    has_native_ai_label: bool = False,
    author_headline: str = "",
) -> tuple[float, float]:
    """Cold-start prior probabilities (ai_slop_prob, stealth_ad_prob) in [0, 1]."""
    bullet, cliche, md_leak, uniformity, concrete, symmetry, commerce, _ = features

    # AI slop logit
    ai_logit = (
        -1.95
        + 1.65 * bullet
        + 2.35 * cliche
        + 2.20 * md_leak
        + 0.75 * uniformity
        + 0.55 * symmetry
        - 1.80 * concrete
    )
    ai_prob = 1.0 / (1.0 + math.exp(-ai_logit))
    if has_native_ai_label:
        ai_prob = max(ai_prob, 0.92)

    # Stealth ad logit
    biz_headline = 1.0 if re.search(r"商务合作|接广|VX?[:：]|微信[:：]|公众号[:：]|好物推荐官", author_headline or "", re.I) else 0.0
    ad_logit = -2.35 + 2.85 * commerce + 1.15 * biz_headline - 0.65 * concrete
    ad_prob = 1.0 / (1.0 + math.exp(-ad_logit))

    return round(min(0.99, max(0.01, ai_prob)), 4), round(min(0.99, max(0.01, ad_prob)), 4)


def is_likely_outdated_tutorial(
    title: str,
    excerpt: str,
    created_time: int,
    updated_time: int,
    now_sec: float | None = None,
    threshold_months: float = 24.0,
) -> bool:
    if not STRONG_TIME_RE.search(f"{title}\n{excerpt[:200]}"):
        return False
    now_s = now_sec if now_sec is not None else time.time()
    ref_time = updated_time or created_time
    if not ref_time or ref_time <= 0:
        return False
    age_months = (now_s - ref_time) / (30.0 * 86400.0)
    return age_months > threshold_months
