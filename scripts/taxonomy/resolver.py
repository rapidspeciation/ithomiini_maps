"""Deterministic taxonomic resolver for Wings Atlas.

Implements the Stage 0 locked 4-step matching order and 3-case subspecies rule:
  1. Exact full trinomial / full-string match in synonym_map.csv
  2. Exact binomial match in synonym_map.csv with 3-case subspecies handling:
       - Case A (nominotypical spelling correction): mapping_type == "orthographic_variant"
         and old_ssp == old_species_epithet -> respell ssp to corrected species epithet.
       - Case B (species-only synonymy repeating old species epithet):
         mapping_type in ("synonym", "obsolete_genus") and canonical_rank == "species"
         and old_ssp == old_species_epithet -> drop unsupported repeated epithet if
         (target_species + " " + old_ssp) is absent from backbone_taxa and retained_color_forms.
       - Case C (other subspecies epithets preserved verbatim): preserve old_ssp under
         target_species; verify against backbone_taxa / retained_color_forms, else tag
         curation_status = "subspecies_unresolved".
  3. Exact match in backbone_taxa.csv (trinomial, then binomial + color-form check)
  4. Exact match in provisional_taxa.csv
"""
from __future__ import annotations

import csv
import re
from dataclasses import dataclass
from pathlib import Path

NO_SSP_RE = re.compile(r"^\(?\s*no subspecies described\s*\)?$", re.IGNORECASE)
GENUS_SP_RE = re.compile(r"^([A-Z][a-z]+)\s+spp?\.?$", re.IGNORECASE)
HIGHER_RANK_LABEL_RE = re.compile(
    r"(\((family|tribe|subfamily|genus)\)$|^Unknown(\s+species)?$|^NA$)", re.IGNORECASE
)
HIGHER_RANK_RE = re.compile(
    r"(\bspp?\.?$|\((family|tribe|subfamily|genus)\)$|^Unknown(\s+species)?$|^NA$)", re.IGNORECASE
)
HIGHER_RANK_SUFFIX_RE = re.compile(r"(ini|idae|inae|oidea)$", re.IGNORECASE)
PLACEHOLDER_GENERA_LOWER = frozenset({"unknown", "na", "missing", "none"})
COUNT_SUFFIX_RE = re.compile(r"\s*\(\d+\)\s*$")


@dataclass(frozen=True)
class ResolutionResult:
    scientific_name: str
    genus: str
    species: str
    subspecies: str
    scientific_name_original: str
    subspecies_original: str
    curated_name: str
    curation_status: str
    curation_basis: str
    taxon_status: str
    changed: bool
    mapping_type: str = ""
    reference: str = ""
    tribe: str = ""
    family: str = ""
    recorded_as: str = ""

    def name_correction_payload(self) -> dict[str, str] | None:
        if not self.changed:
            return None
        recorded = self.recorded_as or (
            f"{self.scientific_name_original} {self.subspecies_original}".strip()
            if self.subspecies_original
            else self.scientific_name_original
        )
        return {
            "recorded_as": recorded,
            "reference": self.reference or self.curation_basis,
        }


def _clean(value: str | None) -> str:
    if not value:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def _split_binomial(name: str) -> tuple[str, str]:
    parts = name.split()
    if len(parts) >= 2:
        return parts[0], parts[1]
    if len(parts) == 1:
        return parts[0], ""
    return "", ""


def _parse_color_form_names(retained_csv: Path) -> tuple[dict[str, dict[str, str]], int]:
    """Build exact-name lookup for retained color forms (both displayed and original labels)."""
    forms: dict[str, dict[str, str]] = {}
    row_count = 0
    if not retained_csv.exists():
        return forms, row_count
    with retained_csv.open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            row_count += 1
            info = {
                "form_group": row.get("form_group", "").strip(),
                "source_citation": row.get("source_citation", "").strip(),
                "displayed_name": row.get("displayed_name", "").strip(),
            }
            for col in ("displayed_name", "original_name"):
                raw = (row.get(col) or "").strip()
                if not raw:
                    continue
                segments = [s.strip() for s in raw.split(";") if s.strip()]
                lead_species = ""
                for seg in segments:
                    cleaned = COUNT_SUFFIX_RE.sub("", seg).strip()
                    parts = cleaned.split()
                    if len(parts) >= 3 and parts[0][0].isupper():
                        lead_species = f"{parts[0]} {parts[1]}"
                        forms[cleaned.lower()] = info
                    elif lead_species and cleaned:
                        forms[f"{lead_species} {cleaned}".lower()] = info
                    elif cleaned:
                        forms[cleaned.lower()] = info
    return forms, row_count


