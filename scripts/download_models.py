#!/usr/bin/env python3
"""
Download quantized ONNX weights for BAAI/bge-small-zh-v1.5 (~50MB) into ~/.zhihu-curator/models/.
Requires: pip install huggingface-hub onnxruntime tokenizers
"""

from __future__ import annotations

import os
from pathlib import Path


def main() -> None:
    try:
        from huggingface_hub import hf_hub_download
    except ImportError:
        raise SystemExit("请先安装依赖：pip install -e './server[onnx]'")

    data_dir = Path(os.environ.get("CURATOR_DATA_DIR") or (Path.home() / ".zhihu-curator")).expanduser()
    models_dir = Path(os.environ.get("CURATOR_MODELS_DIR") or (data_dir / "models")).expanduser()
    target_dir = models_dir / "bge-small-zh-v1.5"
    target_dir.mkdir(parents=True, exist_ok=True)

    repo_id = os.environ.get("CURATOR_BGE_REPO", "Xenova/bge-small-zh-v1.5")
    files = [
        ("onnx/model_quantized.onnx", "model_quantized.onnx"),
        ("tokenizer.json", "tokenizer.json"),
    ]
    print(f"[download_models] Downloading from {repo_id} -> {target_dir}")
    for remote_path, local_name in files:
        out_path = target_dir / local_name
        downloaded = hf_hub_download(repo_id=repo_id, filename=remote_path)
        out_path.write_bytes(Path(downloaded).read_bytes())
        print(f"  ✓ {local_name} ({out_path.stat().st_size / (1024 * 1024):.1f} MB)")

    print("[download_models] Done! Restart Curator Server to enable ONNX bge-small-zh-v1.5.")


if __name__ == "__main__":
    main()
