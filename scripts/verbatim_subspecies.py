"""
Recover subspecies from the name a collection originally reported.

GBIF interprets every occurrence against its backbone taxonomy. When the
backbone does not list a subspecies (common for Ithomiini), the record is
matched to the species and the interpreted infraspecificEpithet is empty,
although the publisher's verbatim name still carries it, e.g.
"Ithomia salapia derasa Hewitson, 1855" or "Ithomia salapia ssp. aquinia".

parse_verbatim_subspecies() extracts that epithet conservatively: the name
must start with the record's own genus and species, and the third word must
look like an epithet rather than an author, year, qualifier or form.
Spelling variants (e.g. "aquina" for "aquinia") are left to the taxonomic
curation step, which merges subspecies typos across all sources.
"""

import re

RANK_MARKERS = {"ssp", "ssp.", "subsp", "subsp.", "subspecies", "race", "r."}
# Uncertain or non-subspecific qualifiers: the name is not a subspecies ID.
QUALIFIERS = {
    "cf", "cf.", "aff", "aff.", "nr", "nr.", "near", "sp", "sp.", "spp", "spp.",
    "var", "var.", "f", "f.", "form", "forma", "fm", "fm.", "ab", "ab.", "x",
    "hybrid", "n", "n.", "nov", "nov.", "indet", "indet.", "complex", "group",
    "sensu", "s.l.", "s.str.", "?",
}
AUTHOR_CONNECTORS = {"&", "and", "et"}
EPITHET = re.compile(r"^[a-z][a-z-]{2,}$")
YEAR = re.compile(r"^[\(\[\{]?\d{4}[\)\]\}]?[,.]?[\)\]\}]?$")
AUTHOR_LEADING_TOKEN = re.compile(r"^[\(\[\{\"']*([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'-]*)")


def _raw_tokens(name):
    text = str(name or "").replace("\xa0", " ").strip()
    return text.split()


def _leading_author_word(authorship):
    text = str(authorship or "").replace("\xa0", " ").strip()
    if not text:
        return None
    match = AUTHOR_LEADING_TOKEN.match(text)
    return match.group(1).lower() if match else None


def parse_verbatim_subspecies(verbatim_name, scientific_name, authorship=None):
    """Return the subspecies epithet in a verbatim name, or None.

    >>> parse_verbatim_subspecies("Ithomia salapia derasa Hewitson, 1855", "Ithomia salapia")
    'derasa'
    >>> parse_verbatim_subspecies("ithomia salapia ssp. aquinia", "Ithomia salapia")
    'aquinia'
    >>> parse_verbatim_subspecies("Ithomia salapia Hewitson, 1853", "Ithomia salapia") is None
    True
    >>> parse_verbatim_subspecies("Ithomia iphianassa Doubleday", "Ithomia iphianassa") is None
    True
    >>> parse_verbatim_subspecies("Dircenna relata Butler & Druce, 1862", "Dircenna relata") is None
    True
    """
    raw_tokens = _raw_tokens(verbatim_name)
    binomial_raw = _raw_tokens(scientific_name)
    if len(raw_tokens) < 3 or len(binomial_raw) != 2:
        return None
    tokens = [tok.lower() for tok in raw_tokens]
    binomial = [tok.lower() for tok in binomial_raw]
    if tokens[:2] != binomial:
        return None

    # Detect ALL-CAPS strings (e.g. "ITHOMIA SALAPIA DERASA") from the species epithet.
    is_all_caps = raw_tokens[1].isupper() and any(ch.isalpha() for ch in raw_tokens[1])
    raw_rest = raw_tokens[2:]
    rest = tokens[2:]
    had_rank_marker = False
    while rest and rest[0] in RANK_MARKERS:
        had_rank_marker = True
        raw_rest = raw_rest[1:]
        rest = rest[1:]
    if not rest:
        return None

    raw_candidate = raw_rest[0]
    candidate = rest[0]
    following = rest[1] if len(rest) > 1 else ""
    if candidate in QUALIFIERS or not EPITHET.match(candidate):
        return None  # qualifiers, "(author", "author,", years and codes
    # ICZN Art. 5.1 / 28: in mixed-case strings without an explicit rank marker,
    # a capitalized third token is an author/code, not a subspecies epithet.
    if not is_all_caps and not had_rank_marker and raw_candidate[0].isupper():
        return None
    # "Genus species Author 1853" or "Author {1879})" without a comma.
    if YEAR.match(following):
        return None
    # Two-author citations: "Doubleday & Hewitson, 1847", "Fox and Real, 1971".
    if following in AUTHOR_CONNECTORS:
        return None
    # Optional Darwin Core scientificNameAuthorship check (useful for ALL-CAPS/lowercased names).
    if authorship and not had_rank_marker:
        lead = _leading_author_word(authorship)
        if lead and candidate == lead:
            return None
    return candidate

