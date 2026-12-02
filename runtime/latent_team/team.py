"""M2c: a latent agent team on one open model (LatentMAS, arXiv 2511.20639, reimplemented).

Subagents (planner, critic, refiner) never write text. Each one reads its prompt on
top of the working memory left by the agents before it, then takes `m` latent steps:
the last-layer hidden state h is mapped back into the input-embedding space,

    e = h W_a * (mean ||W_in,x|| / ||h||),   W_a = (W_out^T W_out + lambda I)^-1 W_out^T W_in,

and fed in as the next input. Everything an agent read and thought stays in the KV
cache, and that cache is the next agent's working memory. The solver (the
orchestrator) is the only agent that decodes text.

Batches are left padded. Position ids come from the running attention mask
(cumsum - 1), so padding inside the accumulated memory never shifts positions.
"""
import contextlib
import time
from dataclasses import dataclass, field

import torch
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer, DynamicCache

from .chat_turns import ChatTemplateError, chat_turns, first_turn, stop_ids

ROLES = ("planner", "critic", "refiner")


def chain_roles(agents):
    """The thinking agents of an `agents`-long chain (C15): the Planner, then Critic and
    Refiner turns in alternation. chain_roles(3) is ROLES, the team every earlier cycle ran."""
    if agents < 1:
        raise ValueError("a team needs at least one thinking agent")
    roles = ["planner"]
    while len(roles) < agents:
        roles.append("refiner" if roles[-1] == "critic" else "critic")
    return tuple(roles)

# Our own wording of the paper's role instructions.
LATENT_PROMPTS = {
    "planner": ("You are the Planner. Design a short step-by-step plan for solving the question below. "
                "Do not give the final answer.\n\nQuestion: {question}"),
    "critic": ("You are the Critic. You have the Planner's plan as latent working memory. Check it against the "
               "question and point out mistakes or missing steps.\n\nQuestion: {question}"),
    "refiner": ("You are the Refiner. You have a plan and its critique as latent working memory. Produce a "
                "corrected, complete plan.\n\nQuestion: {question}"),
    "solver": ("You are the Solver. You have the team's plan as latent working memory; it may contain mistakes, "
               "so check it. Solve the question step by step and end with: The answer is <number>.\n\n"
               "Question: {question}"),
}
TEXT_PROMPTS = {
    "planner": LATENT_PROMPTS["planner"],
    "critic": ("You are the Critic. Check the Planner's plan against the question and point out mistakes or "
               "missing steps.\n\nQuestion: {question}\n\nPlan:\n{planner}"),
    "refiner": ("You are the Refiner. Produce a corrected, complete plan from the plan and its critique.\n\n"
                "Question: {question}\n\nPlan:\n{planner}\n\nCritique:\n{critic}"),
    "solver": ("You are the Solver. Here is the team's plan; it may contain mistakes, so check it. Solve the "
               "question step by step and end with: The answer is <number>.\n\nQuestion: {question}\n\n"
               "Plan:\n{refiner}"),
}
SINGLE_PROMPT = ("Solve the question step by step and end with: The answer is <number>.\n\nQuestion: {question}")


@dataclass
class Receipt:
    system: str
    latent_steps: int = 0                 # per subagent
    generated_tokens: list = field(default_factory=list)  # per question, text tokens only
    latent_vectors: int = 0               # per question, latent steps across subagents
    seconds: float = 0.0                  # wall time for the batch
    # W3, only when asked for (scores=True): per question, {"pieces": the decoded text of
    # each generated token, "logprobs": each token's log-probability}. Kept in memory for
    # the confidence score; never part of a receipt.
    details: list = None

    def as_dict(self):
        return {"system": self.system, "latentSteps": self.latent_steps, "generatedTokens": self.generated_tokens,
                "latentVectors": self.latent_vectors, "seconds": round(self.seconds, 3)}


IGNORE = -100  # label of a position the loss does not score


