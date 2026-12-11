"""Build the Catholic Bible text Scribe reads from.

Usage:
    py -3 texts/build_bible.py            # downloads from ebible.org
    py -3 texts/build_bible.py --zip PATH # uses a zip you already have

Source: World English Bible (Catholic), ebible.org id `eng-web-c`, public domain.
Writes texts/build/bible/index.json and one JSON file per book, in Catholic canon order
(73 books). Text is not changed except that the square brackets marking the Greek
additions in Esther and Daniel are removed so they are not read aloud.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import urllib.request
import zipfile
from collections import OrderedDict

URL = "https://ebible.org/Scriptures/eng-web-c_vpl.zip"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "build", "bible")

# (source code, name, testament) in Catholic canon order.
BOOKS = [
    ("GEN", "Genesis", "OT"), ("EXO", "Exodus", "OT"), ("LEV", "Leviticus", "OT"),
    ("NUM", "Numbers", "OT"), ("DEU", "Deuteronomy", "OT"), ("JOS", "Joshua", "OT"),
    ("JDG", "Judges", "OT"), ("RUT", "Ruth", "OT"), ("1SA", "1 Samuel", "OT"),
    ("2SA", "2 Samuel", "OT"), ("1KI", "1 Kings", "OT"), ("2KI", "2 Kings", "OT"),
    ("1CH", "1 Chronicles", "OT"), ("2CH", "2 Chronicles", "OT"), ("EZR", "Ezra", "OT"),
    ("NEH", "Nehemiah", "OT"), ("TOB", "Tobit", "OT"), ("JDT", "Judith", "OT"),
    ("ESG", "Esther", "OT"), ("1MA", "1 Maccabees", "OT"), ("2MA", "2 Maccabees", "OT"),
    ("JOB", "Job", "OT"), ("PSA", "Psalms", "OT"), ("PRO", "Proverbs", "OT"),
    ("ECC", "Ecclesiastes", "OT"), ("SOL", "Song of Songs", "OT"), ("WIS", "Wisdom", "OT"),
    ("SIR", "Sirach", "OT"), ("ISA", "Isaiah", "OT"), ("JER", "Jeremiah", "OT"),
    ("LAM", "Lamentations", "OT"), ("BAR", "Baruch", "OT"), ("EZE", "Ezekiel", "OT"),
    ("DNG", "Daniel", "OT"), ("HOS", "Hosea", "OT"), ("JOE", "Joel", "OT"),
    ("AMO", "Amos", "OT"), ("OBA", "Obadiah", "OT"), ("JON", "Jonah", "OT"),
    ("MIC", "Micah", "OT"), ("NAH", "Nahum", "OT"), ("HAB", "Habakkuk", "OT"),
    ("ZEP", "Zephaniah", "OT"), ("HAG", "Haggai", "OT"), ("ZEC", "Zechariah", "OT"),
    ("MAL", "Malachi", "OT"),
    ("MAT", "Matthew", "NT"), ("MAR", "Mark", "NT"), ("LUK", "Luke", "NT"),
    ("JOH", "John", "NT"), ("ACT", "Acts", "NT"), ("ROM", "Romans", "NT"),
    ("1CO", "1 Corinthians", "NT"), ("2CO", "2 Corinthians", "NT"), ("GAL", "Galatians", "NT"),
    ("EPH", "Ephesians", "NT"), ("PHI", "Philippians", "NT"), ("COL", "Colossians", "NT"),
    ("1TH", "1 Thessalonians", "NT"), ("2TH", "2 Thessalonians", "NT"), ("1TI", "1 Timothy", "NT"),
    ("2TI", "2 Timothy", "NT"), ("TIT", "Titus", "NT"), ("PHM", "Philemon", "NT"),
    ("HEB", "Hebrews", "NT"), ("JAM", "James", "NT"), ("1PE", "1 Peter", "NT"),
    ("2PE", "2 Peter", "NT"), ("1JO", "1 John", "NT"), ("2JO", "2 John", "NT"),
    ("3JO", "3 John", "NT"), ("JUD", "Jude", "NT"), ("REV", "Revelation", "NT"),
]
TESTAMENT = {"OT": "Old Testament", "NT": "New Testament"}


def read_vpl(zip_bytes: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        name = next(n for n in z.namelist() if n.endswith("_vpl.txt"))
        return z.read(name).decode("utf-8-sig")


def parse(text: str) -> dict[str, "OrderedDict[int, list[tuple[int, str]]]"]:
    books: dict = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(" ", 2)
        if len(parts) < 3:
            continue  # verse number with no text (omitted in this edition, e.g. Matthew 17:21)
        code, ref, verse_text = parts
        ch, vs = ref.split(":")
        verse_text = verse_text.replace("[", "").replace("]", "").strip()
        if not verse_text:
            continue
        books.setdefault(code, OrderedDict()).setdefault(int(ch), []).append((int(vs), verse_text))
    return books


# How a narrator announces each book, as audio Bibles do.
TITLES = {
    "gen": "The Book of Genesis",
    "exo": "The Book of Exodus",
    "lev": "The Book of Leviticus",
    "num": "The Book of Numbers",
    "deu": "The Book of Deuteronomy",
    "jos": "The Book of Joshua",
    "jdg": "The Book of Judges",
    "rut": "The Book of Ruth",
    "1sa": "The First Book of Samuel",
    "2sa": "The Second Book of Samuel",
    "1ki": "The First Book of Kings",
    "2ki": "The Second Book of Kings",
    "1ch": "The First Book of Chronicles",
    "2ch": "The Second Book of Chronicles",
    "ezr": "The Book of Ezra",
    "neh": "The Book of Nehemiah",
    "tob": "The Book of Tobit",
    "jdt": "The Book of Judith",
    "esg": "The Book of Esther",
    "1ma": "The First Book of Maccabees",
    "2ma": "The Second Book of Maccabees",
    "job": "The Book of Job",
    "psa": "The Book of Psalms",
    "pro": "The Book of Proverbs",
    "ecc": "The Book of Ecclesiastes",
    "sol": "The Song of Songs",
    "wis": "The Book of Wisdom",
    "sir": "The Book of Sirach",
    "isa": "The Book of the Prophet Isaiah",
    "jer": "The Book of the Prophet Jeremiah",
    "lam": "The Book of Lamentations",
    "bar": "The Book of Baruch",
    "eze": "The Book of the Prophet Ezekiel",
    "dng": "The Book of the Prophet Daniel",
    "hos": "The Book of the Prophet Hosea",
    "joe": "The Book of the Prophet Joel",
    "amo": "The Book of the Prophet Amos",
    "oba": "The Book of the Prophet Obadiah",
    "jon": "The Book of the Prophet Jonah",
    "mic": "The Book of the Prophet Micah",
    "nah": "The Book of the Prophet Nahum",
    "hab": "The Book of the Prophet Habakkuk",
    "zep": "The Book of the Prophet Zephaniah",
    "hag": "The Book of the Prophet Haggai",
    "zec": "The Book of the Prophet Zechariah",
    "mal": "The Book of the Prophet Malachi",
    "mat": "The Gospel According to Matthew",
    "mar": "The Gospel According to Mark",
    "luk": "The Gospel According to Luke",
    "joh": "The Gospel According to John",
    "act": "The Acts of the Apostles",
    "rom": "The Letter of Paul to the Romans",
    "1co": "The First Letter of Paul to the Corinthians",
    "2co": "The Second Letter of Paul to the Corinthians",
    "gal": "The Letter of Paul to the Galatians",
    "eph": "The Letter of Paul to the Ephesians",
    "phi": "The Letter of Paul to the Philippians",
    "col": "The Letter of Paul to the Colossians",
    "1th": "The First Letter of Paul to the Thessalonians",
    "2th": "The Second Letter of Paul to the Thessalonians",
    "1ti": "The First Letter of Paul to Timothy",
    "2ti": "The Second Letter of Paul to Timothy",
    "tit": "The Letter of Paul to Titus",
    "phm": "The Letter of Paul to Philemon",
    "heb": "The Letter to the Hebrews",
    "jam": "The Letter of James",
    "1pe": "The First Letter of Peter",
    "2pe": "The Second Letter of Peter",
    "1jo": "The First Letter of John",
    "2jo": "The Second Letter of John",
    "3jo": "The Third Letter of John",
    "jud": "The Letter of Jude",
    "rev": "The Book of Revelation",
}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--zip", help="path to eng-web-c_vpl.zip instead of downloading")
    args = ap.parse_args(argv)

    if args.zip:
        with open(args.zip, "rb") as fh:
            data = fh.read()
    else:
        print("downloading " + URL)
        with urllib.request.urlopen(URL, timeout=120) as resp:
            data = resp.read()
    books = parse(read_vpl(data))

    missing = [c for c, _, _ in BOOKS if c not in books]
    extra = sorted(set(books) - {c for c, _, _ in BOOKS})
    if missing or extra:
        print(f"source does not match the 73-book list. missing={missing} extra={extra}")
        return 1

    os.makedirs(OUT, exist_ok=True)
    index = {
        "id": "bible",
        "title": "Bible",
        "edition": "World English Bible (Catholic), public domain, from eBible.org",
        "unit": "verse",
        "perspective": "Catholic",
        # Read by the narrator (app/narration.js). Any text can set these; all are optional.
        "narration": {
            "opening": "The Holy Bible. The World English Bible, Catholic Edition.",
            "sections": True,           # announce "The Old Testament", "The New Testament"
            "chapterWord": {"psa": "Psalm", "*": "Chapter"},
            "bookEnd": "Here ends {title}.",
            "closing": "The end.",
        },
        "books": [],
    }
    verses_total = 0
    for order, (code, name, t) in enumerate(BOOKS, start=1):
        chapters = books[code]
        book_id = code.lower()
        doc = {
            "id": book_id,
            "name": name,
            "title": TITLES[book_id],
            "order": order,
            "section": TESTAMENT[t],
            "chapters": [[{"n": n, "t": txt} for n, txt in chapters[ch]] for ch in sorted(chapters)],
        }
        verses_total += sum(len(c) for c in doc["chapters"])
        with open(os.path.join(OUT, f"{book_id}.json"), "w", encoding="utf-8", newline="\n") as fh:
            json.dump(doc, fh, ensure_ascii=False, separators=(",", ":"))
        index["books"].append({"id": book_id, "name": name, "title": TITLES[book_id], "order": order,
                               "section": TESTAMENT[t], "chapters": len(doc["chapters"])})
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=1)
    ot = sum(1 for b in index["books"] if b["section"] == "Old Testament")
    print(f"wrote {len(index['books'])} books ({ot} Old Testament, {len(index['books']) - ot} New Testament), "
          f"{verses_total} verses to {os.path.relpath(OUT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
