"""Build the English word list Scribe uses for words broken at a line end in short PDFs.

Usage:
    py -3 texts/build_words.py

Source: the US English Hunspell dictionary from LibreOffice (based on SCOWL, permissive licences,
see the README in that folder). Writes texts/build/_words.txt, one lower-case word per line
(gitignored, rebuilt on each machine). Without it, Scribe joins such words as before.
"""
from __future__ import annotations

import os
import urllib.request

URL = "https://raw.githubusercontent.com/LibreOffice/dictionaries/master/en/en_US.dic"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "build", "_words.txt")


def main() -> None:
    req = urllib.request.Request(URL, headers={"User-Agent": "Scribe text builder"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        lines = resp.read().decode("utf-8", "replace").splitlines()[1:]
    words = sorted({w.split("/")[0].strip().lower() for w in lines if w.split("/")[0].strip().isalpha()})
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(words) + "\n")
    print(f"wrote {len(words)} words")


if __name__ == "__main__":
    main()
