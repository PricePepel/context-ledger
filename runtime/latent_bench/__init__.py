"""O1: open models sharing a project memory (docs/evals.md, "O1 — Open models sharing project memory").

prompts.py holds the layout and the question suffix every arm shares (standard library only),
arms.py the torch arms (text, latent team, mapper bridge), keeper_vllm.py the Qwen2.5-7B-AWQ
arms, and run.py the command line. Grading is in evals/openbench/ (Node, X1's own grader).
"""