def target_loss(hidden, labels, head):
    """Mean cross-entropy of the target tokens only (C13 training).

    hidden [B, T, d] are the last-layer states of one segment and labels [B, T] its tokens,
    IGNORE everywhere but the target. The state at t predicts the token at t + 1; only
    states that predict a target token reach the head, so prompt, padding and latent
    positions cannot affect the loss.
    """
    shifted = labels[:, 1:]
    keep = shifted != IGNORE
    if not bool(keep.any()):
        raise ValueError("no target token to score")
    logits = head(hidden[:, :-1][keep]).float()
    return F.cross_entropy(logits, shifted[keep])


def alignment(model, ridge=1e-4):
    """W_a and the target norm. Solved once per model, in fp32."""
    w_in = model.get_input_embeddings().weight.detach().float()
    w_out = model.get_output_embeddings().weight.detach().float()
    dim = w_in.shape[1]
    gram = w_out.T @ w_out + ridge * torch.eye(dim, device=w_out.device)
    w_a = torch.linalg.solve(gram, w_out.T @ w_in)
    target = w_in.norm(dim=1).mean()
    return w_a, target


def align(hidden, w_a, target):
    """Map last-layer hidden states [B, d] to input embeddings with the paper's rescaling."""
    h = hidden.float()
    e = h @ w_a
    return e * (target / h.norm(dim=-1, keepdim=True).clamp(min=1e-6))


