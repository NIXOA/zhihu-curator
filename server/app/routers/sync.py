from __future__ import annotations

import time
import numpy as np
from fastapi import APIRouter, Query, Request

from ..schemas import (
    AiMarkedItemOut,
    AuthorProfileOut,
    ProfileSyncRequest,
    ProfileSyncResponse,
    SyncStateResponse,
)
from ..state import AppRuntime

router = APIRouter()


@router.get("/v1/sync/state", response_model=SyncStateResponse)
def get_sync_state(
    request: Request,
    since: int = Query(default=0, ge=0),
) -> SyncStateResponse:
    rt: AppRuntime = request.app.state.runtime
    ai_rows = rt.db.list_ai_marks_since(since)
    author_rows = rt.db.list_authors_since(since)

    ai_out = [
        AiMarkedItemOut(
            uid=r["uid"],
            url=r["url"],
            title=r["title"],
            authorId=r["author_id"],
            authorName=r["author_name"],
            authorUrlToken=r["author_url_token"],
            source=r["source"],
            markedAt=r["marked_at"],
            updatedAt=r["updated_at"],
            deletedAt=r["deleted_at"],
        )
        for r in ai_rows
    ]
    authors_out = [
        AuthorProfileOut(
            authorId=r["author_id"],
            urlToken=r["url_token"],
            name=r["name"],
            headline=r["headline"],
            status=r["status"],
            adStrikeCount=r["ad_strike_count"],
            aiStrikeCount=r["ai_strike_count"],
            createdAt=r["created_at"],
            updatedAt=r["updated_at"],
            deletedAt=r["deleted_at"],
        )
        for r in author_rows
    ]
    return SyncStateResponse(
        syncVersion=rt.db.get_sync_version(),
        aiMarked=ai_out,
        authors=authors_out,
    )


@router.post("/v1/profile/sync", response_model=ProfileSyncResponse)
def sync_account_profile(req: ProfileSyncRequest, request: Request) -> ProfileSyncResponse:
    rt: AppRuntime = request.app.state.runtime
    now_ms = int(time.time() * 1000)

    texts: list[str] = []
    weights: list[float] = []

    for col in req.collections:
        prefix = f"{col.title} " if col.title else ""
        for item in col.items:
            if item.title.strip():
                texts.append(f"{prefix}{item.title}".strip())
                weights.append(1.0)

    for vote in req.votes:
        if vote.title.strip():
            texts.append(vote.title.strip())
            weights.append(0.6)

    cur_ver = int(rt.db.get_meta("profile_version", "0") or "0") + 1
    centroid_count = 0
    if texts:
        embs = rt.embedder.encode(texts)
        centroids = rt.interest_model.fit(embs, np.array(weights, dtype=np.float32))
        rt.db.replace_interest_centroids(cur_ver, centroids)
        centroid_count = len(centroids)

    whitelist_count = 0
    for f in req.followees:
        if not f.authorId:
            continue
        existing = rt.db.get_author(f.authorId)
        if existing and existing["status"] == "blacklist":
            continue
        rt.db.upsert_author(
            author_id=f.authorId,
            url_token=f.urlToken,
            name=f.name,
            headline=f.headline,
            status="whitelist",
            deleted_at=None,
            now_ms=now_ms,
        )
        whitelist_count += 1

    return ProfileSyncResponse(
        ok=True,
        centroidCount=centroid_count,
        whitelistCount=whitelist_count,
        profileVersion=cur_ver,
        syncVersion=rt.db.get_sync_version(),
    )
