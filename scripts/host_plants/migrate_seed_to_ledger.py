#!/usr/bin/env python3
"""One-off migration: raw host-plant seed + literature supplement -> host_plant_ledger.json.

The ledger is the canonical file from here on; later records are added to it directly. This script is
kept so the first version can be reproduced and checked:

    python3 scripts/host_plants/migrate_seed_to_ledger.py --output-dir <scratch folder>

Records are identified by their fixed position in the raw files (assoc_0001 = first seed record), the
numbering the app already uses. No audit spreadsheet is joined: the earlier spreadsheets were sorted
differently and attached other records' notes and links to 570 rows.
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = HERE / "ithomiini_hostplant_evidence_seed.json"
SUPPLEMENT = HERE / "host_plant_literature_supplement.json"
BECCALONI = "beccaloni_2008"

# --- Decisions taken record by record -------------------------------------------------------------

TOMBSTONED = {
    "assoc_0190": (
        "Refuted. Hill (2006, p. 204) reports that the Limoncocha host specimen (Drummond 7315), published as "
        "Solanum anceps, was re-identified by S. Knapp as Solanum monarchostemon.",
        "hill_2006",
    ),
    "assoc_0171": (
        "The host is only the German common name 'nachtschatten' (nightshade), which does not identify a plant.",
        BECCALONI,
    ),
}

# Broad genus rows whose only trail is Lamas (1985) for "Neotropics"; an earlier review asked for a check.
LAMAS_ONLY_NEEDS_CHECK = {17, 22, 65, 141, 189, 364, 387, 430, 435, 439, 464, 472, 547}

# Catalogue rows whose pair is also treated in a primary paper: the paper becomes the displayed source.
# 0475 is not here: Freitas & Brown (2008) name only "Witheringia sp.", not W. solanacea.
# 0559, 0593 and 0616 are not here: their references are all the catalogue's (Drummond & Brown 1987 and others), and
# Giraldo & Uribe (2012) was never opened.
# 0553 is not here: assoc_0841 already carries the same pair from Santacruz et al. (2019).
CATALOGUE_ROWS_WITH_PRIMARY = {
    474: ("freitas_brown_2008", "abstract"),
    589: ("tavares_2014", "full_text"),
    600: ("carvalho_2021", "abstract"),
    606: ("carvalho_2021", "abstract"),
    611: ("carvalho_2021", "abstract"),
    645: ("hill_tipan_2008", "full_text"),
    693: ("desilva_2011", "abstract"),
    705: ("giraldo_2013", "abstract"),
}

COSTA_PAGE = "p. 456, Table 1"
COSTA_BLOCKS = {
    "Dircenna dero": "Dircenna dero celtina (Burmeister) Solanum scuticum (r)",
    "Hypothyris ninonia": "Hypothyris ninonia daeta (Boisduval) Solanum cernuum (fr)3 S. cinnamomeum (fp) S. decorum (f) "
                          "S. leucodendron (fp) S. piluliferum (r)",
    "Mechanitis lysimnia": "Mechanitis lysimnia lysimnia (Fabricius) Solanum hexandrum (f) S. lycocarpum (fr) "
                           "S. palinacanthum (fr) S. piluliferum (fr)",
    "Mechanitis polymnia": "Mechanitis polymnia casabranca Haensch Solanum hexandrum (f) S. lycocarpum (f) "
                           "S. palinacanthum (fr)",
    "Oleria aquata": "Oleria aquata (Weymer) Solanum cernuum (fr)3 S. swartzianum (r)4",
    "Pteronymia carlia": "Pteronymia carlia (Schaus) Solanum mauritianum (r)",
}
MURIEL_FOUND = "Estos se presentaron sobre siete especies vegetales"
METHONA_BOTH = ("life history for Methona confusa confusa Butler, 1873 and Methona curvifascia Weymer, 1883 […] "
                "Both species were found feeding on Brunfelsia grandiflora schultesii")
TAVARES_QUOTE = ("Thirteen caterpillars found damaging a tree of S. granuloso-leprosum at the campus of UFV were collected "
                 "[…] until adult emergence […] Mechanitis polymnia casabranca and Ithomia lichyi lichyi")
HILL_2012_HOSTS = ("Solanum leucopogon, Solanum monarchostemon, Solanum morellifolium and Solanum cf. sessiliflorum "
                   "[…] frequency of host use")
SANTACRUZ_QUOTE = ("Se identificaron tres especies de plantas nutricias para las orugas de M. menapis mantineus en la zona "
                   "de estudio: Solanum acerifolium Dunal., S. myriacanthum Dunal. y S. quitoense Lam.")


def _primary(source, level, region, stage, setting, detail, note=None, page=None, quote=None, check="full_text", **more):
    return {"source_id": source, "evidence_level": level, "country_or_region": region, "life_stage": stage,
            "record_setting": setting, "evidence_detail": detail, "notes_for_web_app": note, "page_or_table": page,
            "verbatim_quote": quote, "claim_check": check, **more}


def _costa(taxon, flag):
    if flag == "fp":
        detail, level = ("Host use inferred from feeding marks only; no caterpillar was seen on the plant "
                         "(Costa 1999, Table 1)."), "needs_check"
    else:
        detail, level = {"f": "Caterpillars found on this plant in the field.",
                         "r": "Caterpillars reared on this plant.",
                         "fr": "Caterpillars found on this plant in the field and reared on it."}[flag], "direct"
    return _primary("costa_1999", level, "Brazil", "larva", "wild", detail, "Juiz de Fora, Minas Gerais, Brazil.",
                    COSTA_PAGE, COSTA_BLOCKS[taxon])


def _muriel(quote, site, note=None):
    return _primary("muriel_2011", "direct", "Colombia", "egg or larva", "wild",
                    "Eggs or caterpillars found on this plant in coffee farms and reared in the laboratory.",
                    " ".join(filter(None, [f"{site}, Fredonia, Antioquia, Colombia.", note])),
                    "p. 280, Table 3", quote)


def _melinaea(region_plant, quote):
    return _primary("mcclure_elias_2016", "literature", "Peru", "unspecified", "wild",
                    "Host reported from the authors' earlier field survey, which this paper summarises.",
                    region_plant, "Methods", quote)


MELINAEA_JP = ("all the different Melinaea species in this study utilize Juanulloa parasitica (Solanaceae) as a host plant, "
               "except for M. mothone […] This paper focuses on four Melinaea species, which are oligophagous on the family "
               "Solanaceae: M. menophilus , M. satevis , M. marsaeus , and finally, M. mothone")

GIRALDO_2012_UNVERIFIED = (
    "Attributed to Giraldo & Uribe (2012), but not verified against the original article: the data file this record comes "
    "from names a different journal and link for it.")

PRIMARY = {
    474: _primary("freitas_brown_2008", "literature", None, "egg and larva", "wild",
                  "Eggs laid on an unidentified Witheringia; immature stages described.", check="abstract"),
    589: _primary("tavares_2014", "direct", "Brazil", "larva", "wild",
                  "Ten caterpillars collected from this tree and reared to adults.", "Viçosa, Minas Gerais, Brazil.",
                  "Abstract and Results", TAVARES_QUOTE),
    645: _primary("hill_tipan_2008", "direct", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on this plant and reared.", "Sucumbíos, Ecuador; plant subspecies schultesii.",
                  "p. 89", METHONA_BOTH),
    819: _costa("Dircenna dero", "r"),
    820: _costa("Hypothyris ninonia", "fr"),
    821: _costa("Hypothyris ninonia", "fp"),
    822: _costa("Hypothyris ninonia", "f"),
    823: _costa("Hypothyris ninonia", "fp"),
    824: _costa("Hypothyris ninonia", "r"),
    825: _costa("Mechanitis lysimnia", "f"),
    826: _costa("Mechanitis lysimnia", "fr"),
    827: _costa("Mechanitis lysimnia", "fr"),
    828: _costa("Mechanitis lysimnia", "fr"),
    829: _costa("Mechanitis polymnia", "f"),
    830: _costa("Mechanitis polymnia", "f"),
    831: _costa("Mechanitis polymnia", "fr"),
    832: _costa("Oleria aquata", "fr"),
    833: _costa("Oleria aquata", "r"),
    834: _costa("Pteronymia carlia", "r"),
    835: _primary("freitas_brown_2002", "needs_check", "Brazil", "egg and larva", "wild",
                  "Many eggs and caterpillars collected on a vine that was only probably a Lycianthes.",
                  "The plant genus needs confirmation.", "p. 104",
                  "IMMATURE STAGES OF SAIS ROSALIA […] larvae were collected on a solanaceous vine, probably of the genus Lycianthes",
                  source_refs="Freitas & Brown 2002: eggs and larvae collected on a solanaceous vine, probably of the genus Lycianthes."),
    836: _primary("reiman_gardens", "needs_check", None, "unspecified", "captive",
                  "Listed on a butterfly-house web page, probably from captive rearing.",
                  "The page is offline and no primary paper has been found.", check="not_checked",
                  original_source_id=["hall_1996"]),
    837: _primary("reiman_gardens", "needs_check", None, "unspecified", "captive",
                  "Listed on a butterfly-house web page, probably from captive rearing.",
                  "The page is offline and no primary paper has been found.", check="not_checked",
                  original_source_id=["hall_1996"]),
    838: _primary("freitas_vasconcellos_2024", "literature", "Brazil", "unspecified", "wild",
                  "Reported as the only known larval host at the study site.", "Sumaré, São Paulo, Brazil.",
                  check="not_checked",
                  source_refs="Freitas & Vasconcellos-Neto 2024: Cestrum sendtnerianum reported as the only known larval host at the study site."),
    839: _primary("young_moffett_1979", "needs_check", "Costa Rica", "egg and larva", "wild",
                  "The abstract names only 'Solanum species'; the plant species has not been confirmed in the full paper.",
                  "Published under the name Mechanitis isthmia.", check="not_checked",
                  source_refs="Young & Moffett 1979: egg masses and larvae on Solanum in northern Costa Rica."),
    840: _primary("giraldo_uribe_2010_hirtum", "direct", "Colombia", "egg and larva", "wild",
                  "Eggs and caterpillars collected on this plant and reared.", None, "p. 169",
                  "Eggs and larvae found on the host plant were collected and studied under laboratory conditions. The plant on "
                  "which the immatures were found was identified as Solanum hirtum, which represents a new host plant record for "
                  "Mechanitis menapis in Colombia"),
    841: _primary("santacruz_2019", "direct", "Ecuador", "egg and larva", "wild",
                  "Main host in the study area: 60% of the immature stages were found on this plant.",
                  "Mindo, Pichincha, Ecuador.", "Results, Historia natural", SANTACRUZ_QUOTE),
    842: _primary("santacruz_2019", "direct", "Ecuador", "egg and larva", "wild",
                  "39% of the immature stages in the study area were found on this plant.",
                  "Mindo, Pichincha, Ecuador.", "Results, Historia natural", SANTACRUZ_QUOTE),
    843: _primary("santacruz_2019", "direct", "Ecuador", "egg and larva", "wild",
                  "1% of the immature stages in the study area were found on this plant, but none reared on it reached the adult stage.",
                  "Mindo, Pichincha, Ecuador. A poor host at this site.", "Results, Historia natural", SANTACRUZ_QUOTE),
    844: _primary("giraldo_uribe_2010_jamaicense", "direct", "Colombia", "egg and larva", "wild",
                  "Immature stages collected on this plant at six localities and reared.", "Antioquia and Caldas, Colombia.",
                  "p. 165", "@jamaicense"),
    845: _primary("hill_2006", "direct", "Ecuador", "egg and larva", "wild",
                  "Eggs and caterpillars found on this plant and reared; plant specimens deposited in a herbarium.",
                  "Garza Cocha, Sucumbíos, Ecuador.", "p. 204",
                  "Forbestra olivencia juntana were only found using S. monarchostemon at Garza Cocha"),
    846: _primary("hill_2006", "literature", "Ecuador", "unspecified", "wild",
                  "Personal observation by M. Elias and K. Willmott, reported in Hill (2006).",
                  "South of the Río Napo near Añangu, Ecuador.", "p. 204",
                  "Elias and Willmott (pers. comm.) observed F. olivencia using Solanum thelopodim",
                  original_source_id=["elias_willmott_pers_comm"]),
    847: _primary("hill_2012", "direct", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on this plant (2 of 50 records); Hill (2006) also reared eggs found on it.",
                  "Eastern Ecuador.", "p. 552, Table 3", "@hill2012", also_reported_by=["hill_2006"]),
    848: _primary("anteparra_2011", "direct", "Peru", "egg", "wild",
                  "Newly laid eggs collected on cultivated cocona and reared in the laboratory.",
                  "Tingo María, Huánuco, Peru.", "pp. 64-67",
                  "asociado con la Cocona (Solanum sessiliflorum Dunal) en Tingo María […] Fueron colectados del campo, sobre "
                  "plantas de cocona, 60 huevos recién ovipositados de M. polymnia proceriformis"),
    849: _muriel("Solanum acerifolium Mechanitis menapis Finca Santa Isabel", "Finca Santa Isabel, 1830 m"),
    850: _muriel("Solanum atropurpureum Mechanitis menapis Finca la Sierra", "Finca La Sierra, 1450 m"),
    851: _muriel("Solanum deflexiflorum Pteronymia picta dispar Finca Santa Isabel", "Finca Santa Isabel, 1830 m"),
    852: _muriel("Solanum deflexiflorum Pteronymia latilla Finca Santa Isabel", "Finca Santa Isabel, 1830 m"),
    853: _muriel("Solanum aphyodendron (= S. nudum) Ceratinia tutia Finca Mango Chiquito", "Finca Mango Chiquito, 1350 m"),
    854: _muriel("Solanum aphyodendron (= S. nudum) Episcada salvinia apia Finca La Sierra", "Finca La Sierra, 1450 m"),
    855: _muriel("Solanum rudepannum (= S. torvum) Dircena dero Finca Mango Chiquito", "Finca Mango Chiquito, 1350 m"),
    856: _muriel("Solanum rudepannum (= S. torvum) Mechanitis menapis Finca Mango Chiquito", "Finca Mango Chiquito, 1350 m"),
    857: _muriel("Solanum sp. (S. hayesii c.f.) Mechanitis polymnia caucaensis Finca Santa Isabel",
                 "Finca Santa Isabel, 1830 m", "The plant lacked flowers and was identified only to genus."),
    858: _muriel("Cestrum sp. Hypoleria ocalea ocalea Finca Mango Chiquito",
                 "Finca Mango Chiquito, 1350 m", "The plant lacked flowers and was identified only to genus."),
    859: _melinaea("North-eastern Peru.", MELINAEA_JP),
    860: _melinaea("North-eastern Peru.", MELINAEA_JP),
    861: _melinaea("North-eastern Peru.", MELINAEA_JP),
    862: _melinaea("North-eastern Peru.", "M. mothone , which uses the novel host plant Trianaea speciosa (Solanaceae)"),
    863: _primary("hill_2012", "direct", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on this plant (17 of 50 records).", "Eastern Ecuador.", "p. 552, Table 3", "@hill2012"),
    864: _primary("hill_2012", "direct", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on this plant (3 of 50 records).", "Eastern Ecuador.", "p. 552, Table 3", "@hill2012"),
    865: _primary("hill_2012", "needs_check", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on a Solanum resembling S. sessiliflorum (5 of 50 records).",
                  "The plant species was not confirmed.", "p. 552, Table 3", "@hill2012"),
    866: _primary("hill_2012", "needs_check", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on a Solanum resembling S. cacosmum (2 of 50 records).",
                  "The plant species was not confirmed.", "p. 552, Table 3", "@hill2012"),
    867: _primary("hill_2012", "needs_check", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on an unidentified tree-like naranjilla relative (4 of 50 records).",
                  "The plant species was not confirmed.", "p. 552, Table 3", "@hill2012"),
    868: _primary("hill_2012", "needs_check", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on unidentified naranjilla-like seedlings (17 of 50 records).",
                  "The plant species was not confirmed.", "p. 552, Table 3", "@hill2012"),
    869: _primary("ben_chehida_2026", "needs_check", "Ecuador", "egg and larva", "captive",
                  "Used for egg laying and rearing in outdoor insectaries only; not a record of wild host use.",
                  "Ikiam, Napo, Ecuador.", "Methods",
                  "messenoides deceptus individuals were caught with hand nets in the Napo province of Ecuador […] "
                  "Solanum quitoense was used for oviposition and rearing larvae"),
    873: _primary("hill_2012", "direct", "Ecuador", "egg and larva", "wild",
                  "Main wild host in the study area (20 of 34 records).", "Eastern Ecuador.", "p. 552, Table 3",
                  "the most common host of M. mazaeus, S. pedemontanum"),
    874: _primary("melo_freitas_2023", "direct", "Brazil", "egg and larva", "wild",
                  "Eggs and caterpillars found on this plant in the field and reared.",
                  "Parque Estadual Dois Irmãos, Recife, Pernambuco, Brazil. The plant name is also spelled S. stramoniifolium.",
                  "p. 80", "Based on field observations, the main host plant of M. lysimnia nesaea is Solanum stramoniifolium",
                  host_plant_name_verbatim="Solanum stramoniifolium",
                  source_refs="Melo & Freitas 2023: eggs and larvae of M. lysimnia nesaea on Solanum stramoniifolium, Recife, Pernambuco, Brazil."),
    875: _primary("giraldo_uribe_2012", "needs_check", "Colombia", "unspecified", "unknown", GIRALDO_2012_UNVERIFIED,
                  check="not_checked"),
    876: _primary("giraldo_uribe_2012", "needs_check", "Colombia", "unspecified", "unknown", GIRALDO_2012_UNVERIFIED,
                  check="not_checked"),
    877: _primary("hill_tipan_2008", "direct", "Ecuador", "egg and larva", "wild",
                  "Immature stages found on this plant and reared.", "Sucumbíos, Ecuador; plant subspecies schultesii.",
                  "p. 89", METHONA_BOTH),
    878: _primary("giraldo_2013", "literature", "Colombia; Venezuela", "egg", "wild",
                  "Eggs collected on this plant, according to the paper's abstract.", check="abstract"),
    879: _primary("tavares_2014", "direct", "Brazil", "larva", "wild",
                  "Three caterpillars collected from this tree and reared to adults.", "Viçosa, Minas Gerais, Brazil.",
                  "Abstract and Results", TAVARES_QUOTE),
}

QUOTES = {
    "@jamaicense": "(Lepidoptera: Ithomiinae) were collected on Solanum jamaicense in six localities of the western and "
                   "central ranges of the Colombian Andes […] Mechanitis polymnia",
    "@hill2012": "Immatures of both M. messenoides haplogroup A and M. messenoides haplogroup F were found on Solanum "
                 "leucopogon, Solanum monarchostemon, Solanum morellifolium and Solanum cf. sessiliflorum",
}

FAMILY_FIXES = {"Compositae": "Asteraceae"}
GENUS_FAMILY = {"Acacia": "Fabaceae"}

# --- Reading the catalogue's reference strings ----------------------------------------------------

REGIONS = ("Argentina", "Barbados", "Belize", "Bolivia", "Brazil", "Central America", "Colombia", "Costa Rica", "Cuba",
           "Curaçao", "Dominican Republic", "Ecuador", "El Salvador", "French Guiana", "Grenada", "Guatemala", "Guyana",
           "Honduras", "Jamaica", "Martinique", "Mexico", "N/A", "Neotropics", "Nicaragua", "Panama", "Paraguay", "Peru",
           "Puerto Rico", "South America", "Surinam", "Trinidad", "Uruguay", "Venezuela", "West Indies")
REGION_RE = re.compile(r"(?:^|(?<=[\];\s]))(" + "|".join(map(re.escape, REGIONS)) + r")(\?)?\s*[:;]\s*(?=\[|[A-Z])")
CITATION_RE = re.compile(r"^(.*?),\s*(p\.\s?c\.,\s*)?(\d{4}(?:-\d{2})?[a-z]?|In press|In prep\.?)$")
# State codes ("RJ,", "Go", "Ver,") and compass words ("south-western,") that precede the authors.
PLACE_RE = re.compile(r"^(?:(?:[A-Z]{2}|[A-Z][a-z](?=,)|Go|Ver)(?:,\s*|\s+)|[a-z][a-z-]+(?:\s[a-z][a-z-]+)*(?:,\s*|\s+))+")
KNOWN_IDS = {"costa_1999", "brown_freitas_1994"}


def parse_catalogue_refs(text: str) -> list[dict]:
    """Split 'Brazil: [SP, Drummond & Brown, 1987 (ssp. x)]; ...' into single citations."""
    text = re.sub(r"\]\s*\d{3,4}\. [A-Z][a-z]+ spp?\.\s*$", "]", text)  # next page's running header
    marks = list(REGION_RE.finditer(text))
    citations = []
    for mark, following in zip(marks, marks[1:] + [None]):
        body = text[mark.end(): following.start() if following else len(text)]
        # A semicolon inside parentheses belongs to one citation's notes.
        for part in re.split(r"[;\[\]]+(?![^()]*\))", body):
            notes = " ".join(re.findall(r"\(+([^()]*)", part))
            plain = " ".join(re.sub(r"\([^)]*\)?", " ", part).replace(")", " ").split()).strip(" ,[")
            if not plain and not notes:
                continue
            match = CITATION_RE.match(plain)
            if not match:
                if citations and notes and not plain:
                    citations[-1]["notes"] += " " + notes
                    continue
                raise ValueError(f"Cannot read citation {plain!r} in {text!r}")
            authors = PLACE_RE.sub("", match.group(1)).replace("Bennson", "Benson")
            personal = bool(match.group(2))
            citations.append({"region": mark.group(1), "authors": authors.strip(), "year": match.group(3),
                              "personal": personal, "notes": notes})
    if not citations:
        raise ValueError(f"No citation found in {text!r}")
    for citation in citations:
        citation["captive"] = "captive" in citation["notes"].lower()
        citation["oviposition"] = "ovip" in citation["notes"].lower()
        joiner = " pers. comm. " if citation["personal"] else " "
        citation["label"] = f"{citation['authors']}{joiner}{citation['year']}"
        citation["id"] = slug(citation["label"].replace("pers. comm.", "pc").replace("et al.", "et al"))
    return citations


def slug(value: str) -> str:
    plain = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "_", plain.lower()).strip("_")


def unique(values) -> list:
    return list(dict.fromkeys(value for value in values if value))


def join_words(values: list[str]) -> str:
    return values[0] if len(values) == 1 else ", ".join(values[:-1]) + " and " + values[-1]


# --- Host plant names -----------------------------------------------------------------------------


def host_taxon(raw: dict) -> dict:
    """Host name and rank. Only a plain, complete species name is ever given species rank."""
    verbatim = (raw.get("host_plant_name_verbatim") or "").strip()
    genus = raw.get("host_plant_genus") or None
    family = FAMILY_FIXES.get(raw.get("host_plant_family"), raw.get("host_plant_family")) or GENUS_FAMILY.get(genus)
    species = raw.get("host_plant_species") or None
    if not genus and family == "Passifloraceae" and verbatim.startswith("Passiflora"):
        genus = "Passiflora"  # hybrids and unpublished names: the genus is certain
    loose = re.search(r"\b(?:nr|cf|sp|spp|aff)\b", species or "") or re.search(r"\sX\s", verbatim)
    if species and raw["host_taxon_rank"] == "species" and not loose:
        name, rank = species, "species"
    elif genus:
        name, rank, species = genus, "genus", None
    else:
        name, rank, species = family, "family", None
    return {"name": name, "rank": rank, "species": species, "genus": genus, "family": family,
            "doubtful_id": "?" in re.sub(r"\([^)]*\)", "", verbatim), "unnamed": not verbatim}


# --- Building the records -------------------------------------------------------------------------


def catalogue_record(number: int, raw: dict, host: dict, trail: dict) -> dict:
    refs = " ".join((raw.get("source_refs") or "").split())
    if number == 872:
        refs = "Ecuador: [Drummond & Brown, 1987 (ssp. deceptus)]"
    citations = parse_catalogue_refs(refs)
    for citation in citations:
        if citation["id"] not in KNOWN_IDS:
            trail.setdefault(citation["id"], {
                "short_citation": citation["label"],
                "type": "personal communication" if citation["personal"] else "cited work",
                "cited_in": BECCALONI,
            })
    wild = [citation for citation in citations if not citation["captive"]]
    captive_only, marker = not wild, raw.get("beccaloni_marker")
    regions = unique(c["region"] for c in (wild or citations) if c["region"] != "N/A")
    reasons = []
    if marker == "○":
        reasons.append("The catalogue marks this host as doubtful.")
    if captive_only:
        reasons.append("Known only from captive rearing.")
    if host["doubtful_id"]:
        reasons.append("The catalogue puts a question mark after the plant name.")
    if host["unnamed"]:
        reasons.append("The plant name is missing from our copy of the catalogue entry.")
    if number in LAMAS_ONLY_NEEDS_CHECK:
        reasons.append("Rests on one general statement for the whole Neotropics.")
    if number == 870:
        reasons.append("Filed under Mechanitis mazaeus in the catalogue; moved here from the subspecies name.")
    labels = unique(citation["label"] for citation in citations)
    shown = join_words(labels) if len(labels) <= 4 else f"{', '.join(labels[:3])} and {len(labels) - 3} more"
    if marker == "□":
        detail = "The catalogue marks this host as an error."
    else:
        detail = f"Listed as a larval host in the Beccaloni et al. (2008) catalogue, citing {shown}."
    notes = list(reasons)
    if not captive_only and len(wild) < len(citations):
        notes.append("Some of the cited records are from captive rearing.")
    if number in (871, 872):
        notes.append("Filed under Mechanitis mazaeus deceptus in the catalogue, now part of M. messenoides.")
    if host["rank"] == "genus" and re.search(r"\bnr\b", raw.get("host_plant_name_verbatim") or ""):
        notes.append("The plant was only compared to a named species, so it is kept at genus level.")
    return {
        "source_id": BECCALONI,
        "original_source_id": unique(citation["id"] for citation in citations),
        "source_refs": refs,
        "country_or_region": "; ".join(regions) or None,
        "life_stage": "egg" if all(c["oviposition"] for c in (wild or citations)) else "unspecified",
        "record_setting": "captive" if captive_only else "unknown",
        "evidence_level": "needs_check" if reasons else "literature",
        "evidence_detail": detail,
        "notes_for_web_app": " ".join(notes) or None,
        "claim_check": "catalogue_entry",
    }


def build() -> tuple[dict, dict, dict]:
    seed = json.loads(SEED.read_text(encoding="utf-8"))["records"]
    supplement = json.loads(SUPPLEMENT.read_text(encoding="utf-8"))["records"]
    registry = json.loads((HERE / "source_registry.json").read_text(encoding="utf-8"))
    aliases = {a["name"]: a["display_name"]
               for a in json.loads((HERE / "butterfly_aliases.json").read_text(encoding="utf-8"))["aliases"]}
    tribes = {s["name"]: s["tribe"]
              for s in json.loads((HERE / "inventory_633_frozen.json").read_text(encoding="utf-8"))["species"]}
    trail = {
        "elias_willmott_pers_comm": {"short_citation": "Elias & Willmott pers. comm.", "type": "personal communication",
                                     "cited_in": "hill_2006"},
        "hall_1996": {"short_citation": "Hall 1996", "type": "cited work", "cited_in": BECCALONI},
    }
    records, tombstones = [], []
    for number, raw in enumerate([*seed, *supplement], 1):
        record_id = f"assoc_{number:04d}"
        host = host_taxon(raw)
        is_catalogue = (raw.get("source_citation") or "").startswith("Beccaloni")
        facts = catalogue_record(number, raw, host, trail) if is_catalogue else {}
        curated = PRIMARY.get(number)
        if number in CATALOGUE_ROWS_WITH_PRIMARY:
            source_id, check = CATALOGUE_ROWS_WITH_PRIMARY[number]
            trail_ids = facts["original_source_id"]
            facts = {**facts, "source_id": source_id, "claim_check": check, "also_reported_by": [BECCALONI],
                     "evidence_detail": f"Reported in {registry['sources'][source_id]['short_citation']}; also listed in the "
                                        "Beccaloni et al. (2008) catalogue."}
            if curated:
                facts.update({k: v for k, v in curated.items() if v is not None})
            facts["original_source_id"] = [source_id, *trail_ids]
        elif curated:
            facts = {**facts, **curated}
        if not facts:
            raise ValueError(f"{record_id} has no decision")
        facts.setdefault("original_source_id", [facts["source_id"]])
        quote = facts.get("verbatim_quote")
        facts["verbatim_quote"] = QUOTES.get(quote, quote)
        if facts["claim_check"] == "full_text":
            facts["source_file_sha256"] = registry["sources"][facts["source_id"]]["archive"]["sha256"]

        level = facts["evidence_level"]
        exclusion = None
        if record_id in TOMBSTONED:
            exclusion, refuted_by = TOMBSTONED[record_id]
        elif raw.get("beccaloni_marker") == "□":
            exclusion, refuted_by = "Marked as an erroneous host record in the Beccaloni et al. (2008) catalogue.", BECCALONI
        name = " ".join(raw["butterfly_taxon"].split())
        display = aliases.get(name, name)
        verbatim_host = facts.get("host_plant_name_verbatim") or raw.get("host_plant_name_verbatim") or None
        if exclusion:
            level = "exclude"
            tombstones.append({
                "record_id": record_id, "butterfly_taxon": display, "host_taxon_name": host["name"],
                "host_taxon_rank": host["rank"], "host_plant_name_verbatim": verbatim_host,
                # Another record may legitimately name the same genus or family, so those block by record only.
                "blocks_pair": host["rank"] == "species", "reason": exclusion, "evidence_source_id": refuted_by,
            })
        records.append({
            "record_id": record_id,
            "source_id": facts["source_id"],
            "original_source_id": facts["original_source_id"],
            "also_reported_by": facts.get("also_reported_by", []),
            "butterfly_taxon": display,
            "butterfly_name_verbatim": name,
            "butterfly_tribe": tribes[display],
            "host_taxon_name": host["name"],
            "host_plant_name_verbatim": verbatim_host,
            "host_taxon_rank": host["rank"],
            "host_id_level": host["rank"],
            "host_plant_genus": host["genus"],
            "host_plant_species": host["species"],
            "host_plant_family": host["family"],
            "country_or_region": facts["country_or_region"],
            "life_stage": facts["life_stage"],
            "interaction_type": "larval_host",
            "record_setting": facts["record_setting"],
            "evidence_level": level,
            "confidence": {"direct": "high", "literature": "medium"}.get(level, "low"),
            "evidence_detail": facts["evidence_detail"],
            "notes_for_web_app": facts["notes_for_web_app"],
            "source_refs": facts.get("source_refs") or " ".join((raw.get("source_refs") or "").split()),
            "beccaloni_marker": raw.get("beccaloni_marker"),
            "claim_check": facts["claim_check"],
            "page_or_table": facts.get("page_or_table"),
            "verbatim_quote": facts.get("verbatim_quote"),
            "source_file_sha256": facts.get("source_file_sha256"),
            "exclusion_reason": exclusion,
            "merged_into": None,
        })
    merge_repeats(records)
    registry["trail_sources"] = dict(sorted(trail.items()))
    ledger = {
        "metadata": {
            "description": "Canonical host-plant ledger. Each record has a fixed record_id; the app files are built from "
                           "this ledger, source_registry.json and tombstones.json only.",
            "evidence_levels": {"direct": "Observed (high)", "literature": "Reported (medium)",
                                "needs_check": "Needs check (low)", "exclude": "kept here, never published"},
            "claim_check": {"full_text": "quote found in the archived full text", "abstract": "pair confirmed in the abstract only",
                            "catalogue_entry": "taken from the Beccaloni et al. (2008) catalogue entry",
                            "not_checked": "paper not available to us; pair taken from the earlier data file"},
            "merged_into": "Same butterfly, plant, rank and source as another record; published once under that record_id.",
        },
        "records": records,
    }
    stones = {
        "metadata": {"description": "Records that must never return to the public data. A species-level pair is blocked from "
                                    "any source unless a new record cites evidence that answers the reason given."},
        "tombstones": tombstones,
    }
    return ledger, stones, registry


def merge_repeats(records: list[dict]) -> None:
    """Publish one row per butterfly + plant + rank + source, keeping every contributing record in the ledger."""
    order = {"direct": 0, "literature": 1, "needs_check": 2}
    groups = defaultdict(list)
    for record in records:
        if record["evidence_level"] != "exclude":
            groups[(record["butterfly_taxon"], record["host_taxon_name"], record["host_taxon_rank"], record["source_id"])].append(record)
    for group in groups.values():
        if len(group) == 1:
            continue
        group.sort(key=lambda r: (order[r["evidence_level"]], r["record_id"]))
        for record in group[1:]:
            record["merged_into"] = group[0]["record_id"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True,
                        help="Use a scratch folder: writing here would drop the records added by sources/ingest_*.py.")
    args = parser.parse_args()
    ledger, tombstones, registry = build()
    for name, document in (("host_plant_ledger.json", ledger), ("tombstones.json", tombstones), ("source_registry.json", registry)):
        (args.output_dir / name).write_text(json.dumps(document, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    public = [r for r in ledger["records"] if r["evidence_level"] != "exclude" and not r["merged_into"]]
    print(len(ledger["records"]), "records;", len(tombstones["tombstones"]), "tombstones;",
          sum(bool(r["merged_into"]) for r in ledger["records"]), "merged;", len(public), "public:",
          dict(Counter(r["evidence_level"] for r in public)))


if __name__ == "__main__":
    main()
