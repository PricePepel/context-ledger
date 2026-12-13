"""The latent team's prompts and role order (M2c, C15). Moved out of team.py unchanged (card H18),
so they can be read without torch; team.py re-exports every name."""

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
