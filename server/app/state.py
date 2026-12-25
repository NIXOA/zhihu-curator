from __future__ import annotations

from dataclasses import dataclass

from .config import ServerConfig
from .db import CuratorDB
from .llm_fallback import GrayZoneLlmFallback
from .ml.ai_classifier import PersonalIncrementalClassifier
from .ml.embedder import HashFallbackEmbedder, OnnxBgeEmbedder, create_embedder
from .ml.interest_model import MultiCenterInterestModel


@dataclass
class AppRuntime:
    config: ServerConfig
    db: CuratorDB
    embedder: OnnxBgeEmbedder | HashFallbackEmbedder
    interest_model: MultiCenterInterestModel
    classifier: PersonalIncrementalClassifier
    llm_fallback: GrayZoneLlmFallback


def build_runtime(config: ServerConfig) -> AppRuntime:
    db = CuratorDB(config.db_path)
    embedder = create_embedder(config.models_dir)
    interest_model = MultiCenterInterestModel()
    interest_model.load_from_records(db.load_interest_centroids())
    classifier = PersonalIncrementalClassifier(config.data_dir / "classifiers.npz")
    llm_fallback = GrayZoneLlmFallback(config, db)
    return AppRuntime(
        config=config,
        db=db,
        embedder=embedder,
        interest_model=interest_model,
        classifier=classifier,
        llm_fallback=llm_fallback,
    )
