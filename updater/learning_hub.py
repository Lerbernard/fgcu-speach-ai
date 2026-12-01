"""
The Learning Hub page: hours and the tutoring schedule per program.

The page keeps the schedule in tabs (one table per program: course, times).
Plain page-to-Markdown loses which tab a table came from, so this source
rebuilds the file from the tables: one entry per course with its programs,
course code and times, plus a by-program list. The course codes come from
the course schedule files of the term the page names. The fellows list is
not on the page any more, so the section of that name in the current file
is carried over unchanged.
"""
import os
import re

from bs4 import BeautifulSoup

from common import DATA, abs_path, read_text, write_text, sha, now_iso

SOURCE = "learning_hub"
FELLOWS_HEADING = "## Learning Hub Student Fellows"
_ABBREV = {"sci": "science", "environ": "environmental", "chem": "chemistry",
           "eng": "engineering", "intro": "intro", "&": "and"}


def norm(s):
    s = re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()
    return re.sub(r" ([.,;:])(?=\s|$)", r"\1", s)   # "wceinfo@fgcu.edu ." from get_text(" ")


def _words(title):
    t = norm(title).lower().replace("/", " ").replace("&", " & ")
    return [_ABBREV.get(w, w) for w in re.findall(r"[a-z]+|&", t) if w not in ("and", "&")]


def parse_page(soup):
    """(intro paragraphs, term label, [(program, [(course, [time lines])])])."""
    intro = []
    for p in soup.select("div.twothirds p, section.two-thirds-container p"):
        text = norm(p.get_text(" "))
        if text and text not in intro:
            intro.append(text)
    term = ""
    for p in soup.find_all("p"):
        m = re.search(r"Supported Courses\s*-\s*(.+)", norm(p.get_text(" ")))
        if m:
            term = m.group(1).strip()
            break
    programs = []
    tabs = soup.select_one("section.horizontaltabs")
    if tabs is None:
        return intro, term, programs
    labels = {a["href"].lstrip("#"): norm(a.get_text())
              for a in tabs.select("ul.nav-tabs a[href^='#']") if a["href"].strip("#")}
    for pane in tabs.select("div.tab-pane[id]"):
        label = labels.get(pane["id"])
        if not label:
            continue
        rows = []
        for tr in pane.select("tbody tr"):
            cells = tr.find_all("td")
            if len(cells) < 2:
                continue
            course = norm(cells[0].get_text(" "))
            lines = [norm(p.get_text(" ")) for p in cells[1].find_all("p")] or [norm(cells[1].get_text(" "))]
            lines = [re.sub(r"\s*:\s*", ": ", ln, count=1) for ln in lines if ln]
            if course and lines:
                rows.append((course, lines))
        if rows:
            programs.append((label, rows))
    return intro, term, programs


def course_titles(term):
    """{code: title} from the schedule files of `term` (e.g. "Fall 2026")."""
    folder = os.path.join(DATA, "courses", "courses", "courses_" + term.replace(" ", "_"))
    out = {}
    if not os.path.isdir(folder):
        return out
    rx = re.compile(r"^# ([A-Z]{3} \d{4}[A-Z]?) — (.+?) — ")
    for root, _, files in os.walk(folder):
        for fn in files:
            if fn.endswith(".md"):
                with open(os.path.join(root, fn), encoding="utf-8", errors="ignore") as f:
                    m = rx.match(f.readline())
                if m:
                    out[m.group(1)] = m.group(2)
    return out


def match_code(course, titles):
    """The code whose title is the page's course name, or contains all of its
    words with the fewest extra ones. None when that is ambiguous."""
    want = _words(course)
    if not want:
        return None
    best, best_extra, tied = None, None, False
    for code, title in titles.items():
        have = _words(title)
        if not all(w in have for w in want):
            continue
        extra = len(have) - len(want)
        if best_extra is None or extra < best_extra:
            best, best_extra, tied = code, extra, False
        elif extra == best_extra and code != best:
            tied = True
    return None if tied else best


