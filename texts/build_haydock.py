"""Build the Haydock Catholic Bible Commentary (1859) as notes keyed by book, chapter and verse.

Usage:
    py -3 texts/build_haydock.py            # downloads the EPUB from isidore.co
    py -3 texts/build_haydock.py --epub PATH

The 1859 commentary is public domain; this EPUB transcription is fetched onto your own machine
and the output goes to texts/build/haydock/ (gitignored). Neither is committed.

Haydock follows the Douay-Rheims: older book names (1 Kings = 1 Samuel, Paralipomenon =
Chronicles, ...) and Vulgate psalm numbers. Both are mapped to the modern names and Hebrew psalm
numbers the World English Bible uses. Verse numbers in the Psalms can be off by one (Douay counts
the title as verse 1), so the server reads notes from a small window around the verse.
"""
from __future__ import annotations

import argparse
import html
import io
import json
import os
import re
import sys
import urllib.request
import zipfile

URL = ("https://isidore.co/calibre/legacy/get/EPUB/3948/CalibreLibrary/"
       "Haydock%20Catholic%20Bible%20Comment%20-%20Haydock%2C%20George%20Leo_3948.epub")
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "build", "haydock")

# Douay-Rheims heading -> book id used by build_bible.py
BOOKS = {
    "GENESIS": "gen", "EXODUS": "exo", "LEVITICUS": "lev", "NUMBERS": "num", "DEUTERONOMY": "deu",
    "JOSUE": "jos", "JUDGES": "jdg", "RUTH": "rut", "1 KINGS": "1sa", "2 KINGS": "2sa",
    "3 KINGS": "1ki", "4 KINGS": "2ki", "1 PARALIPOMENON": "1ch", "2 PARALIPOMENON": "2ch",
    "1 ESDRAS": "ezr", "2 ESDRAS": "neh", "TOBIAS": "tob", "JUDITH": "jdt", "ESTHER": "esg",
    "JOB": "job", "PSALM": "psa", "PROVERBS": "pro", "ECCLESIASTES": "ecc",
    "CANTICLE OF CANTICLES": "sol", "WISDOM": "wis", "ECCLESIASTICUS": "sir", "ISAIAS": "isa",
    "JEREMIAS": "jer", "LAMENTATIONS": "lam", "BARUCH": "bar", "EZECHIEL": "eze", "DANIEL": "dng",
    "OSEE": "hos", "JOEL": "joe", "AMOS": "amo", "ABDIAS": "oba", "JONAS": "jon", "MICHEAS": "mic",
    "NAHUM": "nah", "HABACUC": "hab", "SOPHONIAS": "zep", "AGGEUS": "hag", "ZACHARIAS": "zec",
    "MALACHIAS": "mal", "1 MACHABEES": "1ma", "2 MACHABEES": "2ma",
    "MATTHEW": "mat", "MARK": "mar", "LUKE": "luk", "JOHN": "joh", "ACTS": "act", "ROMANS": "rom",
    "1 CORINTHIANS": "1co", "2 CORINTHIANS": "2co", "GALATIANS": "gal", "EPHESIANS": "eph",
    "PHILIPPIANS": "phi", "COLOSSIANS": "col", "1 THESSALONIANS": "1th", "2 THESSALONIANS": "2th",
    "1 TIMOTHY": "1ti", "2 TIMOTHY": "2ti", "TITUS": "tit", "PHILEMON": "phm", "HEBREWS": "heb",
    "JAMES": "jam", "1 PETER": "1pe", "2 PETER": "2pe", "1 JOHN": "1jo", "2 JOHN": "2jo",
    "3 JOHN": "3jo", "JUDE": "jud", "APOCALYPSE": "rev",
}


def psalm_hebrew(n: int) -> list[int]:
    """Vulgate/Douay psalm number -> Hebrew psalm number(s) its notes apply to."""
    if n <= 8 or n >= 148:
        return [n]
    if n == 9:
        return [9, 10]
    if n <= 112:
        return [n + 1]
    if n == 113:
        return [114, 115]
    if n in (114, 115):
        return [116]
    if n <= 145:
        return [n + 1]
    return [147]  # 146 and 147


HEAD = re.compile(r'<p class="lang-en1[78]"[^>]*>(.*?)</p>', re.S)
PARA = re.compile(r"<p[^>]*>(.*?)</p>", re.S)
VER = re.compile(r"^Ver\.\s*(\d+)(?:\s*[-,]\s*(\d+))?\.?\s*")


def clean(fragment: str) -> str:
    t = html.unescape(re.sub(r"<[^>]+>", "", fragment))
    return re.sub(r"\s+", " ", t).strip()


def parse(epub: bytes) -> dict:
    z = zipfile.ZipFile(io.BytesIO(epub))
    doc = "".join(z.read(n).decode("utf-8") for n in sorted(z.namelist()) if n.endswith(".html"))
    books: dict = {}
    current = None  # (book id, [hebrew chapters])
    for m in PARA.finditer(doc):
        raw = m.group(0)
        text = clean(m.group(1))
        if not text:
            continue
        if HEAD.match(raw):
            hm = re.match(r"^(.*?)\s+(\d+)$", text)
            if hm and hm.group(1).strip().upper() in BOOKS:
                book = BOOKS[hm.group(1).strip().upper()]
                n = int(hm.group(2))
                chapters = psalm_hebrew(n) if book == "psa" else [n]
                current = (book, chapters)
                for ch in chapters:
                    books.setdefault(book, {}).setdefault(str(ch), [])
                continue
        if current is None:
            continue
        book, chapters = current
        vm = VER.match(text)
        for ch in chapters:
            notes = books[book][str(ch)]
            if vm:
                a = int(vm.group(1))
                b = int(vm.group(2)) if vm.group(2) and int(vm.group(2)) >= a else a
                notes.append({"from": a, "to": b, "t": text[vm.end():]})
            elif notes:
                notes[-1]["t"] += " " + text  # continuation of the previous note
            else:
                notes.append({"from": 0, "to": 0, "t": text})  # chapter introduction
    return books


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--epub", help="path to the EPUB instead of downloading")
    args = ap.parse_args(argv)
    if args.epub:
        with open(args.epub, "rb") as fh:
            data = fh.read()
    else:
        print("downloading the Haydock EPUB from isidore.co")
        req = urllib.request.Request(URL, headers={"User-Agent": "scribe-text-builder"})
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = resp.read()
    books = parse(data)
    missing = sorted(set(BOOKS.values()) - set(books))
    if missing:
        print(f"books missing from the commentary: {missing}")
        return 1
    os.makedirs(OUT, exist_ok=True)
    notes = 0
    for book, chapters in books.items():
        notes += sum(len(v) for v in chapters.values())
        with open(os.path.join(OUT, f"{book}.json"), "w", encoding="utf-8", newline="\n") as fh:
            json.dump(chapters, fh, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT, "about.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump({"id": "haydock", "title": "Haydock Catholic Bible Commentary (1859)", "for": "bible"}, fh)
    print(f"wrote {len(books)} books, {notes} notes to {os.path.relpath(OUT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
