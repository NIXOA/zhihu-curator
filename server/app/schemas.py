from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field


class ScoreItemInput(BaseModel):
    uid: str
    title: str = ""
    excerpt: str = ""
    authorId: str = ""
    authorName: str = ""
    authorHeadline: str = ""
    createdTime: int = 0
    updatedTime: int = 0
    voteupCount: int = 0
    commentCount: int = 0
    hasNativeAiLabel: bool = False
    hasMarkdownLeak: bool = False


class ScoreRequest(BaseModel):
    deviceId: str = "default"
    pageContext: Literal["feed", "question", "search"] = "feed"
    items: list[ScoreItemInput] = Field(default_factory=list)


class ScoreResultItem(BaseModel):
    uid: str
    relevanceScore: float
    qualityScore: float
    aiSlopProb: float
    stealthAdProb: float
    isStealthAd: bool
    isAiGeneratedSlop: bool
    isOutdatedTutorial: bool
    isLowValueEmotion: bool
    tags: list[str] = Field(default_factory=list)
    reason: str = ""
    source: Literal["local_ml", "llm_fallback", "cache"] = "local_ml"


class ScoreResponse(BaseModel):
    results: list[ScoreResultItem]
    syncVersion: int
    latencyMs: int


class FeedbackAuthorPayload(BaseModel):
    authorId: str
    urlToken: str = ""
    name: str = ""
    headline: str = ""


class FeedbackItemPayload(BaseModel):
    uid: str
    url: str = ""
    title: str = ""
    excerpt: str = ""
    updatedTime: int = 0


class FeedbackRequest(BaseModel):
    deviceId: str = "default"
    action: Literal[
        "mark_ai",
        "unmark_ai",
        "ban_author",
        "unban_author",
        "whitelist_author",
        "mark_ad",
        "unfilter",
        "positive",
    ]
    item: FeedbackItemPayload | None = None
    author: FeedbackAuthorPayload | None = None
    rollbackStrike: bool = True


class FeedbackResponse(BaseModel):
    ok: bool = True
    syncVersion: int
    authorStrike: dict | None = None
    retrained: bool = False


class AiMarkedItemOut(BaseModel):
    uid: str
    url: str = ""
    title: str = ""
    authorId: str = ""
    authorName: str = ""
    authorUrlToken: str = ""
    source: Literal["manual", "local_ml", "llm", "native_label"] = "manual"
    markedAt: int
    updatedAt: int
    deletedAt: int | None = None


class AuthorProfileOut(BaseModel):
    authorId: str
    urlToken: str = ""
    name: str = ""
    headline: str = ""
    status: Literal["normal", "whitelist", "blacklist", "auto_banned", "auto_banned_ai"] = "normal"
    adStrikeCount: int = 0
    aiStrikeCount: int = 0
    createdAt: int = 0
    updatedAt: int = 0
    deletedAt: int | None = None


class SyncStateResponse(BaseModel):
    syncVersion: int
    aiMarked: list[AiMarkedItemOut]
    authors: list[AuthorProfileOut]


class ProfileSampleItem(BaseModel):
    title: str
    author: str = ""


class ProfileCollectionInput(BaseModel):
    title: str = ""
    items: list[ProfileSampleItem] = Field(default_factory=list)


class ProfileFolloweeInput(BaseModel):
    authorId: str
    urlToken: str = ""
    name: str = ""
    headline: str = ""


class ProfileSyncRequest(BaseModel):
    collections: list[ProfileCollectionInput] = Field(default_factory=list)
    votes: list[ProfileSampleItem] = Field(default_factory=list)
    followees: list[ProfileFolloweeInput] = Field(default_factory=list)


class ProfileSyncResponse(BaseModel):
    ok: bool = True
    centroidCount: int
    whitelistCount: int
    profileVersion: int
    syncVersion: int


class RetrainResponse(BaseModel):
    ok: bool = True
    aiSamples: int
    adSamples: int
    aiModelTrained: bool
    adModelTrained: bool
    durationMs: int


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    version: str = "2.0.0"
    embedderBackend: str
    modelsLoaded: bool
    syncVersion: int
    centroidCount: int
    aiModelTrained: bool
    adModelTrained: bool
    llmFallbackEnabled: bool
    llmBudgetRemaining: int
