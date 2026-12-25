"""
Puts videos in the order to watch them, and says why.

Only two things are trusted. A number in the titles of a series, such as "Chapter 3", gives its order. In other
videos, what the speaker says about an earlier or later video does: "last time we built a small network".
Shared words, sentence vectors and the answer model were tried too. On courses with a known order they were
hardly better than guessing, so a video without such a sign is left out of the paths.
"""

from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass, field
import json
import math
import re
import threading
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from textora_engine.db.connection import DatabaseBackend
from textora_engine.domain.entities import JobState
from textora_engine.search.text import SENTENCE_END, split_words

NUMBER_WORDS = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve")
UNITS = {
    "chapter": "chapter", "ch": "chapter", "episode": "episode", "ep": "episode", "part": "part", "pt": "part",
    "lecture": "lecture", "lec": "lecture", "lesson": "lesson", "video": "video", "tutorial": "tutorial",
    "module": "module", "unit": "unit", "week": "week", "day": "day", "class": "class", "session": "session",
}
SEASON = re.compile(r"\bs(\d{1,2}) ?e(\d{1,3})\b", re.I)
NUMBERED = re.compile(rf"\b({'|'.join(UNITS)})\b[ .:#]*(\d{{1,3}}|{'|'.join(NUMBER_WORDS)})\b(?![.,]?\d)", re.I)
HASH = re.compile(r"(?<!\w)#(\d{1,3})\b")
# "01 Vectors" and "3. Matrices", but not "10 tips" or "2024 in review"
LEADING = re.compile(r"^(?:(0\d{1,2})\b|(\d{1,3}) ?[.):-](?!\d))")
SEPARATOR = re.compile(r"\s[-–—]\s|[|:,()\[\]•]")

SPOKEN_UNITS = "video|chapter|episode|lesson|lecture|part|week|time|session|class|tutorial|section"
SOME = "(?:(?:few|couple of|couple|two|three) )?"
# "One last time" is not about a video, and "the last video of this series" is the one at its end
BACK = re.compile(
    rf"\b(?<!one )(?<!the )last times?\b|\b(?!last time)(?:last|previous|earlier) {SOME}(?:{SPOKEN_UNITS})s?\b(?! (?:of|in) (?:this|the|our|my) )",
    re.I,
)
AHEAD = re.compile(rf"\b(?:next|coming|upcoming|later|future) {SOME}(?:{SPOKEN_UNITS})s?\b", re.I)
# In a numbered series these mean exactly one video. "Last time" and "last week" can mean anything
DIRECTLY_BEFORE = re.compile(
    r"\b(?<!a )(?:last|previous) (?:video|chapter|episode|lesson|lecture)\b(?! (?:of|in) (?:this|the|our|my) )", re.I
)
SPOKEN_NUMBER = re.compile(rf"\b(chapter|episode|part|lecture|lesson|video|week|day) (\d{{1,3}}|{'|'.join(NUMBER_WORDS)})\b", re.I)
# Speakers of a series that is numbered with "#5" call it by one of these
HASH_UNITS = ("video", "episode", "part", "lesson", "lecture")

# How much is read around the words that point to another video
BEFORE, AFTER = 90, 170
# Measured on four English courses with 57 videos whose order is known, without the numbers in their titles, and
# on 600 random parts and mixtures of them with 3 to 15 videos. The best video for a reference must be this much
# better than the second best, in standard deviations. A link needs at least MIN_LINK of that in total, and the
# speaker must use words of the other title. Without this, a reference to a video that is not in the library finds
# another one. About 94 of 100 links then pointed the right way
MIN_MARGIN = 0.5
MIN_LINK = 2.5
MIN_TITLE_WORDS = 2
# Two videos about one subject share at least this much of their words
MIN_LIKENESS = 0.35
# These say nothing about the subject. Only English, like the references above
COMMON_WORDS = frozenset("""
    about actually after again all always and another any are around back because been before being between both but
    call called can chapter come could did different doesn doing don done down each episode even every example first
    for from get give goes going gonna good got had has have her here him his how into isn its just kind know last let
    like little look lot make many maybe mean means might more most much need never new next not now off okay one only
    other our out over part point really right said same say second see series she should show some something start
    still such take talk talked than that the their them then there these they thing things think this those three
    through time two use used using very video want was way well were what when where which while who why will with
    would yeah yes you your
""".split())
STEM = 7
MIN_WORD = 3
COMMON_STEMS = frozenset(w[:STEM] for w in COMMON_WORDS)
MAX_REASONS = 3


