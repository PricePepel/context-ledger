"""The torch arms of O1 (docs/evals.md, "O1 — Open models sharing project memory").

Qwen2.5-3B, Qwen2.5-1.5B and the registered L5 mapper qwen3 -> qwen1.5 stay loaded together.
Every arm returns the same record: the replies, the time to build the memory, the mean time
per answer, the memory's token count and KV size, and the arm's peak GPU memory.
"""
import os
import time

import torch
from transformers import AutoTokenizer, DynamicCache

from latent_compare.models import MAPPERS
from latent_team.team import LatentTeam
from latent_transfer.data import doc_text, end_ids
from latent_transfer.kv import build_cache, greedy_after_cache, prefill
from latent_transfer.pair import TransferPair

from .prompts import ANSWER_TOKENS, ASSISTANT, CAP, END, NO_MEMORY, answerers, question_body, sealed_columns, suffix

SENDER, RECEIVER = "Qwen/Qwen2.5-3B-Instruct", "Qwen/Qwen2.5-1.5B-Instruct"
PAIR = ("qwen3", "qwen1.5")
THOUGHTS = 40   # latent steps of the team's writer, the latent team's default budget


def mib(pairs):
    """Bytes of a list of (keys, values) tensors, in MiB."""
    return sum(k.numel() * k.element_size() + v.numel() * v.element_size() for k, v in pairs) / 2**20


