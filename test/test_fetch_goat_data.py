import json
from unittest.mock import MagicMock

from scripts import fetch_goat_data as fgd


def _taxon_entry(name, taxon_id, fields):
    return {
        "result": {
            "scientific_name": name,
            "taxon_id": taxon_id,
            "fields": fields,
        }
    }


def test_normalized_haploid_range_resolves_n_2n_collisions_and_preserves_direct_ranges():
    results = [
        # Argynnis aphrodite: 27-58 mixed chromosome_number vs direct haploid_number 27-29
        _taxon_entry(
            "Argynnis aphrodite",
            "1",
            {
                "chromosome_number": {"value": 54, "min": 27, "max": 58, "count": 2, "aggregation_source": "direct"},
                "haploid_number": {"value": 27, "min": 27, "max": 29, "count": 1, "aggregation_source": "direct"},
            },
        ),
        # Brenthis daphne: 13-28 mixed chromosome_number vs direct haploid_number 13-14
        _taxon_entry(
            "Brenthis daphne",
            "2",
            {
                "chromosome_number": {"value": 26, "min": 13, "max": 28, "count": 2, "aggregation_source": "direct"},
                "haploid_number": {"value": 13, "min": 13, "max": 14, "count": 1, "aggregation_source": "direct"},
            },
        ),
        # Dryas iulia: scalar direct haploid_number 31 (no min/max) vs mixed 31-62 chromosome_number
        _taxon_entry(
            "Dryas iulia",
            "3",
            {
                "chromosome_number": {"value": 62, "min": 31, "max": 62, "count": 2, "aggregation_source": "direct"},
                "haploid_number": {"value": 31, "count": 1, "aggregation_source": "direct"},
            },
        ),
        # Melinaea ludovica: clean de Vos et al. direct chromosome_number 17-23, ancestor haploid_number
        _taxon_entry(
            "Melinaea ludovica",
            "4",
            {
                "chromosome_number": {"value": 17, "min": 17, "max": 23, "count": 1, "aggregation_source": "direct"},
                "haploid_number": {
                    "value": 29, "min": 29, "max": 39, "count": 1,
                    "aggregation_source": ["ancestor"], "aggregation_rank": "subfamily",
                },
            },
        ),
        # Mechanitis mazaeus: ancestor-only estimates -> no direct haploid_range created
        _taxon_entry(
            "Mechanitis mazaeus",
            "5",
            {
                "chromosome_number": {
                    "value": 18, "count": 2,
                    "aggregation_source": ["ancestor"], "aggregation_rank": "genus",
                },
                "haploid_number": {
                    "value": 29, "count": 1,
                    "aggregation_source": ["ancestor"], "aggregation_rank": "subfamily",
                },
            },
        ),
    ]

    species_data, direct_count = fgd.transform_results(results)
    assert direct_count == 4

    assert species_data["Argynnis aphrodite"]["haploid_range"] == {
        "value": 27, "min": 27, "max": 29, "source": "direct", "basis": "haploid_number", "count": 1,
    }
    assert species_data["Brenthis daphne"]["haploid_range"] == {
        "value": 13, "min": 13, "max": 14, "source": "direct", "basis": "haploid_number", "count": 1,
    }
    assert species_data["Dryas iulia"]["haploid_range"] == {
        "value": 31, "min": 31, "max": 31, "source": "direct", "basis": "haploid_number", "count": 1,
    }
    assert species_data["Melinaea ludovica"]["haploid_range"] == {
        "value": 17, "min": 17, "max": 23, "source": "direct", "basis": "chromosome_number", "count": 1,
    }
    assert "haploid_range" not in species_data["Mechanitis mazaeus"]


