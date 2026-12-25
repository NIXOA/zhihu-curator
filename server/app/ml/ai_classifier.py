from __future__ import annotations

import math
import time
from pathlib import Path
from typing import Any

import numpy as np


def _sigmoid(z: np.ndarray) -> np.ndarray:
    clipped = np.clip(z, -20.0, 20.0)
    return 1.0 / (1.0 + np.exp(-clipped))


class LinearHead:
    """L2-regularized binary logistic head (uses scikit-learn if available, else NumPy GD)."""

    def __init__(self) -> None:
        self.weights: np.ndarray | None = None
        self.bias: float = 0.0
        self.sample_count: int = 0

    @property
    def trained(self) -> bool:
        return self.weights is not None and self.sample_count >= 6

    def fit(self, X: np.ndarray, y: np.ndarray) -> bool:
        if X.shape[0] < 6:
            return False
        positives = int(np.sum(y == 1))
        negatives = int(np.sum(y == 0))
        if positives < 2 or negatives < 2:
            return False

        try:
            from sklearn.linear_model import LogisticRegression

            clf = LogisticRegression(C=1.0, max_iter=300, class_weight="balanced")
            clf.fit(X, y)
            self.weights = np.asarray(clf.coef_[0], dtype=np.float32)
            self.bias = float(clf.intercept_[0])
            self.sample_count = int(X.shape[0])
            return True
        except Exception:
            # Pure NumPy L2-regularized logistic regression fallback (<50ms for <=2000 samples)
            n, d = X.shape
            w = np.zeros(d, dtype=np.float32)
            b = 0.0
            # Class-balanced weights
            pos_w = n / (2.0 * positives)
            neg_w = n / (2.0 * negatives)
            sw = np.where(y == 1, pos_w, neg_w).astype(np.float32)
            lr = 0.25
            reg = 0.02
            for _ in range(180):
                logits = X @ w + b
                preds = _sigmoid(logits)
                err = (preds - y) * sw
                grad_w = (X.T @ err) / n + reg * w
                grad_b = float(np.mean(err))
                w -= lr * grad_w
                b -= lr * grad_b
            self.weights = w
            self.bias = b
            self.sample_count = int(n)
            return True

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        if self.weights is None:
            return np.full((X.shape[0],), 0.5, dtype=np.float32)
        logits = X @ self.weights + self.bias
        return _sigmoid(logits).astype(np.float32)


class PersonalIncrementalClassifier:
    """
    Combines 512-d embedding + 8-d stylistic features into two lightweight personal heads:
    - ai_head: predicts AI-generated slop probability
    - ad_head: predicts stealth ad probability
    Smoothly blends personal head output with zero-shot heuristic priors as labeled samples grow.
    """

    def __init__(self, weights_path: Path):
        self.weights_path = weights_path
        self.ai_head = LinearHead()
        self.ad_head = LinearHead()
        self._load()

    def _load(self) -> None:
        if not self.weights_path.exists():
            return
        try:
            data = np.load(self.weights_path)
            if "ai_w" in data and int(data["ai_n"]) >= 6:
                self.ai_head.weights = data["ai_w"].astype(np.float32)
                self.ai_head.bias = float(data["ai_b"])
                self.ai_head.sample_count = int(data["ai_n"])
            if "ad_w" in data and int(data["ad_n"]) >= 6:
                self.ad_head.weights = data["ad_w"].astype(np.float32)
                self.ad_head.bias = float(data["ad_b"])
                self.ad_head.sample_count = int(data["ad_n"])
        except Exception:
            pass

    def _save(self) -> None:
        payload: dict[str, Any] = {}
        if self.ai_head.trained and self.ai_head.weights is not None:
            payload["ai_w"] = self.ai_head.weights
            payload["ai_b"] = np.array(self.ai_head.bias, dtype=np.float32)
            payload["ai_n"] = np.array(self.ai_head.sample_count, dtype=np.int32)
        if self.ad_head.trained and self.ad_head.weights is not None:
            payload["ad_w"] = self.ad_head.weights
            payload["ad_b"] = np.array(self.ad_head.bias, dtype=np.float32)
            payload["ad_n"] = np.array(self.ad_head.sample_count, dtype=np.int32)
        if payload:
            self.weights_path.parent.mkdir(parents=True, exist_ok=True)
            np.savez(self.weights_path, **payload)

    @staticmethod
    def build_feature_matrix(embeddings: np.ndarray, style_features: list[list[float]]) -> np.ndarray:
        style_mat = np.asarray(style_features, dtype=np.float32)
        return np.concatenate([embeddings.astype(np.float32), style_mat], axis=1)

    def retrain(self, samples: list[dict[str, Any]]) -> dict[str, Any]:
        t0 = time.perf_counter()
        ai_rows = [s for s in samples if s.get("label_ai") in (0, 1)]
        ad_rows = [s for s in samples if s.get("label_ad") in (0, 1)]

        ai_trained = False
        if ai_rows:
            X_ai = self.build_feature_matrix(
                np.stack([r["embedding"] for r in ai_rows], axis=0),
                [r["style_features"] for r in ai_rows],
            )
            y_ai = np.array([int(r["label_ai"]) for r in ai_rows], dtype=np.int32)
            ai_trained = self.ai_head.fit(X_ai, y_ai)

        ad_trained = False
        if ad_rows:
            X_ad = self.build_feature_matrix(
                np.stack([r["embedding"] for r in ad_rows], axis=0),
                [r["style_features"] for r in ad_rows],
            )
            y_ad = np.array([int(r["label_ad"]) for r in ad_rows], dtype=np.int32)
            ad_trained = self.ad_head.fit(X_ad, y_ad)

        if ai_trained or ad_trained:
            self._save()

        duration_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "aiSamples": len(ai_rows),
            "adSamples": len(ad_rows),
            "aiModelTrained": self.ai_head.trained,
            "adModelTrained": self.ad_head.trained,
            "durationMs": duration_ms,
        }

    def predict(
        self,
        embeddings: np.ndarray,
        style_features: list[list[float]],
        priors: list[tuple[float, float]],
    ) -> list[tuple[float, float]]:
        if embeddings.shape[0] == 0:
            return []
        X = self.build_feature_matrix(embeddings, style_features)
        ai_probs = self.ai_head.predict_proba(X) if self.ai_head.trained else None
        ad_probs = self.ad_head.predict_proba(X) if self.ad_head.trained else None

        # Adaptive blend weight: grows from 0.40 at 6 samples up to 0.85 at 50+ samples
        ai_alpha = min(0.85, 0.35 + 0.50 * (self.ai_head.sample_count / 50.0)) if self.ai_head.trained else 0.0
        ad_alpha = min(0.85, 0.35 + 0.50 * (self.ad_head.sample_count / 50.0)) if self.ad_head.trained else 0.0

        results: list[tuple[float, float]] = []
        for idx, (prior_ai, prior_ad) in enumerate(priors):
            p_ai = (1.0 - ai_alpha) * prior_ai + ai_alpha * float(ai_probs[idx]) if ai_probs is not None else prior_ai
            p_ad = (1.0 - ad_alpha) * prior_ad + ad_alpha * float(ad_probs[idx]) if ad_probs is not None else prior_ad
            results.append((round(min(0.99, max(0.01, p_ai)), 4), round(min(0.99, max(0.01, p_ad)), 4)))
        return results
