"""The memory layout and the question suffix every O1 arm shares. Standard library only.

The memory's records are cut into chunks of at most CAP tokens on every tokenizer that will
read them, and each chunk is wrapped as one L5 document (latent_transfer.data.doc_text), since
the L5 mappers were trained on documents of 384 tokens or fewer. Every arm reads the same
chunk documents, so arms differ only in how the memory's cache came to be.
"""
from latent_transfer.data import END, doc_text

ASSISTANT = "<|im_start|>assistant\n"
CAP = 384            # tokens per L5 document, the mappers' training limit
ANSWER_TOKENS = 48   # greedy budget per answer

KEY = ("The passage is a project memory, one record per line: id, entity, attribute, value, scope, status, "
       "earlier values, source lines. Services are named by entity, and their description records say what each "
       "one is. A current record is in force now, proposed was never adopted, superseded was replaced.")

HINTS = {
    "value": "Answer with the value only, copied exactly, nothing else.",
    "boolean": "Answer true or false only.",
    "integer": "Answer with one number only.",
    "list": "Answer with the items only, separated by commas.",
    "value or null": "Answer with the value only, or null if the memory does not record it.",
}

NO_MEMORY = "<|im_start|>user\nThere is no project memory."


def hint(fmt):
    """The format line for one checklist item; an unknown format is refused, not guessed."""
    if fmt not in HINTS:
        raise ValueError(f"unknown answer format {fmt!r}")
    return HINTS[fmt]


def question_body(question, fmt):
    """The question with its key and format line, no chat tokens: what a later user turn holds."""
    return f"{KEY}\n\nQuestion: {question.strip()}\n{hint(fmt)}"


def suffix(question, fmt):
    """The text after the memory when the question continues the memory's user turn."""
    return f"\n\n{question_body(question, fmt)}{END}\n{ASSISTANT}"


def chunks(records, counters, cap=CAP):
    """Cut rendered records into passages whose document text stays within `cap` tokens on
    every counter (a function text -> token count). Records are never split; a single record
    too long for one document is refused, since make_pair would silently truncate it."""
    out, current = [], []
    for record in records:
        if any(count(doc_text(record)) > cap for count in counters):
            raise ValueError(f"a record is longer than one {cap}-token document: {record[:60]!r}")
        trial = current + [record]
        if current and any(count(doc_text("\n".join(trial))) > cap for count in counters):
            out.append("\n".join(current))
            current = [record]
        else:
            current = trial
    if current:
        out.append("\n".join(current))
    return out


def documents(records, counters, cap=CAP):
    """The memory as L5 documents, in record order."""
    return [doc_text(part) for part in chunks(records, counters, cap)]


def answerers(questions, agents=3):
    """Round robin: which answerer agent asks each question (the team arms record it)."""
    if agents < 1:
        raise ValueError("a team needs at least one answerer")
    return {q["id"]: index % agents for index, q in enumerate(questions)}


def wrong_context(contexts, index):
    """The context whose memory the wrong-memory control reads: the next one by the same
    writer, cyclically. None when the writer has only this one context."""
    writer = contexts[index]["writer"]
    same = [i for i, c in enumerate(contexts) if c["writer"] == writer]
    if len(same) < 2:
        return None
    return same[(same.index(index) + 1) % len(same)]


def sealed_columns(memory_tokens, header_tokens, thought_tokens, close_tokens):
    """The 0/1 hide row of the sealed team (C15): the memory and the writer's turn header are
    hidden; its latent thoughts and turn-closing tokens stay visible to the answerers."""
    hidden = memory_tokens + header_tokens
    return [1] * hidden + [0] * (thought_tokens + close_tokens)