def _mk_seq_reports(autosome_names, sex_names=(), include_mt=False, include_unplaced=False):
    reps = []
    for name in autosome_names:
        reps.append({
            "chr_name": name,
            "role": "assembled-molecule",
            "assigned_molecule_location_type": "Chromosome",
            "assembly_unit": "Primary Assembly",
        })
    for name in sex_names:
        reps.append({
            "chr_name": name,
            "role": "assembled-molecule",
            "assigned_molecule_location_type": "Chromosome",
            "assembly_unit": "Primary Assembly",
        })
    if include_mt:
        reps.append({
            "chr_name": "MT",
            "role": "assembled-molecule",
            "assigned_molecule_location_type": "Mitochondrion",
            "assembly_unit": "non-nuclear",
        })
    if include_unplaced:
        reps.append({
            "chr_name": "Un",
            "sequence_name": "scaffold_99",
            "role": "unplaced-scaffold",
            "assigned_molecule_location_type": "Chromosome",
            "assembly_unit": "Primary Assembly",
        })
    return reps


def test_parse_ncbi_sequence_reports_never_subtracts_mt_and_separates_sex_chromosomes():
    # M. mazaeus hap1: 12 autosomes + W, W2, Z, Z2 + MT + unplaced scaffold
    maz_hap1 = _mk_seq_reports(
        [str(i) for i in range(1, 14) if i != 7],
        sex_names=["W2", "Z2", "W", "Z"],
        include_mt=True,
        include_unplaced=True,
    )
    maz_hap2 = _mk_seq_reports([str(i) for i in range(1, 13)], sex_names=[], include_mt=False)

    parsed_hap1 = fgd.parse_ncbi_sequence_reports(maz_hap1)
    parsed_hap2 = fgd.parse_ncbi_sequence_reports(maz_hap2)
    assert parsed_hap1 == {"autosomes": 12, "sex_chromosomes": ["W", "W2", "Z", "Z2"]}
    assert parsed_hap2 == {"autosomes": 12, "sex_chromosomes": []}

    # MT-bearing assembly with 13 nuclear autosomes + Z -> must report 13 autosomes (never 12!)
    mt_assembly = _mk_seq_reports([str(i) for i in range(1, 14)], sex_names=["Z"], include_mt=True)
    assert fgd.parse_ncbi_sequence_reports(mt_assembly) == {"autosomes": 13, "sex_chromosomes": ["Z"]}


