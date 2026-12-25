from app.ml.style_features import (
    detect_markdown_leak,
    extract_style_features,
    heuristic_priors,
    is_likely_outdated_tutorial,
)


def test_ai_slop_vs_human_concrete_experience():
    ai_text = (
        "### 核心原因分析\n"
        "值得注意的是，这是一个多维度的问题。首先，我们需要理解底层逻辑。\n"
        "其次，**随着科技的飞速发展**，这是一把双刃剑。\n"
        "最后，**总而言之**，综上所述，我们需要全面赋能。"
    )
    human_text = (
        "讲真，我去年在我们团队做端侧推理压测的时候踩过好几个坑。"
        "当时 Mac Mini 上跑量化模型延迟直接飙到 420ms，老板让我三天内优化到 100ms 以下。"
        "说实话一开始排查了半天发现是 tokenizer 没批处理，改完以后实测直接降到了 48ms。"
    )
    ai_feats = extract_style_features("如何看待端侧 AI？", ai_text)
    human_feats = extract_style_features("如何看待端侧 AI？", human_text)

    ai_prob, _ = heuristic_priors(ai_feats)
    human_prob, _ = heuristic_priors(human_feats)

    assert detect_markdown_leak(ai_text) is True
    assert detect_markdown_leak(human_text) is False
    assert ai_prob > 0.75
    assert human_prob < 0.25


def test_stealth_ad_prior_detection():
    ad_text = "这款笔记本性价比绝了，闭眼入！我已经把领券和某宝链接放评论区了，关注公众号回复干货免费领资料。"
    feats = extract_style_features("2026年笔记本怎么选购？", ad_text)
    _, ad_prob = heuristic_priors(feats, author_headline="数码好物推荐官｜商务合作 VX: abc")
    assert ad_prob > 0.72


def test_outdated_tutorial_vs_evergreen():
    now_s = 1798000000  # late 2026
    three_years_ago = now_s - 36 * 30 * 86400
    assert is_likely_outdated_tutorial("React 配置与部署教程", "安装依赖", three_years_ago, three_years_ago, now_sec=now_s) is True
    assert is_likely_outdated_tutorial("线性代数中特征值的几何意义", "向量空间变换原理", three_years_ago, three_years_ago, now_sec=now_s) is False
