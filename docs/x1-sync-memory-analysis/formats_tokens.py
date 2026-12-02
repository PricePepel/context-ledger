"""Real token counts for the format dump written by `node formats.mjs <folder>`.

Usage: python formats_tokens.py <dump folder> <tokenizer.json>
Any Hugging Face `tokenizer.json` works; counts differ a little between tokenizers, the ratios much less.
"""
import glob
import json
import os
import sys

from tokenizers import Tokenizer


def main(folder, tok_path):
    tok = Tokenizer.from_file(tok_path)
    idx = json.load(open(os.path.join(folder, "index.json"), encoding="utf-8"))
    totals = []
    for i, name in enumerate(idx["names"]):
        n = 0
        for path in glob.glob(os.path.join(folder, f"{i}__*.txt")):
            n += len(tok.encode(open(path, encoding="utf-8").read(), add_special_tokens=False).ids)
        totals.append((name, n))
    base = dict(totals)["JSON, one record per line"]
    print("| Format | Tokens per record | Tokens per memory | Against JSON lines |")
    print("| --- | --- | --- | --- |")
    for name, n in totals:
        print(f"| {name} | {n / idx['records']:.1f} | {n / idx['memories']:,.0f} | {100 * n / base:.0f}% |")


if __name__ == "__main__":
    main(*sys.argv[1:])
