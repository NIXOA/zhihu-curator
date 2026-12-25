from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np


def _now_ms() -> int:
    return int(time.time() * 1000)


def _today_str() -> str:
    return datetime.now().strftime("%Y-%m-%d")


class CuratorDB:
    """Thread-safe SQLite (WAL) store for multi-device sync, feedback samples & caches."""

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self._lock = threading.RLock()
        self.conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self.conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS sync_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS ai_marked_items (
                    uid TEXT PRIMARY KEY,
                    url TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    author_id TEXT NOT NULL DEFAULT '',
                    author_name TEXT NOT NULL DEFAULT '',
                    author_url_token TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT 'manual',
                    marked_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted_at INTEGER,
                    device_id TEXT NOT NULL DEFAULT '',
                    sync_version INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_ai_marked_sync ON ai_marked_items(sync_version);

                CREATE TABLE IF NOT EXISTS author_profiles (
                    author_id TEXT PRIMARY KEY,
                    url_token TEXT NOT NULL DEFAULT '',
                    name TEXT NOT NULL DEFAULT '',
                    headline TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'normal',
                    ad_strike_count INTEGER NOT NULL DEFAULT 0,
                    ai_strike_count INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted_at INTEGER,
                    sync_version INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_author_sync ON author_profiles(sync_version);

                CREATE TABLE IF NOT EXISTS feedback_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    uid TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    excerpt_text TEXT NOT NULL DEFAULT '',
                    style_features_json TEXT NOT NULL,
                    embedding_blob BLOB NOT NULL,
                    label_ai INTEGER,
                    label_ad INTEGER,
                    label_interest INTEGER,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback_samples(created_at);

                CREATE TABLE IF NOT EXISTS interest_centroids (
                    cluster_id INTEGER PRIMARY KEY,
                    profile_version INTEGER NOT NULL,
                    weight REAL NOT NULL,
                    centroid_blob BLOB NOT NULL,
                    top_keywords_json TEXT NOT NULL DEFAULT '[]'
                );

                CREATE TABLE IF NOT EXISTS score_cache (
                    cache_key TEXT PRIMARY KEY,
                    result_json TEXT NOT NULL,
                    cached_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_cache_at ON score_cache(cached_at);

                CREATE TABLE IF NOT EXISTS daily_budget (
                    date_str TEXT PRIMARY KEY,
                    llm_calls INTEGER NOT NULL DEFAULT 0,
                    est_input_tokens INTEGER NOT NULL DEFAULT 0,
                    est_output_tokens INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            cur.execute(
                "INSERT OR IGNORE INTO sync_meta(key, value) VALUES ('sync_version', '0')"
            )
            cur.execute(
                "INSERT OR IGNORE INTO sync_meta(key, value) VALUES ('profile_version', '0')"
            )
            cur.execute(
                "INSERT OR IGNORE INTO sync_meta(key, value) VALUES ('samples_since_retrain', '0')"
            )
            self.conn.commit()

    def close(self) -> None:
        with self._lock:
            self.conn.close()

    def get_meta(self, key: str, default: str = "") -> str:
        with self._lock:
            row = self.conn.execute("SELECT value FROM sync_meta WHERE key = ?", (key,)).fetchone()
            return str(row["value"]) if row else default

    def set_meta(self, key: str, value: str) -> None:
        with self._lock:
            self.conn.execute(
                "INSERT INTO sync_meta(key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, str(value)),
            )
            self.conn.commit()

    def get_sync_version(self) -> int:
        return int(self.get_meta("sync_version", "0") or "0")

    def _bump_sync_version(self) -> int:
        v = self.get_sync_version() + 1
        self.conn.execute(
            "INSERT INTO sync_meta(key, value) VALUES ('sync_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (str(v),),
        )
        return v

    # ---- AI marked items ----

    def upsert_ai_mark(
        self,
        uid: str,
        url: str = "",
        title: str = "",
        author_id: str = "",
        author_name: str = "",
        author_url_token: str = "",
        source: str = "manual",
        device_id: str = "",
        deleted_at: int | None = None,
        now_ms: int | None = None,
    ) -> tuple[dict[str, Any], int, bool]:
        """Returns (record_dict, new_sync_version, was_already_active)."""
        ts = now_ms or _now_ms()
        with self._lock:
            existing = self.conn.execute(
                "SELECT * FROM ai_marked_items WHERE uid = ?", (uid,)
            ).fetchone()
            was_active = bool(existing and not existing["deleted_at"])
            ver = self._bump_sync_version()
            marked_at = existing["marked_at"] if (existing and deleted_at is not None) else ts
            self.conn.execute(
                """
                INSERT INTO ai_marked_items(
                    uid, url, title, author_id, author_name, author_url_token,
                    source, marked_at, updated_at, deleted_at, device_id, sync_version
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(uid) DO UPDATE SET
                    url = CASE WHEN excluded.url != '' THEN excluded.url ELSE ai_marked_items.url END,
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE ai_marked_items.title END,
                    author_id = CASE WHEN excluded.author_id != '' THEN excluded.author_id ELSE ai_marked_items.author_id END,
                    author_name = CASE WHEN excluded.author_name != '' THEN excluded.author_name ELSE ai_marked_items.author_name END,
                    author_url_token = CASE WHEN excluded.author_url_token != '' THEN excluded.author_url_token ELSE ai_marked_items.author_url_token END,
                    source = excluded.source,
                    marked_at = excluded.marked_at,
                    updated_at = excluded.updated_at,
                    deleted_at = excluded.deleted_at,
                    device_id = excluded.device_id,
                    sync_version = excluded.sync_version
                """,
                (
                    uid,
                    url,
                    title,
                    author_id,
                    author_name,
                    author_url_token,
                    source,
                    marked_at,
                    ts,
                    deleted_at,
                    device_id,
                    ver,
                ),
            )
            self.conn.commit()
            row = self.conn.execute("SELECT * FROM ai_marked_items WHERE uid = ?", (uid,)).fetchone()
            return dict(row), ver, was_active

    def get_ai_mark(self, uid: str) -> dict[str, Any] | None:
        with self._lock:
            row = self.conn.execute("SELECT * FROM ai_marked_items WHERE uid = ?", (uid,)).fetchone()
            return dict(row) if row else None

    def list_ai_marks_since(self, since_version: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM ai_marked_items WHERE sync_version > ? ORDER BY sync_version ASC",
                (since_version,),
            ).fetchall()
            return [dict(r) for r in rows]

    # ---- Author profiles ----

    def get_author(self, author_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM author_profiles WHERE author_id = ?", (author_id,)
            ).fetchone()
            return dict(row) if row else None

    def upsert_author(
        self,
        author_id: str,
        url_token: str = "",
        name: str = "",
        headline: str = "",
        status: str | None = None,
        ad_delta: int = 0,
        ai_delta: int = 0,
        ad_threshold: int = 2,
        ai_threshold: int = 2,
        clear_strikes: bool = False,
        deleted_at: int | None = None,
        now_ms: int | None = None,
    ) -> tuple[dict[str, Any], int]:
        ts = now_ms or _now_ms()
        with self._lock:
            existing = self.conn.execute(
                "SELECT * FROM author_profiles WHERE author_id = ?", (author_id,)
            ).fetchone()
            cur_status = existing["status"] if existing else "normal"
            cur_ad = int(existing["ad_strike_count"]) if existing else 0
            cur_ai = int(existing["ai_strike_count"]) if existing else 0
            created_at = int(existing["created_at"]) if existing else ts

            if clear_strikes:
                next_ad = 0
                next_ai = 0
            else:
                next_ad = max(0, cur_ad + ad_delta)
                next_ai = max(0, cur_ai + ai_delta)

            next_status = status if status is not None else cur_status
            protected = cur_status in ("whitelist", "blacklist")
            if status is None:
                if not protected and ad_delta > 0 and next_ad >= ad_threshold:
                    next_status = "auto_banned"
                elif not protected and cur_status != "auto_banned" and ai_delta > 0 and next_ai >= ai_threshold:
                    next_status = "auto_banned_ai"
                elif cur_status == "auto_banned_ai" and ai_delta < 0 and next_ai < ai_threshold:
                    next_status = "normal"

            ver = self._bump_sync_version()
            self.conn.execute(
                """
                INSERT INTO author_profiles(
                    author_id, url_token, name, headline, status,
                    ad_strike_count, ai_strike_count, created_at, updated_at, deleted_at, sync_version
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(author_id) DO UPDATE SET
                    url_token = CASE WHEN excluded.url_token != '' THEN excluded.url_token ELSE author_profiles.url_token END,
                    name = CASE WHEN excluded.name != '' THEN excluded.name ELSE author_profiles.name END,
                    headline = CASE WHEN excluded.headline != '' THEN excluded.headline ELSE author_profiles.headline END,
                    status = excluded.status,
                    ad_strike_count = excluded.ad_strike_count,
                    ai_strike_count = excluded.ai_strike_count,
                    updated_at = excluded.updated_at,
                    deleted_at = excluded.deleted_at,
                    sync_version = excluded.sync_version
                """,
                (
                    author_id,
                    url_token,
                    name,
                    headline,
                    next_status,
                    next_ad,
                    next_ai,
                    created_at,
                    ts,
                    deleted_at,
                    ver,
                ),
            )
            self.conn.commit()
            row = self.conn.execute(
                "SELECT * FROM author_profiles WHERE author_id = ?", (author_id,)
            ).fetchone()
            return dict(row), ver

    def list_authors_since(self, since_version: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM author_profiles WHERE sync_version > ? ORDER BY sync_version ASC",
                (since_version,),
            ).fetchall()
            return [dict(r) for r in rows]

    # ---- Feedback samples for incremental learning ----

    def add_feedback_sample(
        self,
        uid: str,
        title: str,
        excerpt_text: str,
        style_features: list[float],
        embedding: np.ndarray,
        label_ai: int | None = None,
        label_ad: int | None = None,
        label_interest: int | None = None,
        now_ms: int | None = None,
    ) -> int:
        ts = now_ms or _now_ms()
        emb_bytes = np.asarray(embedding, dtype=np.float32).tobytes()
        with self._lock:
            cur = self.conn.execute(
                """
                INSERT INTO feedback_samples(
                    uid, title, excerpt_text, style_features_json, embedding_blob,
                    label_ai, label_ad, label_interest, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    uid,
                    title,
                    excerpt_text,
                    json.dumps(style_features),
                    emb_bytes,
                    label_ai,
                    label_ad,
                    label_interest,
                    ts,
                ),
            )
            count_since = int(self.get_meta("samples_since_retrain", "0") or "0") + 1
            self.conn.execute(
                "INSERT INTO sync_meta(key, value) VALUES ('samples_since_retrain', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(count_since),),
            )
            self.conn.commit()
            return int(cur.lastrowid)

    def load_feedback_samples(self, limit: int = 2000) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM feedback_samples ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                out.append(
                    {
                        "id": r["id"],
                        "uid": r["uid"],
                        "style_features": json.loads(r["style_features_json"]),
                        "embedding": np.frombuffer(r["embedding_blob"], dtype=np.float32).copy(),
                        "label_ai": r["label_ai"],
                        "label_ad": r["label_ad"],
                        "label_interest": r["label_interest"],
                    }
                )
            return out

    # ---- Interest centroids ----

    def replace_interest_centroids(
        self,
        profile_version: int,
        centroids: list[tuple[np.ndarray, float, list[str]]],
    ) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM interest_centroids")
            for idx, (vec, weight, keywords) in enumerate(centroids):
                self.conn.execute(
                    """
                    INSERT INTO interest_centroids(cluster_id, profile_version, weight, centroid_blob, top_keywords_json)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        idx,
                        profile_version,
                        float(weight),
                        np.asarray(vec, dtype=np.float32).tobytes(),
                        json.dumps(keywords, ensure_ascii=False),
                    ),
                )
            self.conn.execute(
                "INSERT INTO sync_meta(key, value) VALUES ('profile_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(profile_version),),
            )
            self.conn.commit()

    def load_interest_centroids(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM interest_centroids ORDER BY cluster_id ASC"
            ).fetchall()
            out = []
            for r in rows:
                out.append(
                    {
                        "cluster_id": r["cluster_id"],
                        "profile_version": r["profile_version"],
                        "weight": float(r["weight"]),
                        "centroid": np.frombuffer(r["centroid_blob"], dtype=np.float32).copy(),
                        "keywords": json.loads(r["top_keywords_json"]),
                    }
                )
            return out

    # ---- Score cache ----

    def get_cached_score(self, cache_key: str, ttl_ms: int = 14 * 86400 * 1000) -> dict[str, Any] | None:
        cutoff = _now_ms() - ttl_ms
        with self._lock:
            row = self.conn.execute(
                "SELECT result_json, cached_at FROM score_cache WHERE cache_key = ?",
                (cache_key,),
            ).fetchone()
            if not row or int(row["cached_at"]) < cutoff:
                return None
            return json.loads(row["result_json"])

    def put_cached_score(self, cache_key: str, result: dict[str, Any]) -> None:
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO score_cache(cache_key, result_json, cached_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    result_json = excluded.result_json,
                    cached_at = excluded.cached_at
                """,
                (cache_key, json.dumps(result, ensure_ascii=False), _now_ms()),
            )
            self.conn.commit()

    # ---- Daily budget ----

    def get_daily_budget(self, date_str: str | None = None) -> dict[str, int]:
        d = date_str or _today_str()
        with self._lock:
            row = self.conn.execute(
                "SELECT llm_calls, est_input_tokens, est_output_tokens FROM daily_budget WHERE date_str = ?",
                (d,),
            ).fetchone()
            if not row:
                return {"llm_calls": 0, "est_input_tokens": 0, "est_output_tokens": 0}
            return {
                "llm_calls": int(row["llm_calls"]),
                "est_input_tokens": int(row["est_input_tokens"]),
                "est_output_tokens": int(row["est_output_tokens"]),
            }

    def increment_daily_budget(
        self,
        calls: int = 1,
        est_input_tokens: int = 0,
        est_output_tokens: int = 0,
        date_str: str | None = None,
    ) -> dict[str, int]:
        d = date_str or _today_str()
        with self._lock:
            self.conn.execute(
                """
                INSERT INTO daily_budget(date_str, llm_calls, est_input_tokens, est_output_tokens)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(date_str) DO UPDATE SET
                    llm_calls = daily_budget.llm_calls + excluded.llm_calls,
                    est_input_tokens = daily_budget.est_input_tokens + excluded.est_input_tokens,
                    est_output_tokens = daily_budget.est_output_tokens + excluded.est_output_tokens
                """,
                (d, calls, est_input_tokens, est_output_tokens),
            )
            self.conn.commit()
            return self.get_daily_budget(d)
