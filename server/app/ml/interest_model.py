from __future__ import annotations

import numpy as np


def _normalize_rows(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms = np.maximum(norms, 1e-8)
    return mat / norms


def _kmeans_numpy(
    vectors: np.ndarray,
    weights: np.ndarray,
    k: int,
    max_iter: int = 25,
    seed: int = 42,
) -> tuple[np.ndarray, np.ndarray]:
    """Lightweight deterministic K-Means++ on unit sphere using pure NumPy."""
    n, d = vectors.shape
    k = max(1, min(k, n))
    rng = np.random.default_rng(seed)

    # K-Means++ initialization
    centers = np.zeros((k, d), dtype=np.float32)
    first_idx = int(np.argmax(weights))
    centers[0] = vectors[first_idx]
    for c_idx in range(1, k):
        sims = vectors @ centers[:c_idx].T
        max_sim = np.max(sims, axis=1)
        dists = np.maximum(0.0, 1.0 - max_sim) * weights
        total = float(np.sum(dists))
        if total <= 1e-8:
            chosen = int(rng.integers(0, n))
        else:
            probs = dists / total
            chosen = int(rng.choice(n, p=probs))
        centers[c_idx] = vectors[chosen]

    labels = np.zeros(n, dtype=np.int32)
    for _ in range(max_iter):
        sims = vectors @ centers.T
        new_labels = np.argmax(sims, axis=1).astype(np.int32)
        if np.array_equal(new_labels, labels) and _ > 0:
            break
        labels = new_labels
        for j in range(k):
            mask = labels == j
            if np.any(mask):
                w = weights[mask, None]
                centroid = np.sum(vectors[mask] * w, axis=0)
                norm = float(np.linalg.norm(centroid))
                if norm > 1e-8:
                    centers[j] = centroid / norm

    cluster_weights = np.zeros(k, dtype=np.float32)
    total_w = float(np.sum(weights)) or 1.0
    for j in range(k):
        mask = labels == j
        cluster_weights[j] = float(np.sum(weights[mask])) / total_w if np.any(mask) else 0.0
    return _normalize_rows(centers), cluster_weights


class MultiCenterInterestModel:
    """
    Multi-center user interest model:
    Clusters collection (w=1.0) & upvote (w=0.6) embeddings into K=6..10 prototype centroids
    so multi-domain interests (e.g. coding + history + finance) never average out into noise.
    """

    def __init__(self, tau_min: float = 0.25, tau_max: float = 0.78):
        self.tau_min = tau_min
        self.tau_max = tau_max
        self.centroids: np.ndarray = np.zeros((0, 512), dtype=np.float32)
        self.weights: np.ndarray = np.zeros((0,), dtype=np.float32)

    @property
    def count(self) -> int:
        return int(self.centroids.shape[0])

    def load_from_records(self, records: list[dict]) -> None:
        if not records:
            self.centroids = np.zeros((0, 512), dtype=np.float32)
            self.weights = np.zeros((0,), dtype=np.float32)
            return
        vecs = np.stack([np.asarray(r["centroid"], dtype=np.float32) for r in records], axis=0)
        ws = np.array([float(r.get("weight", 1.0)) for r in records], dtype=np.float32)
        self.centroids = _normalize_rows(vecs)
        self.weights = ws

    def fit(
        self,
        embeddings: np.ndarray,
        sample_weights: np.ndarray,
        max_clusters: int = 8,
    ) -> list[tuple[np.ndarray, float, list[str]]]:
        n = embeddings.shape[0]
        if n == 0:
            self.centroids = np.zeros((0, 512), dtype=np.float32)
            self.weights = np.zeros((0,), dtype=np.float32)
            return []

        vecs = _normalize_rows(np.asarray(embeddings, dtype=np.float32))
        ws = np.asarray(sample_weights, dtype=np.float32)
        k = max(1, min(max_clusters, max(1, n // 4)))
        if n >= 6 and k < 3:
            k = min(3, n)

        centers, c_weights = _kmeans_numpy(vecs, ws, k=k)
        self.centroids = centers
        self.weights = c_weights
        return [(centers[i], float(c_weights[i]), []) for i in range(centers.shape[0])]

    def score_batch(self, embeddings: np.ndarray) -> list[float]:
        n = embeddings.shape[0]
        if n == 0:
            return []
        if self.count == 0:
            return [6.0] * n
        vecs = _normalize_rows(np.asarray(embeddings, dtype=np.float32))
        # Cosine similarity against every cluster center; take max across user's interest clusters
        sims = vecs @ self.centroids.T
        max_sims = np.max(sims, axis=1)
        span = max(self.tau_max - self.tau_min, 1e-4)
        scaled = np.clip((max_sims - self.tau_min) / span, 0.0, 1.0) * 10.0
        return [round(float(s), 2) for s in scaled]
