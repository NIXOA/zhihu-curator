from __future__ import annotations

import time
from fastapi import APIRouter, Request

from ..ml.style_features import extract_style_features
from ..schemas import FeedbackRequest, FeedbackResponse, RetrainResponse
from ..state import AppRuntime

router = APIRouter()


def _maybe_record_sample(rt: AppRuntime, req: FeedbackRequest) -> bool:
    if not req.item or not (req.item.title or req.item.excerpt):
        return False

    label_ai: int | None = None
    label_ad: int | None = None
    label_interest: int | None = None

    if req.action == "mark_ai":
        label_ai = 1
    elif req.action in ("unmark_ai", "unfilter", "positive"):
        label_ai = 0
        if req.action in ("unfilter", "positive"):
            label_ad = 0
            label_interest = 1
    elif req.action == "mark_ad":
        label_ad = 1

    if label_ai is None and label_ad is None and label_interest is None:
        return False

    text = f"{req.item.title}\n{req.item.excerpt[:320]}"
    emb = rt.embedder.encode([text])[0]
    feats = extract_style_features(
        title=req.item.title,
        excerpt=req.item.excerpt,
        updated_time=req.item.updatedTime,
    )
    rt.db.add_feedback_sample(
        uid=req.item.uid,
        title=req.item.title,
        excerpt_text=req.item.excerpt[:400],
        style_features=feats,
        embedding=emb,
        label_ai=label_ai,
        label_ad=label_ad,
        label_interest=label_interest,
    )
    since = int(rt.db.get_meta("samples_since_retrain", "0") or "0")
    if since >= rt.config.auto_retrain_min_new:
        samples = rt.db.load_feedback_samples()
        rt.classifier.retrain(samples)
        rt.db.set_meta("samples_since_retrain", "0")
        return True
    return False


@router.post("/v1/feedback", response_model=FeedbackResponse)
def report_feedback(req: FeedbackRequest, request: Request) -> FeedbackResponse:
    rt: AppRuntime = request.app.state.runtime
    now_ms = int(time.time() * 1000)
    author_strike: dict | None = None

    if req.action == "mark_ai" and req.item:
        _, _, was_active = rt.db.upsert_ai_mark(
            uid=req.item.uid,
            url=req.item.url,
            title=req.item.title,
            author_id=req.author.authorId if req.author else "",
            author_name=req.author.name if req.author else "",
            author_url_token=req.author.urlToken if req.author else "",
            source="manual",
            device_id=req.deviceId,
            deleted_at=None,
            now_ms=now_ms,
        )
        if req.author and req.author.authorId and not was_active:
            author_row, _ = rt.db.upsert_author(
                author_id=req.author.authorId,
                url_token=req.author.urlToken,
                name=req.author.name,
                headline=req.author.headline,
                ai_delta=1,
                ai_threshold=rt.config.ai_ban_threshold,
                ad_threshold=rt.config.ad_ban_threshold,
                now_ms=now_ms,
            )
            author_strike = {
                "ad": author_row["ad_strike_count"],
                "ai": author_row["ai_strike_count"],
                "status": author_row["status"],
            }

    elif req.action == "unmark_ai" and req.item:
        existing = rt.db.get_ai_mark(req.item.uid)
        was_active = bool(existing and not existing.get("deleted_at"))
        rt.db.upsert_ai_mark(
            uid=req.item.uid,
            url=req.item.url,
            title=req.item.title,
            author_id=(req.author.authorId if req.author else (existing or {}).get("author_id", "")),
            author_name=(req.author.name if req.author else (existing or {}).get("author_name", "")),
            source="manual",
            device_id=req.deviceId,
            deleted_at=now_ms,
            now_ms=now_ms,
        )
        aid = (req.author.authorId if req.author else "") or (existing or {}).get("author_id", "")
        if was_active and req.rollbackStrike and aid:
            author_row, _ = rt.db.upsert_author(
                author_id=aid,
                ai_delta=-1,
                ai_threshold=rt.config.ai_ban_threshold,
                now_ms=now_ms,
            )
            author_strike = {
                "ad": author_row["ad_strike_count"],
                "ai": author_row["ai_strike_count"],
                "status": author_row["status"],
            }

    elif req.action == "ban_author" and req.author:
        author_row, _ = rt.db.upsert_author(
            author_id=req.author.authorId,
            url_token=req.author.urlToken,
            name=req.author.name,
            headline=req.author.headline,
            status="blacklist",
            deleted_at=None,
            now_ms=now_ms,
        )
        author_strike = {
            "ad": author_row["ad_strike_count"],
            "ai": author_row["ai_strike_count"],
            "status": author_row["status"],
        }

    elif req.action == "unban_author" and req.author:
        author_row, _ = rt.db.upsert_author(
            author_id=req.author.authorId,
            url_token=req.author.urlToken,
            name=req.author.name,
            status="normal",
            clear_strikes=True,
            deleted_at=now_ms,
            now_ms=now_ms,
        )
        author_strike = {
            "ad": author_row["ad_strike_count"],
            "ai": author_row["ai_strike_count"],
            "status": author_row["status"],
        }

    elif req.action == "whitelist_author" and req.author:
        author_row, _ = rt.db.upsert_author(
            author_id=req.author.authorId,
            url_token=req.author.urlToken,
            name=req.author.name,
            headline=req.author.headline,
            status="whitelist",
            deleted_at=None,
            now_ms=now_ms,
        )
        author_strike = {
            "ad": author_row["ad_strike_count"],
            "ai": author_row["ai_strike_count"],
            "status": author_row["status"],
        }

    elif req.action == "mark_ad" and req.author:
        author_row, _ = rt.db.upsert_author(
            author_id=req.author.authorId,
            url_token=req.author.urlToken,
            name=req.author.name,
            headline=req.author.headline,
            ad_delta=1,
            ad_threshold=rt.config.ad_ban_threshold,
            now_ms=now_ms,
        )
        author_strike = {
            "ad": author_row["ad_strike_count"],
            "ai": author_row["ai_strike_count"],
            "status": author_row["status"],
        }

    retrained = _maybe_record_sample(rt, req)
    return FeedbackResponse(
        ok=True,
        syncVersion=rt.db.get_sync_version(),
        authorStrike=author_strike,
        retrained=retrained,
    )


@router.post("/v1/retrain", response_model=RetrainResponse)
def trigger_retrain(request: Request) -> RetrainResponse:
    rt: AppRuntime = request.app.state.runtime
    samples = rt.db.load_feedback_samples()
    summary = rt.classifier.retrain(samples)
    rt.db.set_meta("samples_since_retrain", "0")
    return RetrainResponse(ok=True, **summary)