def test_attach_focal_assembly_chromosomes_pools_subspecies_and_caches(tmp_path):
    goat_mech = {
        "results": [
            {
                "result": {
                    "assembly_id": "GCA_959347365.2",
                    "scientific_name": "Mechanitis mazaeus",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis mazaeus"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecMaza1.hap2.2"}],
                    "fields": {"biosample": {"value": "SAMEA111426522"}},
                }
            },
            {
                "result": {
                    "assembly_id": "GCA_959347395.2",
                    "scientific_name": "Mechanitis mazaeus",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis mazaeus"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecMaza1.hap1.4"}],
                    "fields": {"biosample": {"value": "SAMEA111426522"}},
                }
            },
            {
                "result": {
                    "assembly_id": "GCA_965118075.1",
                    "scientific_name": "Mechanitis lysimnia",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis lysimnia"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecLysi212.hap2.1"}],
                    "fields": {"biosample": {"value": "SAMEA115465043"}},
                }
            },
            {
                "result": {
                    "assembly_id": "GCA_965612265.1",
                    "scientific_name": "Mechanitis lysimnia macrinus",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis lysimnia"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecMacr1.hap1.1"}],
                    "fields": {"biosample": {"value": "SAMEA114299185"}},
                }
            },
        ]
    }
    goat_meli = {
        "results": [
            {
                "result": {
                    "assembly_id": "GCA_918358865.2",
                    "scientific_name": "Melinaea marsaeus rileyi",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Melinaea marsaeus"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMelMars1.hap1.3"}],
                    "fields": {"biosample": {"value": "SAMEA10030772"}},
                }
            },
            {
                "result": {
                    "assembly_id": "GCA_918361175.3",
                    "scientific_name": "Melinaea marsaeus rileyi",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Melinaea marsaeus"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMelMars1.hap2.3"}],
                    "fields": {"biosample": {"value": "SAMEA10030772"}},
                }
            },
        ]
    }

    ncbi_reports = {
        "GCA_959347365.2": _mk_seq_reports([str(i) for i in range(1, 13)]),
        "GCA_959347395.2": _mk_seq_reports([str(i) for i in range(1, 13)], ["W", "W2", "Z", "Z2"], include_mt=True),
        "GCA_965118075.1": _mk_seq_reports([str(i) for i in range(1, 14)]),
        "GCA_965612265.1": _mk_seq_reports([str(i) for i in range(1, 22)], ["W1", "Z1", "W2", "Z2", "W3"], include_mt=True),
        "GCA_918358865.2": _mk_seq_reports([str(i) for i in range(1, 14)], ["W", "Z"], include_mt=True),
        "GCA_918361175.3": _mk_seq_reports([str(i) for i in range(1, 15)]),
    }

    def fake_get(url, timeout=60):
        resp = MagicMock(status_code=200)
        if "tax_tree%28Mechanitis%29" in url:
            resp.json.return_value = goat_mech
        elif "tax_tree%28Melinaea%29" in url:
            resp.json.return_value = goat_meli
        else:
            for acc, reps in ncbi_reports.items():
                if acc in url:
                    resp.json.return_value = {"reports": reps}
                    return resp
            resp.status_code = 404
        return resp

    session = MagicMock()
    session.get.side_effect = fake_get

    species_data = {
        "Mechanitis mazaeus": {"taxon_id": "471061"},
        "Mechanitis lysimnia": {"taxon_id": "471059"},
        "Melinaea marsaeus": {"taxon_id": "331299"},
    }
    cache_path = tmp_path / "ncbi_cache.json"
    sp_count, asm_count = fgd.attach_focal_assembly_chromosomes(
        species_data, cache_path=cache_path, session=session
    )
    assert (sp_count, asm_count) == (3, 6)
    assert cache_path.exists()
    assert len(json.loads(cache_path.read_text())) == 6

    maz = species_data["Mechanitis mazaeus"]["assembly_chromosomes"]
    assert (maz["min"], maz["max"]) == (12, 12)
    assert [a["autosomes"] for a in maz["assemblies"]] == [12, 12]

    lysi = species_data["Mechanitis lysimnia"]["assembly_chromosomes"]
    assert (lysi["min"], lysi["max"]) == (13, 21)
    macrinus = next(a for a in lysi["assemblies"] if a["accession"] == "GCA_965612265.1")
    assert macrinus["subspecies"] == "Mechanitis lysimnia macrinus"
    assert macrinus["sex_chromosomes"] == ["W1", "W2", "W3", "Z1", "Z2"]

    mars = species_data["Melinaea marsaeus"]["assembly_chromosomes"]
    assert (mars["min"], mars["max"]) == (13, 14)
    assert [a["autosomes"] for a in mars["assemblies"]] == [13, 14]
    assert all(a["subspecies"] == "Melinaea marsaeus rileyi" for a in mars["assemblies"])