class Bench:
    def __init__(self, device="cuda", pair=None, team=None, warm=True):
        """pair and team are injected by the tiny-model tests; a real run loads the registered pair."""
        if pair is None:
            spec = MAPPERS[PAIR]
            pair = TransferPair(SENDER, RECEIVER, device=device, checkpoint=os.path.expanduser(spec["checkpoint"]))
            if pair.checkpoint_id != spec["id"]:
                raise SystemExit(f"checkpoint {pair.checkpoint_id} is not the registered {spec['id']}")
        self.pair, self.device = pair, device
        # The team gets its own tokenizer: LatentTeam left-pads, and the pair's tokenizers must not change.
        self.team = team or LatentTeam(SENDER, device=device, model=pair.sender,
                                       tokenizer=AutoTokenizer.from_pretrained(SENDER))
        self.models = {"3b": (pair.sender, pair.sender_tok), "1.5b": (pair.receiver, pair.receiver_tok)}
        self.cuda = str(device).startswith("cuda")
        self.weights_gib = round(torch.cuda.memory_allocated() / 2**30, 2) if self.cuda else None
        if warm:
            self.warm_up()

    def warm_up(self):
        """Run every arm once on a one-record memory, untimed: the dev check's first bridge build
        took 59 s against 8 s later, a first-call cost that is not the arm's."""
        docs = [doc_text("M1 warm | port | 1")]
        for arm in ARMS:
            self.run(arm, docs, [{"id": "w", "format": "value", "question": "What port?"}], wrong_docs=docs)
        if self.cuda:
            torch.cuda.empty_cache()

    def counters(self):
        return [lambda text, t=tok: len(t(text, add_special_tokens=False)["input_ids"])
                for tok in (self.pair.sender_tok, self.pair.receiver_tok)]

    # ------------------------------------------------------------------ plumbing
    def ids(self, tok, text):
        return torch.tensor([tok(text, add_special_tokens=False)["input_ids"]], device=self.device)

    def sync(self):
        if self.cuda:
            torch.cuda.synchronize()

    def answer(self, model, tok, keys, values, question):
        """One answer on a fresh copy of a position-free memory cache: the memory is reused,
        the copy is spent by the question."""
        cache = build_cache(model, keys, values)
        mask = torch.ones(1, keys[0].shape[2], dtype=torch.long, device=self.device)
        tokens = greedy_after_cache(model, cache, mask, self.ids(tok, suffix(question["question"], question["format"])),
                                    ANSWER_TOKENS, end_ids(tok))
        return tok.decode(tokens, skip_special_tokens=True).strip()

    def measured(self, build, ask, questions):
        """Run build() once and ask(memory, question) per question, timing both."""
        if self.cuda:
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()
        start = time.perf_counter()
        memory = build()
        self.sync()
        build_ms = (time.perf_counter() - start) * 1000
        replies, times = {}, []
        for q in questions:
            start = time.perf_counter()
            replies[q["id"]] = ask(memory, q)
            self.sync()
            times.append((time.perf_counter() - start) * 1000)
        return memory, {"replies": replies, "buildMs": round(build_ms), "answerMs": round(sum(times) / len(times)),
                        "peakGiB": round(torch.cuda.max_memory_allocated() / 2**30, 2) if self.cuda else None}

    # ------------------------------------------------------------------ text arms
    def text(self, size, docs, questions, reread):
        """The memory text read by one model. reread=True: every question reads it afresh
        (nothing shared, build time 0); False: read once, every answer reuses the cache."""
        model, tok = self.models[size]
        doc_ids = self.ids(tok, "".join(docs))

        def read():
            cache = prefill(model, doc_ids, torch.ones_like(doc_ids))
            return cache.keys, cache.values

        if reread:
            memory, row = self.measured(lambda: None, lambda _, q: self.answer(model, tok, *read(), q), questions)
            keys, values = read()
        else:
            (keys, values), row = self.measured(read, lambda m, q: self.answer(model, tok, *m, q), questions)
        return {**row, "memoryTokens": doc_ids.shape[1], "kvMiB": round(mib(zip(keys, values)), 1)}

    def none(self, size, questions):
        return self.text(size, [NO_MEMORY], questions, reread=True) | {"memoryTokens": 0, "kvMiB": 0}

    def team_shared(self, docs, questions):
        """Swarm telepathy on one cache: the writer reads the memory once, three answerers
        (round robin) answer from that cache without re-reading."""
        return self.text("3b", docs, questions, reread=False) | {"agents": answerers(questions)}

    # ------------------------------------------------------------------ latent team arms
    def team_think(self, docs, questions, sealed, thoughts=THOUGHTS):
        """The writer reads the memory, opens its assistant turn, takes `thoughts` soft latent
        steps and closes the turn; answerers ask in a later user turn. sealed hides the memory
        and the turn header (C15), so only the thoughts and the closing tokens are visible.
        thoughts=0 is the review's control for the turn layout alone (team_turns, team_sealed0)."""
        team, model, tok = self.team, self.pair.sender, self.pair.sender_tok
        doc_ids = self.ids(tok, "".join(docs))
        header = self.ids(tok, f"{END}\n{ASSISTANT}")
        close = self.ids(tok, team.close_turn())
        shape = {}

        def build():
            read = prefill(model, doc_ids, torch.ones_like(doc_ids))
            memory, mask = build_cache(model, read.keys, read.values), torch.ones_like(doc_ids)
            out, mask = team.forward(memory, mask, ids=header, hidden_only=True)
            memory, hidden = out.past_key_values, out.last_hidden_state[:, -1]
            for _ in range(thoughts):
                vector = team.thought(hidden, "soft").to(model.dtype)[:, None, :]
                out, mask = team.forward(memory, mask, embeds=vector, hidden_only=True)
                memory, hidden = out.past_key_values, out.last_hidden_state[:, -1]
            out, mask = team.forward(memory, mask, ids=close, hidden_only=True)
            layers = [(layer.keys, layer.values) for layer in out.past_key_values.layers]
            hide = None
            if sealed:
                row = sealed_columns(doc_ids.shape[1], header.shape[1], thoughts, close.shape[1])
                hide = torch.tensor([row], dtype=torch.long, device=self.device)
                if hide.shape[1] != mask.shape[1]:
                    raise RuntimeError(f"sealed hide row covers {hide.shape[1]} of {mask.shape[1]} memory columns")
            shape.update(tokens=mask.shape[1], visible=mask.shape[1] - (int(hide.sum()) if sealed else 0))
            return layers, mask, hide

        def ask(memory, q):
            layers, mask, hide = memory
            cache = DynamicCache(ddp_cache_data=[(k.clone(), v.clone()) for k, v in layers], config=model.config)
            texts, _ = team.decode(cache, mask, [question_body(q["question"], q["format"])], ANSWER_TOKENS,
                                   first=False, hide=hide)
            return texts[0]

        (layers, _, _), row = self.measured(build, ask, questions)
        return {**row, "agents": answerers(questions), "memoryTokens": shape["tokens"],
                "visibleTokens": shape["visible"], "thoughts": thoughts, "kvMiB": round(mib(layers), 1)}

    # ------------------------------------------------------------------ bridge arms
    def mapped(self, docs, zero):
        """Qwen2.5-3B prefills each document, the mapper writes Qwen2.5-1.5B's cache for it,
        and the position-free per-document caches are joined along the token axis."""
        ks, vs, self.dropped = [], [], 0
        for doc in docs:
            own = len(self.pair.receiver_tok(doc, add_special_tokens=False)["input_ids"])
            if own > CAP:
                raise RuntimeError(f"a document of {own} tokens would be truncated to the mapper's {CAP}")
            batch = self.pair.pair([doc], max_tokens=CAP)
            n = int(batch.receiver_mask.sum())
            self.dropped += own - n   # receiver tokens the alignment left out (make_pair), reported
            sender = self.pair.sender_cache(batch)
            if zero:
                sender.keys = [torch.zeros_like(k) for k in sender.keys]
                sender.values = [torch.zeros_like(v) for v in sender.values]
            keys, values = self.pair.mapped(batch, sender)
            ks.append([k[:, :, :n] for k in keys])
            vs.append([v[:, :, :n] for v in values])
        join = lambda parts: [torch.cat([p[layer] for p in parts], dim=2) for layer in range(len(parts[0]))]
        return join(ks), join(vs)

    def bridge(self, docs, questions, zero=False):
        model, tok = self.pair.receiver, self.pair.receiver_tok
        (keys, values), row = self.measured(lambda: self.mapped(docs, zero),
                                            lambda m, q: self.answer(model, tok, *m, q), questions)
        return {**row, "memoryTokens": keys[0].shape[2], "droppedTokens": self.dropped,
                "kvMiB": round(mib(zip(keys, values)), 1)}

    # ------------------------------------------------------------------ dispatch
    def run(self, arm, docs, questions, wrong_docs=None):
        """One arm, entirely without autograd: the mapper's weights require grad, and outside
        inference mode its graph was kept through the answers (Codex review round 1)."""
        with torch.inference_mode():
            return self._run(arm, docs, questions, wrong_docs)

    def _run(self, arm, docs, questions, wrong_docs):
        if arm == "none3":
            return self.none("3b", questions)
        if arm == "none15":
            return self.none("1.5b", questions)
        if arm == "text3":
            return self.text("3b", docs, questions, reread=True)
        if arm == "text15":
            return self.text("1.5b", docs, questions, reread=False)
        if arm == "team":
            return self.team_shared(docs, questions)
        if arm == "team_think":
            return self.team_think(docs, questions, sealed=False)
        if arm == "team_sealed":
            return self.team_think(docs, questions, sealed=True)
        if arm == "team_turns":
            return self.team_think(docs, questions, sealed=False, thoughts=0)
        if arm == "team_sealed0":
            return self.team_think(docs, questions, sealed=True, thoughts=0)
        if arm == "bridge":
            return self.bridge(docs, questions)
        if arm == "bridge_zero":
            return self.bridge(docs, questions, zero=True)
        if arm == "bridge_wrong":
            if wrong_docs is None:
                raise ValueError("bridge_wrong needs another context's memory")
            return self.bridge(wrong_docs, questions)
        raise ValueError(f"unknown arm {arm!r}")


ARMS = ("none3", "none15", "text3", "team", "team_turns", "team_think", "team_sealed", "team_sealed0", "text15",
        "bridge", "bridge_zero", "bridge_wrong")
