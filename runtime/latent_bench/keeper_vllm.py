"""O1's bigger keeper: Qwen2.5-7B-Instruct-AWQ reads the memory text in vLLM (the venv has no
torch AWQ kernels, see latent_compare.models.NOT_RUN). Prefix caching is on, so the memory is
read once by a memory-only request and every question reuses it: vLLM's own form of a shared
cache. Same documents and suffix as the torch arms (prompts.py).

Memory numbers differ in kind from the torch arms: vLLM reserves its KV pool up front, so the
row reports nvidia-smi's used memory and the memory's KV size computed from the model config.
"""
import os
import subprocess
import time

from .prompts import ANSWER_TOKENS, END, NO_MEMORY, suffix

MODEL = "Qwen/Qwen2.5-7B-Instruct-AWQ"
TOKENIZERS = ("Qwen/Qwen2.5-3B-Instruct", "Qwen/Qwen2.5-1.5B-Instruct")  # the chunking of the torch arms
ARMS = ("text7", "none7")


def kv_bytes_per_token(config, dtype_bytes=2):
    """Keys and values of one token over all layers."""
    heads = config["num_attention_heads"]
    kv_heads = config.get("num_key_value_heads") or heads
    head_dim = config.get("head_dim") or config["hidden_size"] // heads
    return 2 * config["num_hidden_layers"] * kv_heads * head_dim * dtype_bytes


def gpu_used_mib():
    out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                         capture_output=True, text=True, check=False).stdout.strip().splitlines()
    return int(out[0]) if out and out[0].strip().isdigit() else None


class Keeper:
    def __init__(self, max_model_len=12288, utilization=0.80):
        # FlashInfer's sampler is JIT-built and needs nvcc, which this venv lacks; the engine dies in its
        # profile run without this (as in serve-vllm.sh and latent_compare.vllm_engine). Decoding is greedy.
        os.environ.setdefault("VLLM_USE_FLASHINFER_SAMPLER", "0")
        from transformers import AutoConfig, AutoTokenizer
        from vllm import LLM, SamplingParams
        self.params = SamplingParams(temperature=0.0, max_tokens=ANSWER_TOKENS, stop=[END])
        self.warm = SamplingParams(temperature=0.0, max_tokens=1)
        self.llm = LLM(model=MODEL, quantization="awq", enable_prefix_caching=True, max_model_len=max_model_len,
                       gpu_memory_utilization=utilization, seed=0)
        self.tokenizer = AutoTokenizer.from_pretrained(MODEL)
        self.per_token = kv_bytes_per_token(AutoConfig.from_pretrained(MODEL).to_dict())
        self.chunkers = [AutoTokenizer.from_pretrained(name) for name in TOKENIZERS]
        self.weights_gib = None   # vLLM does not report weights alone here; see gpuUsedMiB
        self.utilization = utilization

    def counters(self):
        return [lambda text, t=tok: len(t(text, add_special_tokens=False)["input_ids"]) for tok in self.chunkers]

    def generate(self, prompt, params):
        """The reply text, and how many prompt tokens vLLM served from its prefix cache."""
        result = self.llm.generate([prompt], params, use_tqdm=False)[0]
        return result.outputs[0].text.strip(), getattr(result, "num_cached_tokens", None)

    def run(self, arm, docs, questions, wrong_docs=None):
        if arm not in ARMS:
            raise ValueError(f"unknown arm {arm!r}")
        memory = "".join(docs) if arm == "text7" else NO_MEMORY
        tokens = len(self.tokenizer(memory, add_special_tokens=False)["input_ids"])
        start = time.perf_counter()
        self.generate(memory, self.warm)          # the memory read once into the prefix cache
        build_ms = (time.perf_counter() - start) * 1000
        replies, times, cached = {}, [], []
        for q in questions:
            start = time.perf_counter()
            replies[q["id"]], hit = self.generate(memory + suffix(q["question"], q["format"]), self.params)
            times.append((time.perf_counter() - start) * 1000)
            cached.append(hit)
        memory_tokens = tokens if arm == "text7" else 0
        known = [c for c in cached if isinstance(c, int)]
        return {"replies": replies, "buildMs": round(build_ms) if arm == "text7" else 0,
                "answerMs": round(sum(times) / len(times)), "memoryTokens": memory_tokens,
                # The evidence that answers reused the memory: prompt tokens served from vLLM's prefix cache.
                "cachedTokensMin": min(known) if len(known) == len(cached) else None,
                "kvMiB": round(memory_tokens * self.per_token / 2**20, 1), "gpuUsedMiB": gpu_used_mib(),
                "vllmUtilization": self.utilization, "peakGiB": None}
