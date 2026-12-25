from __future__ import annotations

import hashlib
import re
from pathlib import Path

import numpy as np

EMBED_DIM = 512
_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+|[\u4e00-\u9fff]")


class HashFallbackEmbedder:
    """
    Zero-dependency deterministic 512-d multilingual char/word n-gram hashing embedder.
    Used automatically when ONNX bge-small-zh-v1.5 weights have not yet been downloaded.
    """

    backend_name = "hash-ngram-512d"
    dim = EMBED_DIM

    def encode(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        mat = np.zeros((len(texts), self.dim), dtype=np.float32)
        for row_idx, raw in enumerate(texts):
            text = (raw or "").lower().strip()
            if not text:
                continue
            tokens = _TOKEN_RE.findall(text)
            grams: list[str] = []
            # Unigrams + bigrams for strong Chinese/English lexical similarity
            grams.extend(tokens[:300])
            for i in range(min(len(tokens) - 1, 280)):
                grams.append(tokens[i] + tokens[i + 1])
            for g in grams:
                digest = hashlib.blake2b(g.encode("utf-8"), digest_size=8).digest()
                h = int.from_bytes(digest[:4], "little")
                sign = 1.0 if (digest[4] & 1) == 0 else -1.0
                mat[row_idx, h % self.dim] += sign
            norm = float(np.linalg.norm(mat[row_idx]))
            if norm > 1e-8:
                mat[row_idx] /= norm
        return mat


class OnnxBgeEmbedder:
    """ONNX Runtime INT8/FP32 embedder for BAAI/bge-small-zh-v1.5 (512-d)."""

    backend_name = "onnx-bge-small-zh-v1.5"
    dim = EMBED_DIM

    def __init__(self, model_dir: Path):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        model_path = model_dir / "model_quantized.onnx"
        if not model_path.exists():
            model_path = model_dir / "model.onnx"
        tok_path = model_dir / "tokenizer.json"
        if not model_path.exists() or not tok_path.exists():
            raise FileNotFoundError(f"Missing ONNX model or tokenizer.json in {model_dir}")

        self.tokenizer = Tokenizer.from_file(str(tok_path))
        self.tokenizer.enable_truncation(max_length=256)
        self.tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")

        providers = ort.get_available_providers()
        preferred = [p for p in ("CoreMLExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider") if p in providers]
        self.session = ort.InferenceSession(str(model_path), providers=preferred or ["CPUExecutionProvider"])
        self.input_names = {i.name for i in self.session.get_inputs()}

    def encode(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        encs = self.tokenizer.encode_batch([t or "" for t in texts])
        input_ids = np.array([e.ids for e in encs], dtype=np.int64)
        attention_mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
        feeds: dict[str, np.ndarray] = {
            "input_ids": input_ids,
            "attention_mask": attention_mask,
        }
        if "token_type_ids" in self.input_names:
            feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)

        outputs = self.session.run(None, feeds)
        # CLS pooling for BGE models
        hidden = outputs[0]
        vecs = hidden[:, 0, :] if hidden.ndim == 3 else hidden
        vecs = np.asarray(vecs, dtype=np.float32)
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        norms = np.maximum(norms, 1e-8)
        return vecs / norms


def create_embedder(models_dir: Path) -> OnnxBgeEmbedder | HashFallbackEmbedder:
    bge_dir = models_dir / "bge-small-zh-v1.5"
    if bge_dir.exists():
        try:
            return OnnxBgeEmbedder(bge_dir)
        except Exception:
            pass
    return HashFallbackEmbedder()
