"""
Splits text into the words that are compared in a search, the same way for videos and for queries.
"""

from dataclasses import dataclass
import re
from typing import Any, Dict, List, Sequence, Tuple
import unicodedata

# Accents of Latin, Greek and Cyrillic letters. Vowel signs of other scripts carry meaning and are kept
ACCENTS = re.compile("[\u0300-\u036f]")

# Scripts written without spaces between words. Each character counts as a word, and a query as a phrase
UNSPACED = re.compile("[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")

# From this length on, the word of a query also finds longer words: "network" finds "networks"
MIN_PREFIX = 4

PASSAGE_CHARACTERS = 280
MAX_PASSAGE_CHARACTERS = 420
SHARED_WORDS = 12

SENTENCE_END = re.compile(r"[.!?…।؟]+[\"'”’)\]]*(?=\s|$)|[。！？]+[”’」』）]*")
# Captions often have no punctuation. Their text is then cut after a line, once it is this long
UNPUNCTUATED_CHARACTERS = 140
MAX_CHARACTERS = 400
# "Thank you very much." is said everywhere and says nothing
MIN_WORDS = 6
MIN_UNSPACED_CHARACTERS = 12


@dataclass(frozen=True)
class Word:
    text: str
    start: int
    end: int


def split_words(text: str) -> List[Word]:
    """Return the words of a text in lower case and without accents, with their place in the text."""
    words: List[Word] = []
    letters: List[str] = []
    start = 0

    def close(end: int) -> None:
        if letters:
            words.append(Word("".join(letters), start, end))
            letters.clear()

    for i, character in enumerate(text):
        if unicodedata.category(character) == "Cf":
            # Invisible joiners and soft hyphens inside a word
            continue
        folded = ACCENTS.sub("", unicodedata.normalize("NFKD", character).casefold())
        if not folded:
            continue
        if not all(unicodedata.category(c)[0] in "LMN" for c in folded):
            close(i)
        elif UNSPACED.match(character):
            close(i)
            words.append(Word(folded, i, i + 1))
        else:
            if not letters:
                start = i
            letters.append(folded)
    close(len(text))
    return words


@dataclass(frozen=True)
class Phrase:
    """Words that must follow each other."""

    words: Tuple[str, ...]
    prefix: bool

    def fts(self) -> str:
        # Words contain only letters, marks and digits, so nothing needs escaping inside the quotes
        return f'"{" ".join(self.words)}"{"*" if self.prefix else ""}'

    def find(self, words: Sequence[str]) -> List[int]:
        """Return where this phrase begins in a list of words."""
        first, count = self.words[0], len(self.words)
        if count == 1:
            return [i for i, w in enumerate(words) if w == first or (self.prefix and w.startswith(first))]
        found = []
        for i in range(len(words) - count + 1):
            part = words[i:i + count]
            if tuple(part[:-1]) == self.words[:-1] and (
                part[-1] == self.words[-1] or (self.prefix and part[-1].startswith(self.words[-1]))
            ):
                found.append(i)
        return found


def parse_query(query: str) -> List[Phrase]:
    """Each word of the query must be found. Words inside double quotes must follow each other exactly."""
    phrases: List[Phrase] = []
    for i, part in enumerate(re.split('["“”„«»]', query)):
        quoted = i % 2 == 1
        for piece in [part] if quoted else part.split():
            words = tuple(w.text for w in split_words(piece))
            if words:
                prefix = not quoted and len(words[-1]) >= MIN_PREFIX
                phrase = Phrase(words, prefix)
                if phrase not in phrases:
                    phrases.append(phrase)
    return phrases


def build_passages(segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Join spoken lines into passages of a few sentences.
    Each passage has its text and its lines as [seconds, offset in the text].
    """
    passages: List[Dict[str, Any]] = []
    open_passage = False
    for segment in segments:
        text = " ".join(str(segment.get("text", "")).split())
        if not text:
            continue
        if not open_passage:
            passages.append({"text": "", "lines": []})
        passage = passages[-1]
        if passage["text"]:
            passage["text"] += " "
        passage["lines"].append([float(segment.get("start", 0.0)), len(passage["text"])])
        passage["text"] += text
        ended = re.search(r"[.!?…。！？।][\"'”’)]?$", text) is not None
        length = len(passage["text"])
        open_passage = not ((ended and length >= PASSAGE_CHARACTERS) or length >= MAX_PASSAGE_CHARACTERS)
    return passages


def split_lines(text: str, offsets: List[List[float]]) -> List[Tuple[float, str]]:
    """Split a passage back into its spoken lines, as (seconds, text)."""
    ends = [int(offset) for _, offset in offsets[1:]] + [len(text)]
    return [(start, text[int(offset):end].strip()) for (start, offset), end in zip(offsets, ends)]


@dataclass(frozen=True)
class Statement:
    start: float
    end: float
    first: int
    last: int
    text: str


def split_statements(lines: Sequence[Tuple[float, str]], duration: float) -> List[Statement]:
    """Split the spoken lines of a video, as (seconds, text), into the sentences that are worth comparing."""
    text = " ".join(line for _, line in lines)
    punctuated = len(SENTENCE_END.findall(text)) * MAX_CHARACTERS >= len(text)
    limit = MAX_CHARACTERS if punctuated else UNPUNCTUATED_CHARACTERS

    found: List[Statement] = []
    parts: List[str] = []
    begin, first, position = 0.0, 0, 0

    def close(end: float) -> None:
        statement = " ".join(parts)
        if _is_worth_comparing(statement):
            found.append(Statement(round(begin, 2), round(max(begin, end), 2), first, position, statement))
        parts.clear()

    for i, (start, line) in enumerate(lines):
        following = lines[i + 1][0] if i + 1 < len(lines) else max(duration, start)
        cuts = [m.end() for m in SENTENCE_END.finditer(line)]
        for at, cut in zip([0, *cuts], [*cuts, len(line)]):
            piece = line[at:cut].strip()
            if not piece:
                continue
            if not parts:
                # Most sentences begin somewhere inside a line
                begin, first = start + (following - start) * at / len(line), position
            parts.append(piece)
            position += sum(not c.isspace() for c in piece)
            if cut in cuts:
                close(start + (following - start) * cut / len(line))
        if parts and sum(map(len, parts)) >= limit:
            close(following)
    if parts:
        close(duration)
    return found


def _is_worth_comparing(text: str) -> bool:
    return len(text.split()) >= MIN_WORDS or len(UNSPACED.findall(text)) >= MIN_UNSPACED_CHARACTERS