@dataclass(frozen=True)
class Number:
    """A place in a series: "Chapter 3" is ("chapter", (3,))."""

    unit: str
    value: Tuple[int, ...]
    # What the title says next to the number, and in its other parts
    beside: str
    others: Tuple[str, ...]
    first: bool


@dataclass
class Cue:
    back: bool
    start: float
    text: str
    context: str


@dataclass
class Video:
    id: int
    job_id: str
    title: str
    text: str = ""
    # Where each spoken line begins in the text, and when it is said
    offsets: List[int] = field(default_factory=list)
    times: List[float] = field(default_factory=list)


def _plain(text: str) -> str:
    return " ".join(w.text for w in split_words(text))


def _value(text: str) -> int:
    return int(text) if text.isdigit() else NUMBER_WORDS.index(text.lower()) + 1


def read_number(title: str) -> Optional[Number]:
    """Read which place in a series a title gives, if it gives one."""
    title = " ".join(title.replace("_", " ").split())
    match = SEASON.search(title)
    if match:
        unit, value = "season", (int(match[1]), int(match[2]))
    else:
        # A series is often named at the end, so the last number is its number
        match = max(NUMBERED.finditer(title), key=lambda m: m.start(), default=None)
        if match:
            unit, value = UNITS[match[1].lower()], (_value(match[2]),)
        else:
            match = HASH.search(title) or LEADING.search(title)
            if not match:
                return None
            unit, value = ("#" if match.re is HASH else "leading"), (int(next(g for g in match.groups() if g)),)

    parts, at = [], 0
    for cut in [*SEPARATOR.finditer(title), None]:
        end = cut.start() if cut else len(title)
        if at <= match.end() and end >= match.start():
            # The part with the number. A separator inside it, as in "Lecture: 3", belongs to it
            before, after = title[at:max(at, match.start())], title[min(match.end(), end):end]
            beside = " ".join(f"{before} {after}".split())
        else:
            parts.append(title[at:end].strip())
        at = cut.end() if cut else end
    return Number(unit, value, beside, tuple(p for p in parts if _plain(p)), match.start() == 0)


def group_series(numbers: Dict[int, Number]) -> List[Tuple[str, List[int]]]:
    """Find the numbered titles that belong together. Returns the name of each series and its videos in order."""
    left, found = dict(numbers), []

    def take(groups: Dict[Any, List[int]], unique: bool = False) -> None:
        for key, ids in sorted(groups.items(), key=lambda g: (-len(g[1]), str(g[0]))):
            ids = [i for i in ids if i in left]
            values = {left[i].value for i in ids}
            # The same number many times means that these are several series
            if len(values) < 2 or (unique and len(values) < len(ids)):
                continue
            ids.sort(key=lambda i: (left[i].value, i))
            first = left[ids[0]]
            found.append((next((p for p in (first.beside, *first.others) if key[1] and _plain(p) == key[1]), ""), ids))
            for i in ids:
                del left[i]

    beside, shared, bare = defaultdict(list), defaultdict(list), defaultdict(list)
    for i, n in numbers.items():
        if _plain(n.beside) and n.unit != "leading":
            beside[n.unit, _plain(n.beside)].append(i)
        for part in {_plain(p) for p in n.others} if n.unit != "#" else ():
            shared[n.unit, part].append(i)
        if n.first:
            bare[n.unit, ""].append(i)
    take(beside)
    take(shared)
    take(bare, unique=True)
    return found


