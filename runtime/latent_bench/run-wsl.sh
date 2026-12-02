#!/usr/bin/env bash
# O1 runner in WSL. The caller holds the GPU lock (CLAUDE.local.md) on the Windows side.
#   bash runtime/latent_bench/run-wsl.sh torch [--dev] [--contexts ...] [--arms ...]
#   bash runtime/latent_bench/run-wsl.sh vllm  [--dev] ...
set -u
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
BACKEND="${1:?torch or vllm}"; shift
OUT="$HERE/.context-ledger/benchmarks/openbench"
case " $* " in *" --dev "*) TAG=dev ;; *) TAG=test ;; esac
export PYTHONPATH="$HERE/runtime"
export TOKENIZERS_PARALLELISM=false
cd "$HERE/runtime" || exit 2
"$HOME/venvs/latent/bin/python" -m latent_bench.run --backend "$BACKEND" --input "$OUT/inputs.json" \
  --out "$OUT/rows-$BACKEND-$TAG.jsonl" "$@"
code=$?
nvidia-smi --query-gpu=memory.used --format=csv,noheader
exit $code
