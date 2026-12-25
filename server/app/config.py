from __future__ import annotations

import json
import os
import secrets
from dataclasses import dataclass
from pathlib import Path


@dataclass
class ServerConfig:
    data_dir: Path
    models_dir: Path
    db_path: Path
    token: str
    host: str = "0.0.0.0"
    port: int = 8765
    # Optional gray-zone LLM fallback
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    daily_llm_limit: int = 20
    auto_retrain_min_new: int = 10
    ai_ban_threshold: int = 2
    ad_ban_threshold: int = 2


def load_or_create_config(data_dir_override: str | Path | None = None) -> ServerConfig:
    data_dir = Path(
        data_dir_override
        or os.environ.get("CURATOR_DATA_DIR")
        or (Path.home() / ".zhihu-curator")
    ).expanduser()
    data_dir.mkdir(parents=True, exist_ok=True)

    models_dir = Path(
        os.environ.get("CURATOR_MODELS_DIR") or (data_dir / "models")
    ).expanduser()
    models_dir.mkdir(parents=True, exist_ok=True)

    cfg_file = data_dir / "config.json"
    stored: dict = {}
    if cfg_file.exists():
        try:
            stored = json.loads(cfg_file.read_text(encoding="utf-8"))
        except Exception:
            stored = {}

    token = os.environ.get("CURATOR_TOKEN") or stored.get("token")
    if not token:
        token = secrets.token_urlsafe(32)
        stored["token"] = token
        cfg_file.write_text(json.dumps(stored, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(cfg_file, 0o600)
        except OSError:
            pass

    return ServerConfig(
        data_dir=data_dir,
        models_dir=models_dir,
        db_path=data_dir / "curator.db",
        token=token,
        host=os.environ.get("CURATOR_HOST", stored.get("host", "0.0.0.0")),
        port=int(os.environ.get("CURATOR_PORT", stored.get("port", 8765))),
        llm_base_url=os.environ.get("CURATOR_LLM_BASE_URL", stored.get("llm_base_url", "")),
        llm_api_key=os.environ.get("CURATOR_LLM_API_KEY", stored.get("llm_api_key", "")),
        llm_model=os.environ.get("CURATOR_LLM_MODEL", stored.get("llm_model", "")),
        daily_llm_limit=int(os.environ.get("CURATOR_DAILY_LLM_LIMIT", stored.get("daily_llm_limit", 20))),
        auto_retrain_min_new=int(os.environ.get("CURATOR_RETRAIN_MIN_NEW", stored.get("auto_retrain_min_new", 10))),
        ai_ban_threshold=int(os.environ.get("CURATOR_AI_BAN_THRESHOLD", stored.get("ai_ban_threshold", 2))),
        ad_ban_threshold=int(os.environ.get("CURATOR_AD_BAN_THRESHOLD", stored.get("ad_ban_threshold", 2))),
    )