class LearningPathFinder:
    def __init__(self, db: DatabaseBackend):
        self.db = db
        self._last: Dict[str, Tuple[Any, Dict[str, Any]]] = {}
        self._lock = threading.Lock()

    def find(self, org_id: str) -> Dict[str, Any]:
        """
        Order the videos of an organization. "paths" has videos that follow each other, each with the reasons
        that were found. "unplaced" has the videos without a sign of their place. "waiting" counts the
        finished videos whose text is not read yet.
        """
        rows = self.db.fetchall(
            """
            SELECT v.id, j.id AS job_id, j.metadata_json, j.source_uri FROM jobs j
            LEFT JOIN search_videos v ON v.job_id = j.id
            WHERE j.org_id = ? AND j.state = ? ORDER BY j.created_at, j.id
            """,
            (org_id, JobState.COMPLETED.value),
        )
        videos = [
            Video(r["id"], r["job_id"], str(json.loads(r["metadata_json"] or "{}").get("title") or ""))
            for r in rows if r["id"] is not None
        ]
        # IDs are never used twice, so this list changes whenever a video is added or deleted
        key = tuple((v.id, v.title) for v in videos)
        with self._lock:
            if org_id not in self._last or self._last[org_id][0] != key:
                self._last[org_id] = (key, self._order(videos))
            return {**self._last[org_id][1], "waiting": len(rows) - len(videos)}

    def _order(self, videos: List[Video]) -> Dict[str, Any]:
        numbers = {i: n for i, n in ((i, read_number(v.title)) for i, v in enumerate(videos)) if n}
        series = group_series(numbers)
        in_series = {i for _, ids in series for i in ids}
        for video in videos:
            self._read(video)

        paths = []
        for name, ids in series:
            steps = []
            for i in ids:
                earlier = {numbers[j].value: j for j in ids if numbers[j].value < numbers[i].value}
                steps.append({
                    "job_id": videos[i].job_id,
                    "number": ".".join(map(str, numbers[i].value)),
                    "reasons": self._numbered_reasons(videos, videos[i], numbers[i], earlier),
                })
            paths.append({"by": "numbers", "name": name, "videos": steps})

        links = self._links(videos, in_series)
        for ids in _chains(links):
            steps = []
            for i in ids:
                reasons = [
                    {"job_id": videos[a].job_id, "said_in": videos[said].job_id, "start": cue.start, "text": cue.text}
                    for (a, z), (_, said, cue) in links.items() if z == i
                ]
                steps.append({"job_id": videos[i].job_id, "number": None, "reasons": reasons[:MAX_REASONS]})
            paths.append({"by": "speech", "name": "", "videos": steps})

        placed = {step["job_id"] for path in paths for step in path["videos"]}
        paths.sort(key=lambda p: -len(p["videos"]))
        return {"paths": paths, "unplaced": [v.job_id for v in videos if v.job_id not in placed]}

    def _read(self, video: Video) -> None:
        parts, at = [], 0
        for row in self.db.fetchall("SELECT text, lines_json FROM search_passages WHERE video_id = ? ORDER BY id", (video.id,)):
            for seconds, offset in json.loads(row["lines_json"]):
                video.offsets.append(at + int(offset))
                video.times.append(float(seconds))
            parts.append(row["text"])
            at += len(row["text"]) + 1
        video.text = " ".join(parts)

    def _numbered_reasons(
        self, videos: Sequence[Video], video: Video, own: Number, earlier: Dict[Tuple[int, ...], int]
    ) -> List[Dict[str, Any]]:
        """Where a video of a numbered series names an earlier one."""
        units = HASH_UNITS if own.unit in ("#", "leading", "season") else (own.unit, "video")
        named: List[Tuple[int, Tuple[int, ...]]] = [
            (m.start(), (*own.value[:-1], _value(m[2])))
            for m in SPOKEN_NUMBER.finditer(video.text) if m[1].lower() in units
        ]
        named += [(m.start(), (*own.value[:-1], own.value[-1] - 1)) for m in DIRECTLY_BEFORE.finditer(video.text)]
        reasons: Dict[int, Dict[str, Any]] = {}
        for at, value in sorted(named):
            other = earlier.get(value)
            if other is not None and other not in reasons:
                reasons[other] = {
                    "job_id": videos[other].job_id, "said_in": video.job_id,
                    "start": _time_at(video, at), "text": _quote(video.text, at),
                }
        return list(reasons.values())[:MAX_REASONS]

    def _links(self, videos: Sequence[Video], in_series: Set[int]) -> Dict[Tuple[int, int], Tuple[float, int, Cue]]:
        """Find which video a speaker means by "last time" or "in the next video", where that is clear."""
        cues = {i: _cues(v) for i, v in enumerate(videos) if i not in in_series}
        if len(videos) < 3 or not any(cues.values()):
            return {}
        bags = [self._words(v) for v in videos]
        titles = [set(_stems(re.sub(r"\d+", " ", v.title.replace("_", " ")))) for v in videos]
        common = Counter(word for bag in bags for word in bag)
        # How much each video says a word, worked out once for all references
        weight_of: Dict[str, List[float]] = {}
        lengths = [max(1, sum(bag.values())) for bag in bags]
        naming: Dict[str, List[int]] = defaultdict(list)
        for j, title in enumerate(titles):
            for word in title - COMMON_STEMS:
                naming[word].append(j)

        weights: Dict[Tuple[int, int], float] = defaultdict(float)
        best: Dict[Tuple[int, int], Tuple[float, int, Cue]] = {}
        for i, found in cues.items():
            others = [j for j in range(len(videos)) if j != i]
            for cue in found:
                words = {w: math.log((len(videos) + 1) / common[w]) for w in _stems(cue.context) if common[w]}
                named = Counter(j for w in words for j in naming.get(w, ()) if j != i)
                if not any(count >= MIN_TITLE_WORDS and j not in in_series for j, count in named.items()):
                    continue
                for w in words.keys() - weight_of.keys():
                    weight_of[w] = [math.log1p(1000 * bag[w] / length) for bag, length in zip(bags, lengths)]
                totals = [0.0] * len(videos)
                for w, rare in words.items():
                    totals = [total + rare * weight for total, weight in zip(totals, weight_of[w])]
                said = _standard([totals[j] for j in others])
                titled = _standard([sum(rare for w, rare in words.items() if w in titles[j]) for j in others])
                scores = sorted(((a + b, -j) for a, b, j in zip(said, titled, others)), reverse=True)
                margin, other = scores[0][0] - scores[1][0], -scores[0][1]
                if margin < MIN_MARGIN or other in in_series or named[other] < MIN_TITLE_WORDS:
                    continue
                link = (other, i) if cue.back else (i, other)
                weights[link] += margin
                if link not in best or margin > best[link][0]:
                    best[link] = (margin, i, cue)
        profiles: Dict[int, Dict[str, float]] = {}
        sure = {}
        for (a, z), weight in weights.items():
            weight -= weights.get((z, a), 0.0)
            if weight < MIN_LINK:
                continue
            for i in (a, z):
                if i not in profiles:
                    profiles[i] = _profile(bags[i])
            if sum(x * profiles[z].get(w, 0.0) for w, x in profiles[a].items()) >= MIN_LIKENESS:
                sure[a, z] = (weight, *best[a, z][1:])
        # A video directly follows one other video at most. Without this, one wrong link joins two subjects
        links: Dict[Tuple[int, int], Tuple[float, int, Cue]] = {}
        for a, z in sorted(sure, key=lambda link: (-sure[link][0], link)):
            if all(a != first and z != second for first, second in links):
                links[a, z] = sure[a, z]
        return links

    def _words(self, video: Video) -> Counter:
        rows = self.db.fetchall(
            """
            SELECT w.words, p.own_words FROM search_passages p JOIN search_words w ON w.rowid = p.id
            WHERE p.video_id = ?
            """,
            (video.id,),
        )
        return Counter(
            word[:STEM] for r in rows for word in r["words"].split()[:r["own_words"]] if len(word) >= MIN_WORD
        )