def render(intro, term, programs, titles, fellows, url):
    courses = {}            # course -> {"programs": [...], "times": {program: lines}}
    for label, rows in programs:
        for course, lines in rows:
            c = courses.setdefault(course, {"programs": [], "times": {}})
            c["programs"].append(label)
            c["times"][label] = lines
    codes = {course: match_code(course, titles) for course in courses}

    def name(course):
        return f"{course} ({codes[course]})" if codes[course] else course

    L = [f"<!-- source: {url} -->", "", "# The Learning Hub", ""]
    for p in intro:
        L += [p, ""]
    L += [f"## Courses and Classes the Learning Hub Supports ({term})", ""]
    L += [f"In {term} the Learning Hub supports these courses: "
          + ", ".join(name(c) for c in courses) + ".", ""]
    L += ["The Learning Hub currently offers help and tutoring with the following courses and "
          "classes. These are the classes the Learning Hub helps students with, and the times "
          "help is available:", ""]
    for course, c in courses.items():
        progs = c["programs"]
        area = ("areas: " if len(progs) > 1 else "area: ") + ", ".join(progs)
        groups = {}         # times -> programs with those times, in page order
        for p in progs:
            groups.setdefault(tuple(c["times"][p]), []).append(p)
        if len(groups) == 1:
            when = "Help available " + "; ".join(next(iter(groups))) + "."
        else:
            when = " ".join(f"For {' and '.join(ps)} students, help is available " + "; ".join(t) + "."
                            for t, ps in groups.items())
        L += [f"**{name(course)}**: {area}. {when}", ""]
    L += ["## Quick Reference by Program", "",
          f"These are the classes and courses the Learning Hub helps students with in {term}, "
          "grouped by program:", ""]
    for label, rows in programs:
        L += [f"{label} courses and classes supported: " + ", ".join(name(c) for c, _ in rows) + ".", ""]
    if fellows:
        L += [fellows.strip(), ""]
    return "\n".join(L).rstrip() + "\n"


def fellows_section(text):
    """The fellows section of the current file, which the page no longer has."""
    if not text or FELLOWS_HEADING not in text:
        return ""
    rest = text[text.index(FELLOWS_HEADING):]
    nxt = re.search(r"\n## ", rest[len(FELLOWS_HEADING):])
    return rest[: len(FELLOWS_HEADING) + nxt.start()] if nxt else rest


def run(manifest, state, fetch, report, dry_run=False, limit=None):
    cfg = manifest.get("learning_hub")
    if not cfg:
        return
    st = state.setdefault(SOURCE, {})
    try:
        r = fetch.get(cfg["url"])
        r.raise_for_status()
    except Exception as e:
        report.error(SOURCE, f"{type(e).__name__}: {e}")
        return
    intro, term, programs = parse_page(BeautifulSoup(r.text, "html.parser"))
    st["last_checked"] = now_iso()
    if not programs or not term:
        # a redesign or an error page: keep the file and say so
        report.warn(SOURCE, f"no schedule tables or term found on {cfg['url']}; {cfg['path']} kept as-is")
        return
    path = abs_path(cfg["path"])
    old = read_text(path)
    titles = course_titles(term)
    text = render(intro, term, programs, titles, fellows_section(old), cfg["url"])
    n = sum(len(rows) for _, rows in programs)
    missing = sorted({c for _, rows in programs for c, _ in rows if not match_code(c, titles)})
    report.summary_line(SOURCE, f"{term}: {n} course rows in {len(programs)} programs"
                        + (f"; no course code found for: {', '.join(missing)}" if missing else ""))
    if old is not None and sha(old.rstrip()) == sha(text.rstrip()):
        report.unchanged(SOURCE)
        return
    if not dry_run:
        write_text(path, text)
    st["last_changed"] = now_iso()
    report.written(SOURCE, cfg["path"], "updated" if old is not None else "new")
