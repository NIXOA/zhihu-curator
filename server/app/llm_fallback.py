from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

import httpx

from .config import ServerConfig
from .db import CuratorDB
from .schemas import ScoreItemInput


def _extract_json(text: str) -> str:
    s = (text or "").strip()
    m = re.search(r"```(?:json|JSON)?\s*([\s\S]*?)```", s)
    if m:
        s = m.group(1).strip()
    start = s.find("{")
    end = s.rfind("}")
    if start >= 0 and end > start:
        return s[start : end + 1]
    return s


class GrayZoneLlmFallback:
    """Optional cloud Flash API reviewer triggered ONLY for gray-zone samples (<=10%) within daily budget."""

    def __init__(self, config: ServerConfig, db: CuratorDB):
        self.config = config
        self.db = db

    @property
    def enabled(self) -> bool:
        return bool(self.config.llm_base_url and self.config.llm_model)

    def budget_remaining(self) -> int:
        if not self.enabled:
            return 0
        limit = self.config.daily_llm_limit
        if limit <= 0:
            return 9999
        used = self.db.get_daily_budget()["llm_calls"]
        return max(0, limit - used)

    async def review_gray_zone(self, items: list[ScoreItemInput]) -> dict[str, dict[str, Any]]:
        if not self.enabled or not items:
            return {}
        if self.budget_remaining() <= 0:
            return {}

        endpoint = self.config.llm_base_url.rstrip("/")
        if not endpoint.endswith("/chat/completions"):
            endpoint = f"{endpoint}/chat/completions"

        ym = datetime.now().strftime("%Y-%m")
        system_prompt = (
            f"你是知乎内容灰区复核引擎（当前时间 {ym}）。仅评估是否为隐性带货软广、过时教程或低质AI八股文。"
            "严格输出 JSON：{\"results\":[{\"uid\":\"...\",\"isStealthAd\":false,\"isAiGeneratedSlop\":false,"
            "\"isOutdatedTutorial\":false,\"qualityScore\":7.5,\"reason\":\"\"}]}，正常放行时 reason 留空。"
        )
        payload = [
            {
                "uid": it.uid,
                "title": it.title[:80],
                "excerpt": it.excerpt[:260],
                "author": f"{it.authorName}({it.authorHeadline[:30]})",
                "updated": datetime.fromtimestamp(it.updatedTime).strftime("%Y-%m") if it.updatedTime > 0 else "未知",
            }
            for it in items[:10]
        ]
        user_prompt = json.dumps(payload, ensure_ascii=False)
        headers = {"Content-Type": "application/json"}
        if self.config.llm_api_key:
            headers["Authorization"] = f"Bearer {self.config.llm_api_key}"

        try:
            async with httpx.AsyncClient(timeout=6.5) as client:
                resp = await client.post(
                    endpoint,
                    headers=headers,
                    json={
                        "model": self.config.llm_model,
                        "temperature": 0.1,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                )
            if resp.status_code != 200:
                return {}
            data = resp.json()
            content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            est_in = int((len(system_prompt) + len(user_prompt)) * 0.8)
            est_out = int(len(content) * 0.8)
            self.db.increment_daily_budget(calls=1, est_input_tokens=est_in, est_output_tokens=est_out)

            parsed = json.loads(_extract_json(content))
            rows = parsed.get("results", []) if isinstance(parsed, dict) else []
            out: dict[str, dict[str, Any]] = {}
            for r in rows:
                if isinstance(r, dict) and isinstance(r.get("uid"), str):
                    out[r["uid"]] = r
            return out
        except Exception:
            return {}