def _profile(bag: Counter) -> Dict[str, float]:
    """What a video is about: how often it says each word, as a vector of length 1."""
    counts = {w: 1 + math.log(n) for w, n in bag.items() if w not in COMMON_STEMS}
    length = math.sqrt(sum(x * x for x in counts.values())) or 1.0
    return {w: x / length for w, x in counts.items()}


def _stems(text: str) -> Set[str]:
    return {w.text[:STEM] for w in split_words(text) if len(w.text) >= MIN_WORD}


def _standard(values: List[float]) -> List[float]:
    mean = sum(values) / len(values)
    deviation = math.sqrt(sum((v - mean) ** 2 for v in values) / len(values))
    return [(v - mean) / deviation if deviation > 1e-9 else 0.0 for v in values]


def _time_at(video: Video, position: int) -> float:
    return video.times[max(0, bisect_right(video.offsets, position) - 1)] if video.times else 0.0


def _cues(video: Video) -> List[Cue]:
    found = []
    for pattern, back in ((BACK, True), (AHEAD, False)):
        for match in pattern.finditer(video.text):
            context = video.text[max(0, match.start() - BEFORE):match.end() + AFTER]
            found.append(Cue(back, _time_at(video, match.start()), _quote(video.text, match.start()), context))
    return found


def _quote(text: str, at: int) -> str:
    """The sentence around a place in the text, or the words around it when there is no punctuation."""
    low, high = max(0, at - BEFORE), min(len(text), at + AFTER)
    starts = [m.end() for m in SENTENCE_END.finditer(text, low, at)]
    end = next((m.end() for m in SENTENCE_END.finditer(text, at, high)), None)
    start = starts[-1] if starts else 0 if low == 0 else text.find(" ", low, at) + 1 or low
    cut = end or (high if high == len(text) else max(text.rfind(" ", at, high), at + 1))
    quote = text[start:cut].strip()
    return f"{'' if starts or start == 0 else '… '}{quote}{'' if end or cut == len(text) else ' …'}"


