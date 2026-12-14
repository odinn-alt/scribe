"""Build the Quran, the Book of Enoch and the Book of Jubilees for Scribe, read verse by verse.

Usage:
    py -3 texts/build_sacred.py               # all three
    py -3 texts/build_sacred.py quran enoch   # some of them

Sources, all public domain:
- quran: Marmaduke Pickthall, The Meaning of the Glorious Koran (1930), taken from Project
  Gutenberg #16955, which sets three translations side by side; only Pickthall's lines are kept.
- enoch: R. H. Charles, The Book of Enoch (SPCK 1917), Project Gutenberg #77935. The editor's
  marks (brackets for added, corrupt or moved words) are removed so they are not read aloud;
  the words inside them are kept.
- jubilees: R. H. Charles, The Book of Jubilees (SPCK 1917), from Sefaria's copy of it.

Writes texts/build/<id>/index.json and book.json (gitignored, rebuilt on each machine).
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BUILD = os.path.join(HERE, "build")
UA = {"User-Agent": "Scribe text builder"}


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read().decode("utf-8")


def tidy(text: str) -> str:
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[〚〛⌜⌝‹›†‡\[\]=_]", "", text)
    text = re.sub(r"\s*--\s*", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"\s+([,.;:!?])", r"\1", text)


def roman(s: str) -> int:
    vals = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100}
    total = 0
    for a, b in zip(s, s[1:] + " "):
        total += -vals[a] if b != " " and vals[b] > vals[a] else vals[a]
    return total


def write(text_id: str, index: dict, book: dict) -> None:
    out = os.path.join(BUILD, text_id)
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "book.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(book, fh, ensure_ascii=False, separators=(",", ":"))
    index["books"] = [{k: book[k] for k in ("id", "name", "title", "order")} | {"chapters": len(book["chapters"])}]
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=1)
    verses = sum(len(c) for c in book["chapters"])
    print(f"{text_id}: {len(book['chapters'])} chapters, {verses} verses")


def quran() -> None:
    raw = fetch("https://www.gutenberg.org/cache/epub/16955/pg16955.txt").replace("\r", "")
    raw = raw.split("*** END OF THE PROJECT GUTENBERG")[0]
    chapters: list[list[dict]] = []
    names: list[str] = []
    for part in re.split(r"\n\s*Chapter (\d+):\s*\n", raw)[1:]:
        if part.strip().isdigit():
            continue
        head = re.search(r"^\s*(\S[^\n]*?)\s*\n\s*Total Verses", part, re.M)
        name = head.group(1) if head else ""
        m = re.match(r"(.*?)\s*\((.*)\)\s*$", name)
        if m:
            english = m.group(2).split(",")[0].title()
            english = re.sub(r"(?<=\s)(Of|The|And|In|At|To)\b", lambda w: w.group(1).lower(), english)
            name = m.group(1).title() if english.lower() == m.group(1).lower() else f"{m.group(1).title()}, {english}"
        names.append(name.replace("'S", "'s").replace("’S", "’s"))
        verses = []
        # Verses are numbered by their order: a few labels in the source are mistyped ("0.033").
        for vm in re.finditer(r"^\d{0,3}\.\d{1,3}\s*\n(.*?)(?=^\d{0,3}\.\d{1,3}\s*$|\Z)", part, re.M | re.S):
            p = re.search(r"^P: (.*?)(?=^\s*$|^S: |^Y: |\Z)", vm.group(1), re.M | re.S)
            if p:
                verses.append({"n": len(verses) + 1, "t": tidy(p.group(1))})
        chapters.append(verses)
    if len(chapters) != 114 or sum(map(len, chapters)) < 6200:
        sys.exit(f"quran: expected 114 suras and about 6236 verses, got {len(chapters)} and {sum(map(len, chapters))}")
    book = {"id": "book", "name": "The Quran", "title": "The Quran", "order": 1,
            "chapterTitles": names, "chapters": chapters}
    write("quran", {
        "id": "quran", "title": "The Quran", "author": "translated by Marmaduke Pickthall",
        "edition": "The Meaning of the Glorious Koran, translated by Marmaduke Pickthall (1930), public domain, from Project Gutenberg #16955",
        "unit": "verse", "coverHue": 160,
        "narration": {"opening": "The Quran. The Meaning of the Glorious Koran, translated by Marmaduke Pickthall.",
                      "chapterWord": "Surah", "bookEnd": "", "closing": "The end."},
    }, book)


def enoch() -> None:
    raw = fetch("https://www.gutenberg.org/cache/epub/77935/pg77935.txt").replace("\r", "")
    raw = raw.split("*** END OF THE PROJECT GUTENBERG")[0]
    body = raw[raw.index("\nI. 1. The words of the blessing of Enoch"):]
    body = body.split("\nFootnote")[0]
    # Where Charles prints the Ethiopic (E) and Greek (G^g, G^s) side by side, keep the Ethiopic:
    # it is the text the Ethiopian Church reads. A Greek block ends at the next "E" or at a line
    # less indented than its label.
    keep, skip_at = [], None
    for line in body.split("\n"):
        label, indent = line.strip(), len(line) - len(line.lstrip())
        if re.fullmatch(r"G(\^\w+)?|G\w", label):
            skip_at = indent
            continue
        if label == "E":
            skip_at = None
            continue
        if skip_at is not None:
            if not label or indent >= skip_at:
                continue
            skip_at = None
        keep.append(line)
    body = "\n".join(keep)
    # Line letters for lines Charles moved ("6_a._", " _b._"): keep the verse number only.
    body = re.sub(r"(\d+)_[a-z]\._", r"\1.", body)
    body = re.sub(r"(?<![\w.])_[a-z]\._", "", body)
    # Subsection headings inside a chapter ("LXXXIX. 1-9. _The Deluge..._") and headings over a
    # run of chapters ("VI-XI. _The Fall of the Angels..._"), which may wrap over lines.
    body = re.sub(r"^[ \t]+([IVXLC]+)\.[ \t]+\d[\d, -]*\.[ \t]+_[^_]+_[^\n]*$",
                  lambda m: f"\n§{roman(m.group(1))}§ ", body, flags=re.M)
    body = re.sub(r"^[ \t]+[IVXLC]+-[IVXLC]+\.[ \t]+[_=][^_=]+[_=][^\n]*$", "", body, flags=re.M)
    # Each chapter starts with "XX. 1." at the start of a line, or with only a heading line
    # ("   XX. _Names and Functions of the Seven Archangels._") before its verses.
    titles: dict[int, str] = {}
    def heading(m: re.Match) -> str:
        n = roman(m.group(1))
        titles[n] = tidy(m.group(2).strip("_=").rstrip("."))
        return f"\n§{n}§ "
    body = re.sub(r"^[ \t]+([IVXLC]+)\.[ \t]+(_[^_]+_|[A-Z][A-Z ,]+\.)[^\n]*$", heading, body, flags=re.M)
    body = re.sub(r"^[ \t]*([IVXLC]+)\. ", lambda m: f"§{roman(m.group(1))}§ ", body, flags=re.M)
    texts: dict[int, str] = {}
    for n, part in re.findall(r"§(\d+)§(.*?)(?=§\d+§|\Z)", body, re.S):
        texts[int(n)] = texts.get(int(n), "") + " " + part
    chapters: list[list[dict]] = []
    for n in sorted(texts):
        text = tidy(texts[n])
        cuts, last = [], 0
        for pm in re.finditer(r"(?:^|(?<=\s))(\d{1,3})\. (?=\S)", text):
            v = int(pm.group(1))
            if last < v <= last + 3:
                cuts.append((pm.start(), pm.end(), v))
                last = v
        if not cuts:
            cuts = [(0, 0, 1)]
        elif cuts[0][0] > 0 and cuts[0][2] > 1:
            # Words before "2." are verse 1, printed without its number.
            cuts.insert(0, (0, 0, 1))
        elif cuts[0][0] > 0:
            print(f"enoch {n}: dropped before verse 1: {text[:cuts[0][0]][:80]!r}")
        verses = []
        for j, (s0, e, v) in enumerate(cuts):
            t = text[e:cuts[j + 1][0] if j + 1 < len(cuts) else len(text)].strip()
            # A verse number out of order (a line Charles moved) is not read aloud.
            t = re.sub(r"(?:^|(?<=\s))\d{1,3}\. (?=[A-Z‘“(])", "", t)
            # Charles's superscript marks ("46^3", "9^d") and the printer's line at the end.
            t = re.sub(r"(\d+)\^(\d+)", r"\1:\2", t)
            t = re.sub(r"\s*\d*\^[a-z]\.?", "", t)
            t = t.split(" PRINTED IN GREAT BRITAIN")[0]
            # Section headings that close the chapter before them: "THE PARABLES. XXXVII-LXXI.",
            # "7-LV. Noachic Fragment on the first World Judgement.", "XCIII, XCI. 12-17. ..."
            t = re.sub(r"\s+[A-Z][A-Z ,.-]{6,}\.\s*\(?[IVXLC]+-[IVXLC]+\.?\)?\.?\s*$", "", t)
            t = re.sub(r"\s+(?:[IVXLC]+, )?(?:\d+|[IVXLC]+)-(?:\d+|[IVXLC]+)\.(?:\s+\d+-\d+\.)?(?:\s+[A-Z].*)?$", "", t)
            t = re.sub(r"\s+[IVXLC]+, [IVXLC]+\.(?:\s+\d+-\d+\.\s+.*)?$", "", t)
            if t:
                verses.append({"n": v, "t": t})
        chapters.append(verses)
    if sorted(texts) != list(range(1, 109)):
        print("enoch chapters missing:", sorted(set(range(1, 109)) - set(texts)), "extra:", sorted(set(texts) - set(range(1, 109))))
    if len(chapters) != 108:
        sys.exit(f"enoch: expected 108 chapters, got {len(chapters)}")
    book = {"id": "book", "name": "The Book of Enoch", "title": "The Book of Enoch", "order": 1,
            "chapterTitles": [titles.get(i + 1, "") for i in range(108)], "chapters": chapters}
    write("enoch", {
        "id": "enoch", "title": "The Book of Enoch", "author": "translated by R. H. Charles",
        "edition": "The Book of Enoch, translated by R. H. Charles (SPCK 1917), public domain, from Project Gutenberg #77935",
        "unit": "verse", "coverHue": 28,
        "narration": {"opening": "The Book of Enoch, translated by R. H. Charles.",
                      "chapterWord": "Chapter", "bookEnd": "", "closing": "The end."},
    }, book)


def jubilees() -> None:
    version = "english|The Book of Jubilees, trans. R. H. Charles. London [1917]"
    chapters: list[list[dict]] = []
    for c in range(1, 51):
        url = f"https://www.sefaria.org/api/v3/texts/Book_of_Jubilees.{c}?version={urllib.parse.quote(version)}"
        doc = json.loads(fetch(url))
        lines = doc["versions"][0]["text"]
        chapters.append([{"n": i + 1, "t": tidy(t)} for i, t in enumerate(lines) if tidy(t)])
    book = {"id": "book", "name": "The Book of Jubilees", "title": "The Book of Jubilees", "order": 1,
            "chapters": chapters}
    write("jubilees", {
        "id": "jubilees", "title": "The Book of Jubilees", "author": "translated by R. H. Charles",
        "edition": "The Book of Jubilees, translated by R. H. Charles (SPCK 1917), public domain, from Sefaria",
        "unit": "verse", "coverHue": 285,
        "narration": {"opening": "The Book of Jubilees, translated by R. H. Charles.",
                      "chapterWord": "Chapter", "bookEnd": "", "closing": "The end."},
    }, book)


BUILDERS = {"quran": quran, "enoch": enoch, "jubilees": jubilees}

if __name__ == "__main__":
    for name in sys.argv[1:] or list(BUILDERS):
        BUILDERS[name]()