class LatentTeam:
    def __init__(self, model_name="Qwen/Qwen2.5-3B-Instruct", device="cuda", dtype=torch.bfloat16, model=None,
                 tokenizer=None):
        self.model_name = model_name
        self.device = device
        self.tokenizer = tokenizer or AutoTokenizer.from_pretrained(model_name)
        # Before the weights load: a chat template the team cannot use fails here, naming the model.
        self.turns = chat_turns(self.tokenizer, model_name)
        self.tokenizer.padding_side = "left"
        if self.tokenizer.pad_token_id is None:
            self.tokenizer.pad_token = self.tokenizer.eos_token
        self.model = model or AutoModelForCausalLM.from_pretrained(model_name, dtype=dtype).to(device)
        self.model.eval()
        self.w_a, self.target = alignment(self.model)
        self.eos = stop_ids(self.tokenizer, getattr(self.model, "generation_config", None), self.turns.close)
        if not self.eos:
            raise ChatTemplateError(model_name, "no stop token: the tokenizer and generation config name no eos token")
        # C13 level 2: a trained correction of soft and aligned thoughts (adapter.py). None
        # leaves every mode exactly as it was.
        self.adapter = None
        # C17: a reader LoRA is on only while the solver reads and answers; the thinking
        # agents write on the base weights (see _writing).
        self.reader_lora = False

    def load_checkpoints(self, adapter=None, lora=None):
        """Load a thought adapter and/or LoRA weights saved by latent_team.train.

        LoRA changes the model, so it applies to every system, the random control included
        (cycle 13: the controls use the same weights); the adapter applies to soft and
        aligned thoughts only. Returns what was loaded, for the report.
        """
        loaded = {}
        self._w1_weights = None  # the watchdog's weights fingerprint (watchdog.team_weights) is void now
        if lora:
            from .lora import load_lora
            config = dict(load_lora(self.model, lora))
            config.pop("modules", None)
            scope = config.get("scope", "all")
            if scope not in ("all", "reader"):
                raise ValueError(f"unknown LoRA scope {scope!r}")
            self.reader_lora = scope == "reader"
            loaded["lora"] = {"path": str(lora), **config}
            self.model.eval()
        if adapter:
            from .adapter import ThoughtAdapter
            module, config = ThoughtAdapter.load(adapter, device=self.device)
            dim = self.model.get_input_embeddings().weight.shape[1]
            if module.out_dim != dim or module.dim != self.model.config.hidden_size:
                raise ValueError(f"the adapter maps {module.dim} to {module.out_dim} dims; this model has hidden size "
                                 f"{self.model.config.hidden_size} and embeds in {dim}")
            self.adapter = module.eval()
            loaded["adapter"] = {"path": str(adapter), **config}
        return loaded

    # ------------------------------------------------------------------ helpers
    def _writing(self):
        """The context of a thinking agent's turn: a reader LoRA (C17) is off in it, so the
        agents write on the base weights; any other LoRA stays as it is."""
        if not self.reader_lora:
            return contextlib.nullcontext()
        from .lora import lora_switched
        return lora_switched(self.model, False)

    def render(self, prompts, first=True):
        """Chat-format each prompt and tokenize the batch, left padded.

        Only the first agent's turn carries the chat template's preamble (bos, system
        block). A later agent's turn is a plain user turn, so the accumulated memory reads
        as one well-formed conversation instead of a system prompt inside every reply.
        """
        texts = [first_turn(self.tokenizer, p) if first else self.turn(p) for p in prompts]
        encoded = self.tokenizer(texts, return_tensors="pt", padding=True, add_special_tokens=False)
        return encoded["input_ids"].to(self.device), encoded["attention_mask"].to(self.device)

    def chatml(self):
        return self.turns.chatml

    def turn(self, prompt):
        """A later agent's turn: a user turn and an open assistant turn, without a system block.

        The texts come from the model's own chat template (chat_turns.py); ChatML keeps the
        strings the measured results used. A system block here would make the memory read
        as a system prompt inside an assistant reply, the bug fixed in a8808ad.
        """
        return self.turns.later(prompt)

    def close_turn(self):
        """Text that ends an agent's (latent) assistant turn before the next agent speaks."""
        return self.turns.close

    @staticmethod
    def positions(full_mask, new_tokens):
        """Position ids of the last new_tokens columns, counting only real tokens before them."""
        return (full_mask.cumsum(-1) - 1).clamp(min=0)[:, -new_tokens:]

    def forward(self, memory, memory_mask, ids=None, mask=None, embeds=None, hidden_only=False, hide=None):
        """One step over new tokens or embeddings on top of the memory.

        hidden_only=True runs the base model only (no lm_head) and returns its
        last_hidden_state, which is post final norm: the state lm_head would read.
        Otherwise only the last position's logits are computed.

        hide (C15, sealed teams) is a 0/1 tensor over the first memory columns: those marked 1
        are left out of attention but still count for positions, so the visible keys keep
        the positions they were written at. The returned mask is the padding mask, unhidden.
        """
        new = ids if ids is not None else embeds
        if mask is None:
            mask = torch.ones(new.shape[:2], dtype=torch.long, device=self.device)
        full = mask if memory_mask is None else torch.cat([memory_mask, mask], dim=1)
        attention = full
        if hide is not None and hide.shape[1]:
            attention = full.clone()
            attention[:, :hide.shape[1]] *= 1 - hide.to(full.dtype)
        kwargs = dict(input_ids=ids, inputs_embeds=embeds, attention_mask=attention, past_key_values=memory,
                      position_ids=self.positions(full, new.shape[1]), use_cache=True)
        if hidden_only:
            return self.model.base_model(**kwargs), full
        return self.model(**kwargs, logits_to_keep=1), full

    def thought(self, hidden, mode):
        """The vector fed back for one latent step.

        aligned  the paper's e = h W_a, rescaled to the mean input norm. With tied input
                 and output embeddings (Qwen2.5-3B) W_a is the identity, and live the
                 thoughts collapse within a few steps (docs/m2c-latent-team.md).
        soft     our deviation, in the spirit of training-free "soft thinking": the
                 probability-weighted mean of the top-k token embeddings. Always a
                 point inside the hull of real input embeddings, so it stays in
                 distribution; it is still a continuous mixture, not a chosen token.
        random   the eval's control: noise at the mean input norm.

        With an adapter loaded (C13 level 2), soft and aligned thoughts get its correction
        delta(h) added; random thoughts never do, so the control stays the same noise.
        """
        if mode not in self.MODES:
            raise ValueError(f"Unknown thought mode: {mode}")
        if mode == "aligned":
            return self._adapted(align(hidden, self.w_a, self.target), hidden)
        logits = self.model.get_output_embeddings()(hidden.to(self.model.dtype)).float()
        top = logits.topk(self.soft_top_k, dim=-1)
        weights = torch.softmax(top.values / self.soft_temperature, dim=-1)
        table = self.model.get_input_embeddings().weight
        soft = (weights[..., None] * table[top.indices].float()).sum(-2)
        if mode == "soft":
            return self._adapted(soft, hidden)
        # random: noise with each row's soft-thought norm, so the control differs from
        # latent_mas in content only, not in magnitude.
        noise = torch.randn_like(soft)
        return noise * (soft.norm(dim=-1, keepdim=True) / noise.norm(dim=-1, keepdim=True))

    def _adapted(self, vector, hidden):
        """The adapter's correction, rescaled to the unadapted thought's norm.

        The random control is noise at the unadapted soft norm, so an adapted thought
        must keep that norm too: otherwise a trained win could come from magnitude, not
        content (Codex review of 2d11edb). The adapter can turn the thought, not grow it.
        """
        if self.adapter is None:
            return vector
        adapted = vector + self.adapter(hidden)
        return adapted * (vector.norm(dim=-1, keepdim=True) / adapted.norm(dim=-1, keepdim=True).clamp(min=1e-6))

    MODES = ("soft", "aligned", "random")

    soft_top_k = 16
    soft_temperature = 1.0

    def think(self, memory, memory_mask, prompts, steps, mode="soft", first=True, hide=None):
        """One subagent: read its prompt on top of the memory, take `steps` latent steps,
        then close its turn so the next agent's turn starts a fresh one. hide: see forward."""
        ids, mask = self.render(prompts, first=first)
        out, full = self.forward(memory, memory_mask, ids=ids, mask=mask, hidden_only=True, hide=hide)
        memory = out.past_key_values
        hidden = out.last_hidden_state[:, -1]
        for _ in range(steps):
            vector = self.thought(hidden, mode)
            out, full = self.forward(memory, full, embeds=vector.to(self.model.dtype)[:, None, :], hidden_only=True,
                                     hide=hide)
            memory = out.past_key_values
            hidden = out.last_hidden_state[:, -1]
        text = self.close_turn()
        if not text:  # never with a derived template (chat_turns refuses an empty close); W1's fault eval
            return memory, full
        close = self.tokenizer([text] * len(prompts), return_tensors="pt", add_special_tokens=False)
        out, full = self.forward(memory, full, ids=close["input_ids"].to(self.device),
                                 mask=close["attention_mask"].to(self.device), hidden_only=True, hide=hide)
        return out.past_key_values, full

    def decode(self, memory, memory_mask, prompts, max_new_tokens, first=True, hide=None, temperature=0.0,
               generator=None, scores=False):
        """Text decoding of a batch on top of the memory. Returns (texts, token counts), and
        with scores=True (W3) a third item: per row {"pieces", "logprobs"} of the generated
        tokens, the log-probability of each chosen token from the same logits.

        Greedy by default; temperature > 0 samples (C15's vote baseline) with `generator`.
        Tokens stay on the GPU until the end; the only per-step sync is the all-done check.
        """
        def pick(logits):
            if temperature <= 0:
                return logits.argmax(-1)
            probs = torch.softmax(logits.float() / temperature, dim=-1)
            return torch.multinomial(probs, 1, generator=generator)[:, 0]

        ids, mask = self.render(prompts, first=first)
        out, full = self.forward(memory, memory_mask, ids=ids, mask=mask, hide=hide)
        memory = out.past_key_values
        batch = ids.shape[0]
        eos = torch.tensor(sorted(self.eos), device=self.device)
        done = torch.zeros(batch, dtype=torch.bool, device=self.device)
        steps, chosen = [], []

        def logprob(logits, ids):
            return torch.log_softmax(logits.float(), dim=-1).gather(-1, ids[:, None])[:, 0]

        next_ids = pick(out.logits[:, -1])
        if scores:
            chosen.append(logprob(out.logits[:, -1], next_ids))
        for index in range(max_new_tokens):
            done = done | torch.isin(next_ids, eos)
            if bool(done.all()):
                break
            steps.append(torch.where(done, torch.full_like(next_ids, -1), next_ids))
            if index + 1 == max_new_tokens:
                break  # budget spent: no forward pass whose output would be thrown away
            step = torch.where(done, torch.full_like(next_ids, int(eos[0])), next_ids)[:, None]
            out, full = self.forward(memory, full, ids=step, hide=hide)
            memory = out.past_key_values
            next_ids = pick(out.logits[:, -1])
            if scores:
                chosen.append(logprob(out.logits[:, -1], next_ids))
        if not steps:
            empty = [""] * batch, [0] * batch
            return (*empty, [{"pieces": [], "raw": "", "logprobs": []} for _ in range(batch)]) if scores else empty
        grid = torch.stack(steps, dim=1).tolist()
        tokens = [[t for t in row if t >= 0] for row in grid]
        texts = [self.tokenizer.decode(t, skip_special_tokens=True).strip() for t in tokens]
        if not scores:
            return texts, [len(t) for t in tokens]
        values = torch.stack(chosen[:len(steps)], dim=1).tolist()
        # Each token's text as the answer's own decode shows it (special tokens skipped), and
        # that whole decode before stripping: confidence.answer_logprob scores only when the
        # pieces join into it exactly (W3 review round 1).
        details = [{"pieces": [self.tokenizer.decode([t], skip_special_tokens=True) for t in row_tokens],
                    "raw": self.tokenizer.decode(row_tokens, skip_special_tokens=True),
                    "logprobs": [v for t, v in zip(row_grid, row_values) if t >= 0]}
                   for row_tokens, row_grid, row_values in zip(tokens, grid, values)]
        return texts, [len(t) for t in tokens], details

    def generate(self, prompts, max_new_tokens, scores=False):
        return self.decode(None, None, prompts, max_new_tokens, scores=scores)

    def working_memory(self, questions, steps, mode, grad_agents=None):
        """The three latent subagents in turn: the memory the solver reads.

        grad_agents (training only) keeps gradients for the last that many subagents and
        runs the earlier ones without, to bound memory; None keeps the caller's grad mode
        for all three. The forward computation is the same either way.
        """
        memory, mask, _ = self.chain(questions, steps, mode, grad_agents=grad_agents)
        return memory, mask

    def between(self, index, memory, mask):
        """The hand-off after thinking agent `index`: the memory passes on as it is.

        A seam for W1's fault evals, which replace it on one team instance to tamper with
        the memory between two turns, where the watchdog's checksum must see the change.
        Nothing else overrides it."""
        return memory, mask

    def chain(self, questions, steps, mode, grad_agents=None, roles=ROLES, views=None, sealed=False, watch=None):
        """The thinking agents of `roles` in turn. Returns (memory, padding mask, hide).

        views (C15, split facts) gives each agent its own text in place of the question:
        views[k][b] is what agent k sees of question b; None shows every agent the question.
        sealed (C15) hides every earlier agent's prompt from the agents after it and from
        the solver, so only the latent steps (and the turn-closing tokens) pass on. Unsealed,
        a later agent also reads the earlier prompts in the shared memory, the question
        among them. hide is None unless sealed. watch (W1) is told every hand-off.
        """
        memory, mask, hide = DynamicCache(), None, None
        first_grad = 0 if grad_agents is None else len(roles) - grad_agents
        for index, role in enumerate(roles):
            texts = questions if views is None else views[index]
            prompts = [LATENT_PROMPTS[role].format(question=q) for q in texts]
            start = 0 if mask is None else mask.shape[1]
            width = self.render(prompts, first=index == 0)[0].shape[1] if sealed else 0
            if watch is not None:
                watch.turn_start(index, memory, mask)
            with torch.set_grad_enabled(torch.is_grad_enabled() and index >= first_grad), self._writing():
                memory, mask = self.think(memory, mask, prompts, steps, mode=mode, first=index == 0, hide=hide)
            if watch is not None:
                watch.turn_end(index, memory, mask)
            memory, mask = self.between(index, memory, mask)
            if sealed:
                grown = torch.zeros_like(mask)
                if hide is not None:
                    grown[:, :hide.shape[1]] = hide
                grown[:, start:start + width] = 1
                hide = grown
        return memory, mask, hide

    def target_batch(self, prompts, targets, max_target_tokens=None):
        """The solver turns followed by the teacher-forced targets, left padded.

        Returns (ids, mask, labels); labels are IGNORE except on target tokens. A target is
        tokenized in context, after its turn text, so its tokens are the ones the template
        text gives (a SentencePiece tokenizer adds a prefix space to text tokenized on its
        own); if the joint tokens do not start with the turn's own tokens, the target is
        tokenized alone.
        """
        rows = []
        for prompt, target in zip(prompts, targets):
            turn = self.turn(prompt)
            head = self._token_ids(turn)
            joint = self._token_ids(turn + target)
            tail = joint[len(head):] if joint[:len(head)] == head else self._token_ids(target)
            if max_target_tokens is not None:
                tail = tail[:max_target_tokens]
            if not tail:
                raise ValueError("a target has no tokens")
            rows.append((head, tail))
        width = max(len(h) + len(t) for h, t in rows)
        pad = self.tokenizer.pad_token_id
        ids, mask, labels = [], [], []
        for head, tail in rows:
            fill = width - len(head) - len(tail)
            ids.append([pad] * fill + head + tail)
            mask.append([0] * fill + [1] * (len(head) + len(tail)))
            labels.append([IGNORE] * (fill + len(head)) + tail)

        def tensor(grid):
            return torch.tensor(grid, dtype=torch.long, device=self.device)
        return tensor(ids), tensor(mask), tensor(labels)

    def turn_tokens(self, question):
        """Token count of each agent's turn as latent_mas and training render it: the first
        subagent with the chat template's preamble, the others and the solver as later turns."""
        counts = {}
        for index, role in enumerate(ROLES):
            prompt = LATENT_PROMPTS[role].format(question=question)
            counts[role] = len(self._token_ids(first_turn(self.tokenizer, prompt) if index == 0 else self.turn(prompt)))
        counts["solver"] = len(self._token_ids(self.turn(LATENT_PROMPTS["solver"].format(question=question))))
        return counts

    def _token_ids(self, text):
        row = self.tokenizer([text], add_special_tokens=False)["input_ids"][0]
        return row.tolist() if hasattr(row, "tolist") else list(row)

    def latent_loss(self, questions, targets, steps, mode="soft", max_target_tokens=None, grad_agents=None,
                    agents=3, views=None, solver_questions=None, sealed=False):
        """C13 training loss: latent_mas's three subagents (same prompts, think() and turns)
        with gradients, then the solver turn and the teacher-forced target; cross-entropy on
        the target tokens only. Run it with gradients enabled; nothing is decoded.

        agents, views, solver_questions and sealed are latent_mas's (C17 trains the sealed
        split-facts team); the defaults are the three-agent team of cycles 13 and 14."""
        if mode not in self.MODES:
            raise ValueError(f"Unknown thought mode: {mode}")
        memory, mask, hide = self.chain(questions, steps, mode, grad_agents=grad_agents, roles=chain_roles(agents),
                                        views=views, sealed=sealed)
        solver = questions if solver_questions is None else solver_questions
        prompts = [LATENT_PROMPTS["solver"].format(question=q) for q in solver]
        ids, new_mask, labels = self.target_batch(prompts, targets, max_target_tokens)
        out, _ = self.forward(memory, mask, ids=ids, mask=new_mask, hidden_only=True, hide=hide)
        return target_loss(out.last_hidden_state, labels, self.model.get_output_embeddings())

    # ------------------------------------------------------------------ systems
    @torch.no_grad()
    def latent_mas(self, questions, steps=40, max_new_tokens=512, mode="soft", random_thoughts=False, agents=3,
                   views=None, solver_questions=None, sealed=False, watch=None, scores=False):
        """The latent team. agents, views, solver_questions and sealed are C15's: the number of
        thinking agents (chain_roles), what each sees, what the solver sees (default: the
        question) and whether earlier prompts are hidden (chain). The defaults are the
        three-agent team of cycles 9 to 14.

        watch (W1, watchdog.Watch) sees every model input and every hand-off; the caller
        runs its checks afterwards (watch.finish). Without it nothing changes."""
        mode = "random" if random_thoughts else mode
        if mode not in self.MODES:
            raise ValueError(f"Unknown thought mode: {mode}")
        roles = chain_roles(agents)
        if watch is not None:
            watch.attach(self, roles=roles, mode=mode, steps=steps, max_new_tokens=max_new_tokens, views=views,
                         solver_questions=solver_questions, sealed=sealed)
        start = time.perf_counter()
        try:
            memory, mask, hide = self.chain(questions, steps, mode, roles=roles, views=views, sealed=sealed,
                                            watch=watch)
            if watch is not None:
                watch.turn_start(len(roles), memory, mask)
            solver = questions if solver_questions is None else solver_questions
            decoded = self.decode(memory, mask, [LATENT_PROMPTS["solver"].format(question=q) for q in solver],
                                  max_new_tokens, first=False, hide=hide, scores=scores)
            answers, counts = decoded[0], decoded[1]
            self._sync()
        finally:
            if watch is not None:
                watch.detach()
        names = {"soft": "latent_mas", "aligned": "latent_aligned", "random": "latent_random"}
        receipt = Receipt(names[mode], steps, counts, steps * len(roles), time.perf_counter() - start)
        if scores:
            receipt.details = decoded[2]
        return answers, receipt

    @torch.no_grad()
    def text_mas(self, questions, max_agent_tokens=256, max_new_tokens=512, agents=3, views=None,
                 solver_questions=None):
        """The text team. With more agents (C15) each Critic reads the latest plan and each
        Refiner the latest plan and critique, and its output becomes the latest plan, which
        the solver reads. With agents=3 this is cycle 9's Planner, Critic, Refiner team."""
        start = time.perf_counter()
        notes = [{} for _ in questions]
        totals = [0] * len(questions)
        self.capped = [0] * len(questions)  # subagents per question that hit max_agent_tokens
        for index, role in enumerate(chain_roles(agents)):
            seen = questions if views is None else views[index]
            prompts = [TEXT_PROMPTS[role].format(question=q, **n) for q, n in zip(seen, notes)]
            texts, counts = self.generate(prompts, max_agent_tokens)
            for n, text, row in zip(notes, texts, range(len(questions))):
                n[role] = text
                if role != "critic":
                    n["planner"] = n["refiner"] = text  # the latest plan
                totals[row] += counts[row]
                self.capped[row] += counts[row] >= max_agent_tokens
        solver = questions if solver_questions is None else solver_questions
        answers, counts = self.generate([TEXT_PROMPTS["solver"].format(question=q, **n) for q, n in zip(solver, notes)],
                                        max_new_tokens)
        self._sync()
        totals = [a + b for a, b in zip(totals, counts)]
        return answers, Receipt("text_mas", 0, totals, 0, time.perf_counter() - start)

    @torch.no_grad()
    def single(self, questions, max_new_tokens=512, scores=False):
        start = time.perf_counter()
        decoded = self.generate([SINGLE_PROMPT.format(question=q) for q in questions], max_new_tokens, scores=scores)
        self._sync()
        receipt = Receipt("single", 0, decoded[1], 0, time.perf_counter() - start)
        if scores:
            receipt.details = decoded[2]
        return decoded[0], receipt

    @torch.no_grad()
    def sample(self, questions, samples, temperature=0.7, max_new_tokens=512, rows=96, seed=0):
        """`samples` independent single answers per question, sampled at `temperature` (C15's
        vote baseline). Returns (one list of texts per question, receipt with the tokens
        summed per question). rows bounds the batch, so many samples fit in memory."""
        start = time.perf_counter()
        generator = torch.Generator(device=self.device).manual_seed(seed)
        flat = [q for q in questions for _ in range(samples)]
        texts, counts = [], []
        for begin in range(0, len(flat), rows):
            chunk = [SINGLE_PROMPT.format(question=q) for q in flat[begin:begin + rows]]
            out, n = self.decode(None, None, chunk, max_new_tokens, temperature=temperature, generator=generator)
            texts += out
            counts += n
        self._sync()
        grouped = [texts[i * samples:(i + 1) * samples] for i in range(len(questions))]
        totals = [sum(counts[i * samples:(i + 1) * samples]) for i in range(len(questions))]
        return grouped, Receipt("vote", 0, totals, 0, time.perf_counter() - start)

    def _sync(self):
        if str(self.device).startswith("cuda"):
            torch.cuda.synchronize()
