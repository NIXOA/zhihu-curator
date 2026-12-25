from __future__ import annotations

from fastapi import APIRouter, Request

from ..schemas import HealthResponse
from ..state import AppRuntime

router = APIRouter()


@router.get("/v1/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    rt: AppRuntime = request.app.state.runtime
    return HealthResponse(
        status="ok",
        embedderBackend=rt.embedder.backend_name,
        modelsLoaded=True,
        syncVersion=rt.db.get_sync_version(),
        centroidCount=rt.interest_model.count,
        aiModelTrained=rt.classifier.ai_head.trained,
        adModelTrained=rt.classifier.ad_head.trained,
        llmFallbackEnabled=rt.llm_fallback.enabled,
        llmBudgetRemaining=rt.llm_fallback.budget_remaining(),
    )