class TaxonomyResolver:
    def __init__(self, taxonomy_dir: Path) -> None:
        self.taxonomy_dir = Path(taxonomy_dir)
        self.backbone: dict[str, dict[str, str]] = {}
        self.synonyms: dict[str, dict[str, str]] = {}
        self.provisional: dict[str, dict[str, str]] = {}
        self.color_forms: dict[str, dict[str, str]] = {}
        self.color_form_rows_count: int = 0
        self._load()

    def _load(self) -> None:
        with (self.taxonomy_dir / "backbone_taxa.csv").open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                self.backbone[row["scientific_name"].strip()] = row

        with (self.taxonomy_dir / "synonym_map.csv").open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                self.synonyms[row["input_name"].strip()] = row

        with (self.taxonomy_dir / "provisional_taxa.csv").open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                self.provisional[row["input_name"].strip()] = row

        self.color_forms, self.color_form_rows_count = _parse_color_form_names(
            self.taxonomy_dir / "retained_color_forms.csv"
        )

    def _is_in_backbone(self, name: str) -> bool:
        return name in self.backbone

    def _is_color_form(self, trinomial: str) -> bool:
        return trinomial.lower() in self.color_forms

    def _backbone_meta(self, name: str, fallback_sp: str = "") -> tuple[str, str, str]:
        row = self.backbone.get(name) or (self.backbone.get(fallback_sp) if fallback_sp else None)
        if not row:
            return "", "", ""
        return row.get("tribe", ""), row.get("family", ""), row.get("citation", "")

    def resolve(
        self,
        scientific_name: str | None,
        subspecies: str | None = None,
    ) -> ResolutionResult:
        raw_sp = _clean(scientific_name)
        raw_ssp = _clean(subspecies)

        # If a trinomial was passed inside scientific_name with empty subspecies, preserve split cleanly
        if not raw_ssp and len(raw_sp.split()) == 3 and raw_sp not in self.synonyms and raw_sp not in self.provisional:
            parts = raw_sp.split()
            if parts[1].lower() not in ("sp.", "nsp", "nsp1", "nsp2") and not parts[2].startswith("("):
                # Keep full string as candidate trinomial while also knowing its binomial
                candidate_tri = raw_sp
                in_sp = f"{parts[0]} {parts[1]}"
                in_ssp = parts[2]
            else:
                candidate_tri = ""
                in_sp = raw_sp
                in_ssp = ""
        else:
            in_sp = raw_sp
            in_ssp = raw_ssp
            candidate_tri = f"{in_sp} {in_ssp}".strip() if in_ssp else ""

        # Step 1: Exact full trinomial / full string in synonym_map.csv
        if candidate_tri and candidate_tri in self.synonyms:
            rule = self.synonyms[candidate_tri]
            return self._apply_exact_rule(in_sp, in_ssp, rule)

        # Step 2: Exact binomial match in synonym_map.csv (with 3-case subspecies rule)
        if in_sp in self.synonyms:
            rule = self.synonyms[in_sp]
            return self._apply_binomial_rule(in_sp, in_ssp, rule)

        # Step 3: Exact match in backbone_taxa.csv (trinomial, then binomial)
        if candidate_tri and self._is_in_backbone(candidate_tri):
            genus, sp_ep = _split_binomial(in_sp)
            tribe, family, cit = self._backbone_meta(candidate_tri, in_sp)
            is_nom = in_ssp.lower() == sp_ep.lower()
            return ResolutionResult(
                scientific_name=in_sp,
                genus=genus,
                species=sp_ep,
                subspecies=in_ssp,
                scientific_name_original="",
                subspecies_original="",
                curated_name=candidate_tri,
                curation_status="verified_nominotypical" if is_nom else "verified",
                curation_basis=cit,
                taxon_status="accepted",
                changed=False,
                tribe=tribe,
                family=family,
            )

        if candidate_tri and self._is_color_form(candidate_tri) and self._is_in_backbone(in_sp):
            genus, sp_ep = _split_binomial(in_sp)
            tribe, family, _ = self._backbone_meta(in_sp)
            form_info = self.color_forms[candidate_tri.lower()]
            return ResolutionResult(
                scientific_name=in_sp,
                genus=genus,
                species=sp_ep,
                subspecies=in_ssp,
                scientific_name_original="",
                subspecies_original="",
                curated_name=candidate_tri,
                curation_status="retained_color_form",
                curation_basis=form_info["source_citation"],
                taxon_status="retained_color_form",
                changed=False,
                tribe=tribe,
                family=family,
            )

        if in_sp in self.backbone:
            genus, sp_ep = _split_binomial(in_sp)
            tribe, family, cit = self._backbone_meta(in_sp)
            if not in_ssp:
                return ResolutionResult(
                    scientific_name=in_sp,
                    genus=genus,
                    species=sp_ep,
                    subspecies="",
                    scientific_name_original="",
                    subspecies_original="",
                    curated_name=in_sp,
                    curation_status="verified",
                    curation_basis=cit,
                    taxon_status="accepted",
                    changed=False,
                    tribe=tribe,
                    family=family,
                )
            if NO_SSP_RE.match(in_ssp):
                return ResolutionResult(
                    scientific_name=in_sp,
                    genus=genus,
                    species=sp_ep,
                    subspecies="",
                    scientific_name_original="",
                    subspecies_original=in_ssp,
                    curated_name=in_sp,
                    curation_status="verified",
                    curation_basis=cit,
                    taxon_status="accepted",
                    changed=False,
                    tribe=tribe,
                    family=family,
                )
            return ResolutionResult(
                scientific_name=in_sp,
                genus=genus,
                species=sp_ep,
                subspecies=in_ssp,
                scientific_name_original="",
                subspecies_original="",
                curated_name=f"{in_sp} {in_ssp}",
                curation_status="subspecies_unresolved",
                curation_basis=cit,
                taxon_status="accepted_species_subspecies_unresolved",
                changed=False,
                tribe=tribe,
                family=family,
            )

        # Step 4: Exact match in provisional_taxa.csv
        if in_sp in self.provisional:
            prov = self.provisional[in_sp]
            genus, sp_ep = _split_binomial(in_sp)
            return ResolutionResult(
                scientific_name=in_sp,
                genus=genus,
                species=sp_ep,
                subspecies=in_ssp,
                scientific_name_original="",
                subspecies_original="",
                curated_name=in_sp,
                curation_status="provisional",
                curation_basis=prov["source_citation"],
                taxon_status=prov["taxon_status"],
                changed=False,
                tribe=prov.get("tribe", ""),
                family=prov.get("family", ""),
            )

        # Fallback: Higher-rank / unidentified vs unresolved
        genus, sp_ep = _split_binomial(in_sp)
        genus_sp_match = GENUS_SP_RE.match(in_sp)
        is_higher_rank_label = bool(HIGHER_RANK_LABEL_RE.search(in_sp))
        is_higher_rank = bool(HIGHER_RANK_RE.search(in_sp)) or (
            len(in_sp.split()) == 1 and bool(HIGHER_RANK_SUFFIX_RE.search(in_sp))
        )
        if not in_sp or len(in_sp.split()) == 1 or is_higher_rank:
            resolved_genus = ""
            if genus_sp_match:
                cand_genus = genus_sp_match.group(1)
                if (
                    cand_genus.lower() not in PLACEHOLDER_GENERA_LOWER
                    and not HIGHER_RANK_SUFFIX_RE.search(cand_genus)
                ):
                    resolved_genus = cand_genus
            elif (
                len(in_sp.split()) == 1
                and genus
                and not is_higher_rank_label
                and genus.lower() not in PLACEHOLDER_GENERA_LOWER
                and not HIGHER_RANK_SUFFIX_RE.search(genus)
            ):
                resolved_genus = genus
            return ResolutionResult(
                scientific_name=in_sp,
                genus=resolved_genus,
                species="",
                subspecies=in_ssp,
                scientific_name_original="",
                subspecies_original="",
                curated_name=in_sp,
                curation_status="not_curated",
                curation_basis="higher_rank_or_unidentified",
                taxon_status="higher_rank_or_unidentified",
                changed=False,
            )

        return ResolutionResult(
            scientific_name=in_sp,
            genus=genus,
            species=sp_ep,
            subspecies=in_ssp,
            scientific_name_original="",
            subspecies_original="",
            curated_name=candidate_tri or in_sp,
            curation_status="not_found",
            curation_basis="absent_from_backbone",
            taxon_status="unresolved",
            changed=False,
        )

    def _apply_exact_rule(
        self,
        in_sp: str,
        in_ssp: str,
        rule: dict[str, str],
    ) -> ResolutionResult:
        canon = rule["canonical_name"]
        canon_rank = rule["canonical_rank"]
        mtype = rule["mapping_type"]
        ref = rule["mapping_authority_citation"]
        parts = canon.split()
        target_sp = f"{parts[0]} {parts[1]}"
        target_ssp = parts[2] if canon_rank == "subspecies" and len(parts) >= 3 else ""
        genus, sp_ep = parts[0], parts[1]
        tribe, family, _ = self._backbone_meta(canon, target_sp)

        changed = (target_sp != in_sp) or (target_ssp != in_ssp)
        recorded_input = f"{in_sp} {in_ssp}".strip() if in_ssp else in_sp
        status = "synonym_resolved"
        if mtype in ("orthographic_variant", "subspecies_typo"):
            status = "spelling_corrected"
        elif mtype == "dore_crosswalk":
            status = "dore_crosswalk_resolved"

        return ResolutionResult(
            scientific_name=target_sp,
            genus=genus,
            species=sp_ep,
            subspecies=target_ssp,
            scientific_name_original=in_sp if changed else "",
            subspecies_original=in_ssp if (changed and in_ssp and in_ssp != target_ssp) else "",
            curated_name=canon,
            curation_status=status,
            curation_basis=ref,
            taxon_status="accepted",
            changed=changed,
            mapping_type=mtype,
            reference=ref,
            tribe=tribe,
            family=family,
            recorded_as=recorded_input if changed else "",
        )

    def _apply_binomial_rule(
        self,
        in_sp: str,
        in_ssp: str,
        rule: dict[str, str],
    ) -> ResolutionResult:
        canon = rule["canonical_name"]
        canon_rank = rule["canonical_rank"]
        mtype = rule["mapping_type"]
        ref = rule["mapping_authority_citation"]
        recorded_input = f"{in_sp} {in_ssp}".strip() if in_ssp else in_sp

        old_parts = in_sp.split()
        old_sp_ep = old_parts[1] if len(old_parts) >= 2 else ""

        t_parts = canon.split()
        target_sp = f"{t_parts[0]} {t_parts[1]}"
        target_genus, target_sp_ep = t_parts[0], t_parts[1]
        rule_ssp = t_parts[2] if canon_rank == "subspecies" and len(t_parts) >= 3 else ""

        tribe, family, _ = self._backbone_meta(canon, target_sp)
        base_status = (
            "spelling_corrected"
            if mtype == "orthographic_variant"
            else ("dore_crosswalk_resolved" if mtype == "dore_crosswalk" else "synonym_resolved")
        )

        # No subspecies on input record (or monotypic placeholder annotation)
        if not in_ssp or NO_SSP_RE.match(in_ssp):
            orig_ssp = in_ssp if (in_ssp and in_ssp != rule_ssp) else ""
            return ResolutionResult(
                scientific_name=target_sp,
                genus=target_genus,
                species=target_sp_ep,
                subspecies=rule_ssp,
                scientific_name_original=in_sp,
                subspecies_original=orig_ssp,
                curated_name=canon,
                curation_status=base_status,
                curation_basis=ref,
                taxon_status="accepted",
                changed=True,
                mapping_type=mtype,
                reference=ref,
                tribe=tribe,
                family=family,
                recorded_as=recorded_input,
            )

        # Case A: Nominotypical spelling correction (orthographic_variant + old_ssp == old_species_epithet)
        if (
            mtype == "orthographic_variant"
            and canon_rank == "species"
            and in_ssp.lower() == old_sp_ep.lower()
        ):
            new_ssp = target_sp_ep
            cand = f"{target_sp} {new_ssp}"
            if self._is_in_backbone(cand) or self._is_color_form(cand):
                status = "spelling_corrected"
                tstatus = "accepted"
            else:
                status = "subspecies_unresolved"
                tstatus = "accepted_species_subspecies_unresolved"
            return ResolutionResult(
                scientific_name=target_sp,
                genus=target_genus,
                species=target_sp_ep,
                subspecies=new_ssp,
                scientific_name_original=in_sp,
                subspecies_original=in_ssp,
                curated_name=cand,
                curation_status=status,
                curation_basis=ref,
                taxon_status=tstatus,
                changed=True,
                mapping_type=mtype,
                reference=ref,
                tribe=tribe,
                family=family,
                recorded_as=recorded_input,
            )

        # Case B: Species-only synonymy repeating the old species epithet
        if (
            mtype in ("synonym", "obsolete_genus")
            and canon_rank == "species"
            and in_ssp.lower() == old_sp_ep.lower()
        ):
            cand = f"{target_sp} {in_ssp}"
            if self._is_in_backbone(cand):
                return ResolutionResult(
                    scientific_name=target_sp,
                    genus=target_genus,
                    species=target_sp_ep,
                    subspecies=in_ssp,
                    scientific_name_original=in_sp,
                    subspecies_original="",
                    curated_name=cand,
                    curation_status=base_status,
                    curation_basis=ref,
                    taxon_status="accepted",
                    changed=True,
                    mapping_type=mtype,
                    reference=ref,
                    tribe=tribe,
                    family=family,
                    recorded_as=recorded_input,
                )
            if self._is_color_form(cand):
                return ResolutionResult(
                    scientific_name=target_sp,
                    genus=target_genus,
                    species=target_sp_ep,
                    subspecies=in_ssp,
                    scientific_name_original=in_sp,
                    subspecies_original="",
                    curated_name=cand,
                    curation_status="retained_color_form",
                    curation_basis=ref,
                    taxon_status="retained_color_form",
                    changed=True,
                    mapping_type=mtype,
                    reference=ref,
                    tribe=tribe,
                    family=family,
                    recorded_as=recorded_input,
                )
            # Drop unsupported nominotypical epithet; preserve it in subspecies_original
            return ResolutionResult(
                scientific_name=target_sp,
                genus=target_genus,
                species=target_sp_ep,
                subspecies="",
                scientific_name_original=in_sp,
                subspecies_original=in_ssp,
                curated_name=target_sp,
                curation_status=base_status,
                curation_basis=ref,
                taxon_status="accepted",
                changed=True,
                mapping_type=mtype,
                reference=ref,
                tribe=tribe,
                family=family,
                recorded_as=recorded_input,
            )

        # Case C: Subspecies-rank rule with repeated/matching epithet -> canonical trinomial
        if canon_rank == "subspecies" and in_ssp.lower() in (old_sp_ep.lower(), rule_ssp.lower()):
            return ResolutionResult(
                scientific_name=target_sp,
                genus=target_genus,
                species=target_sp_ep,
                subspecies=rule_ssp,
                scientific_name_original=in_sp,
                subspecies_original=in_ssp if in_ssp != rule_ssp else "",
                curated_name=canon,
                curation_status=base_status,
                curation_basis=ref,
                taxon_status="accepted",
                changed=True,
                mapping_type=mtype,
                reference=ref,
                tribe=tribe,
                family=family,
                recorded_as=recorded_input,
            )

        # Case C (general): Preserve other subspecies epithets verbatim under target_species
        cand = f"{target_sp} {in_ssp}"
        if self._is_in_backbone(cand):
            status = base_status
            tstatus = "accepted"
        elif self._is_color_form(cand):
            status = "retained_color_form"
            tstatus = "retained_color_form"
        else:
            status = "subspecies_unresolved"
            tstatus = "accepted_species_subspecies_unresolved"

        return ResolutionResult(
            scientific_name=target_sp,
            genus=target_genus,
            species=target_sp_ep,
            subspecies=in_ssp,
            scientific_name_original=in_sp,
            subspecies_original="",
            curated_name=cand,
            curation_status=status,
            curation_basis=ref,
            taxon_status=tstatus,
            changed=True,
            mapping_type=mtype,
            reference=ref,
            tribe=tribe,
            family=family,
            recorded_as=recorded_input,
        )

    def resolve_record(self, record: dict) -> ResolutionResult:
        return self.resolve(record.get("scientific_name"), record.get("subspecies"))
