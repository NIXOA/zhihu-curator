from __future__ import annotations

import math
import time

from fastapi import APIRouter, Request

from ..ml.style_features import (
    extract_style_features,
    heuristic_priors,
    infer_tags,
    is_likely_outdated_tutorial,
)
from ..schemas import ScoreItemInput, ScoreRequest, ScoreResponse, ScoreResultItem
from ..state import AppRuntime

router = APIRouter()

AI_THRESHOLD = 0.72
AD_THRESHOLD = 0.72


def _estimate_quality(item: ScoreItemInput, features: list[float], ai_prob: float, ad_prob: float) -> float:
    votes = max(0, item.voteupCount)
    comments = max(0, item.commentCount)
    concrete = features[4]
    base = 5.8
    base += min(1.8, math.log10(votes + 1) * 0.65)
    base += min(0.8, math.log10(comments + 1) * 0.4)
    base += 1.4 * concrete
    base -= 2.8 * ai_prob
    base -= 2.5 * ad_prob
    return round(min(10.0, max(0.5, base)), 2)


@router.post("/v1/score", response_model=ScoreResponse)
async def score_batch(req: ScoreRequest, request: Request) -> ScoreResponse:
    t0 = time.perf_counter()
    rt: AppRuntime = request.app.state.runtime
    items = req.items
    if not items:
        return ScoreResponse(results=[], syncVersion=rt.db.get_sync_version(), latencyMs=0)

    model_ver = f"{rt.embedder.backend_name}:{rt.db.get_meta('profile_version', '0')}:{rt.classifier.ai_head.sample_count}:{rt.classifier.ad_head.sample_count}"
    results_map: dict[str, ScoreResultItem] = {}
    pending_items: list[ScoreItemInput] = []

    for it in items:
        cache_key = f"{it.uid}_{it.updatedTime}_{model_ver}"
        cached = rt.db.get_cached_score(cache_key)
        if cached:
            cached["source"] = "cache"
            results_map[it.uid] = ScoreResultItem(**cached)
        else:
            pending_items.append(it)

    if pending_items:
        now_s = time.time()
        texts = [f"{it.title}\n{it.excerpt[:320]}" for it in pending_items]
        embeddings = rt.embedder.encode(texts)
        relevance_scores = rt.interest_model.score_batch(embeddings)

        style_list: list[list[float]] = []
        priors: list[tuple[float, float]] = []
        for it in pending_items:
            feats = extract_style_features(
                title=it.title,
                excerpt=it.excerpt,
                updated_time=it.updatedTime,
                has_markdown_leak=it.hasMarkdownLeak,
                now_sec=now_s,
            )
            style_list.append(feats)
            priors.append(
                heuristic_priors(
                    feats,
                    has_native_ai_label=it.hasNativeAiLabel,
                    author_headline=it.authorHeadline,
                )
            )

        probs = rt.classifier.predict(embeddings, style_list, priors)

        # Identify gray-zone items for optional LLM fallback
        gray_items: list[ScoreItemInput] = []
        for idx, it in enumerate(pending_items):
            p_ai, p_ad = probs[idx]
            in_gray = (0.40 <= p_ai <= 0.70) or (0.40 <= p_ad <= 0.70)
            if in_gray and rt.llm_fallback.enabled and rt.llm_fallback.budget_remaining() > 0:
                gray_items.append(it)

        llm_overrides = await rt.llm_fallback.review_gray_zone(gray_items) if gray_items else {}

        for idx, it in enumerate(pending_items):
            p_ai, p_ad = probs[idx]
            feats = style_list[idx]
            rel = relevance_scores[idx]
            qual = _estimate_quality(it, feats, p_ai, p_ad)
            outdated = is_likely_outdated_tutorial(
                it.title, it.excerpt, it.createdTime, it.updatedTime, now_sec=now_s
            )
            is_ai = p_ai >= AI_THRESHOLD or it.hasNativeAiLabel
            is_ad = p_ad >= AD_THRESHOLD
            source = "local_ml"
            reason = ""

            if it.uid in llm_overrides:
                ov = llm_overrides[it.uid]
                source = "llm_fallback"
                is_ai = bool(ov.get("isAiGeneratedSlop", is_ai))
                is_ad = bool(ov.get("isStealthAd", is_ad))
                outdated = bool(ov.get("isOutdatedTutorial", outdated))
                if isinstance(ov.get("qualityScore"), (int, float)):
                    qual = round(float(ov["qualityScore"]), 2)
                reason = str(ov.get("reason") or "")
                if is_ai:
                    p_ai = max(p_ai, 0.85)
                if is_ad:
                    p_ad = max(p_ad, 0.85)

            if not reason:
                if is_ad:
                    reason = f"本机判别疑似隐性推广 ({int(p_ad * 100)}%)"
                elif is_ai:
                    reason = f"本机判别疑似 AI 生成 ({int(p_ai * 100)}%)"
                elif outdated:
                    reason = "强时效内容已过时"

            tags = infer_tags(it.title, it.excerpt)
            res_item = ScoreResultItem(
                uid=it.uid,
                relevanceScore=rel,
                qualityScore=qual,
                aiSlopProb=p_ai,
                stealthAdProb=p_ad,
                isStealthAd=is_ad,
                isAiGeneratedSlop=is_ai,
                isOutdatedTutorial=outdated,
                isLowValueEmotion=False,
                tags=tags,
                reason=reason,
                source=source,  # type: ignore[arg-type]
            )
            results_map[it.uid] = res_item
            cache_key = f"{it.uid}_{it.updatedTime}_{model_ver}"
            rt.db.put_cached_score(cache_key, res_item.model_dump())

    ordered = [results_map[it.uid] for it in items if it.uid in results_map]
    latency_ms = int((time.perf_counter() - t0) * 1000)
    return ScoreResponse(results=ordered, syncVersion=rt.db.get_sync_version(), latencyMs=latency_ms)