def _chains(links: Dict[Tuple[int, int], Tuple[float, int, Cue]]) -> Iterable[List[int]]:
    """Order the linked videos. A link that would lead in a circle is dropped, the weakest first."""
    after: Dict[int, Set[int]] = defaultdict(set)

    def leads_to(a: int, z: int) -> bool:
        seen, open_ = set(), [a]
        while open_:
            now = open_.pop()
            if now == z:
                return True
            if now not in seen:
                seen.add(now)
                open_ += after[now]
        return False

    for a, z in sorted(links, key=lambda link: (-links[link][0], link)):
        if leads_to(z, a):
            del links[a, z]
        else:
            after[a].add(z)

    group: Dict[int, int] = {}
    for a, z in links:
        x, y = group.setdefault(a, a), group.setdefault(z, z)
        group.update({i: x for i, g in group.items() if g == y})
    for name in sorted(set(group.values())):
        left = sorted(i for i, g in group.items() if g == name)
        ordered: List[int] = []
        while left:
            free = [i for i in left if not any(i in after[j] for j in left)]
            # Stay with the video that was just placed, so that one line of thought is not interrupted
            following = [i for i in free if ordered and i in after[ordered[-1]]]
            ordered.append((following or free)[0])
            left.remove(ordered[-1])
        yield ordered