def test_empty_http_200_and_cached_zero_preserve_prior_assemblies(tmp_path):
    prior_asm = {
        "min": 14,
        "max": 16,
        "assemblies": [
            {
                "accession": "GCA_965197365.1",
                "biosample": "SAMEA112290178",
                "haplotype": "hap1",
                "subspecies": None,
                "autosomes": 14,
                "sex_chromosomes": ["W", "Z"],
            },
            {
                "accession": "GCA_986269885.1",
                "biosample": "SAMEA114395567",
                "haplotype": "hap1",
                "subspecies": None,
                "autosomes": 16,
                "sex_chromosomes": ["W", "Z"],
            },
        ],
    }
    existing_species = {"Mechanitis polymnia": {"taxon_id": "127245", "assembly_chromosomes": prior_asm}}

    # 1. GoaT returns HTTP 200 with {"results": []} or {} -> fallback preserves prior snapshot
    for empty_goat_body in ({"results": []}, {}):
        session_empty_goat = MagicMock()
        session_empty_goat.get.return_value = MagicMock(status_code=200, json=MagicMock(return_value=empty_goat_body))
        sp_data_1 = {"Mechanitis polymnia": {"taxon_id": "127245"}}
        assert fgd.attach_focal_assembly_chromosomes(
            sp_data_1, existing_species=existing_species, cache_path=tmp_path / "c1.json", session=session_empty_goat
        ) == (0, 0)
        assert sp_data_1["Mechanitis polymnia"]["assembly_chromosomes"] == prior_asm

    # 2. NCBI returns {} or {"total_count": 193} (no reports) and cache has stale 0 -> never writes or caches 0!
    goat_mech = {
        "results": [
            {
                "result": {
                    "assembly_id": "GCA_965197365.1",
                    "scientific_name": "Mechanitis polymnia",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis polymnia"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecPoly1.hap1.1"}],
                    "fields": {"biosample": {"value": "SAMEA112290178"}},
                }
            },
            {
                "result": {
                    "assembly_id": "GCA_986269885.1",
                    "scientific_name": "Mechanitis polymnia",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Mechanitis polymnia"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMecPoly75.hap1.1"}],
                    "fields": {"biosample": {"value": "SAMEA114395567"}},
                }
            },
        ]
    }
    goat_meli = {
        "results": [
            {
                "result": {
                    "assembly_id": "GCA_965234865.1",
                    "scientific_name": "Melinaea ludovica",
                    "lineage": [{"taxon_rank": "species", "scientific_name": "Melinaea ludovica"}],
                    "identifiers": [{"class": "assembly_name", "identifier": "ilMelLudo1.1"}],
                    "fields": {"biosample": {"value": "SAMEA112291297"}},
                }
            }
        ]
    }

    cache_path = tmp_path / "stale_zero_cache.json"
    cache_path.write_text(
        json.dumps({
            "GCA_965197365.1": {"autosomes": 0, "sex_chromosomes": []},
            "GCA_965234865.1": {"autosomes": 0, "sex_chromosomes": []},
        }),
        encoding="utf-8",
    )

    ncbi_calls = []

    def fake_get_empty_ncbi(url, timeout=60):
        resp = MagicMock(status_code=200)
        if "tax_tree%28Mechanitis%29" in url:
            resp.json.return_value = goat_mech
        elif "tax_tree%28Melinaea%29" in url:
            resp.json.return_value = goat_meli
        elif "GCA_965197365.1" in url:
            ncbi_calls.append("GCA_965197365.1")
            resp.json.return_value = {}
        elif "GCA_986269885.1" in url:
            ncbi_calls.append("GCA_986269885.1")
            resp.json.return_value = {"total_count": 193}
        elif "GCA_965234865.1" in url:
            ncbi_calls.append("GCA_965234865.1")
            resp.json.return_value = {"reports": _mk_seq_reports([str(i) for i in range(1, 22)], ["Z"])}
        return resp

    session_empty_ncbi = MagicMock()
    session_empty_ncbi.get.side_effect = fake_get_empty_ncbi

    sp_data_2 = {
        "Mechanitis polymnia": {"taxon_id": "127245"},
        "Melinaea ludovica": {"taxon_id": "331329"},
    }
    sp_count, asm_count = fgd.attach_focal_assembly_chromosomes(
        sp_data_2, existing_species=existing_species, cache_path=cache_path, session=session_empty_ncbi
    )
    assert (sp_count, asm_count) == (2, 3)
    # Cached 0 entries MUST have been refetched
    assert "GCA_965197365.1" in ncbi_calls
    assert "GCA_965234865.1" in ncbi_calls
    # Prior counts preserved for empty {} and {"total_count": 193}; never 0!
    poly = sp_data_2["Mechanitis polymnia"]["assembly_chromosomes"]
    assert (poly["min"], poly["max"]) == (14, 16)
    assert [a["autosomes"] for a in poly["assemblies"]] == [14, 16]
    # Valid refetch overwrote cached 0 for Melinaea ludovica
    ludo = sp_data_2["Melinaea ludovica"]["assembly_chromosomes"]
    assert (ludo["min"], ludo["max"]) == (21, 21)
    saved_cache = json.loads(cache_path.read_text(encoding="utf-8"))
    assert saved_cache["GCA_965234865.1"] == {"autosomes": 21, "sex_chromosomes": ["Z"]}
    assert "GCA_986269885.1" not in saved_cache

