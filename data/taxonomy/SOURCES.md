# Wings Atlas Self-Contained Taxonomic Backbone — Sources & Primary Adjudication Ledger

**Generated for:** Phase 2 Wave 1 (Self-Contained Curated Taxonomy Backbone)  
**Builder:** [`scripts/taxonomy/build_backbone.py`](../../scripts/taxonomy/build_backbone.py)  
**Resolver:** [`scripts/taxonomy/resolver.py`](../../scripts/taxonomy/resolver.py)  
**Verifier:** [`scripts/taxonomy/verify_backbone_and_atlas.py`](../../scripts/taxonomy/verify_backbone_and_atlas.py)

---

## 1. Core Backbone Archive & Checksums

- **Primary American Butterfly Checklist:** Warren, A. D., K. J. Davis, E. M. Stangeland, J. P. Pelham, K. R. Willmott & N. V. Grishin (2024). *Illustrated Lists of American Butterflies (North and South American Butterflies)*, checklist snapshot **`9-III-2024`** (`https://www.butterfliesofamerica.com/L/All.htm`).
  - Parsed JSON archive (`boa_taxa.json`): **17,518** accepted rows (**17,517** unique names; 1 exact duplicate row for *Hamadryas iphthime joannae* at upstream HTML lines 17161 and 17171 collapsed deterministically).
  - **`boa_taxa.json` SHA-256:** `156a079153ea6bf95c4b61e7cbe6a10dc63c5cb9299176a15ac655c912a18059`
  - **Upstream BoA HTML (`metadata.source_sha256`, retrieved 2026-09-07):** `191c15c7797f5546e49d63e20010b82bc050c9615a377cb7c1bd0602bad66330`

---

## 2. Specialist Revisions & Operational Policy Bibliography

1. **Lamas, G. (ed.) (2004).** *Atlas of Neotropical Lepidoptera. Checklist: Part 4A. Hesperioidea – Papilionoidea.* Association for Tropical Lepidoptera / Scientific Publishers, Gainesville, FL. (Indexed online via Butterflies of America type pages and Markku Savela's Funet `[NL4A]` reference numbers.)
2. **van der Heijden, E. S. M., et al. (2025).** Phylogenomic revision of *Mechanitis* and *Melinaea* (*Proceedings of the National Academy of Sciences*, PNAS). Basis for recognizing ***Melinaea mothone*** (with subspecies *mothone* and *messenina*), transferring *Mechanitis mazaeus deceptus/messenoides/holmgreni* to *Mechanitis messenoides*, *M. isthmia veritabilis* to *M. polymnia veritabilis*, and *Melinaea ethra* subspecies transfers (*imitata*, *messatis*, *cydon*, *lamasi*, *maelus*, *scylax*).
3. **Doré, M., K. Willmott, et al. (2021/2022).** Anthropogenic pressures coincide with Neotropical biodiversity hotspots in a flagship butterfly group. *Diversity and Distributions*, 28:2659–2677 (`https://doi.org/10.1111/ddi.13455`). Public datasets: Zenodo `5777452` (`10.5281/zenodo.5777452`, occurrence grid records) and Zenodo `5777463` (`10.5281/zenodo.5777463`, mimicry ring classification).
4. **Kozak, K. M., N. Wahlberg, A. F. E. Neild, K. K. Dasmahapatra, J. Mallet & C. D. Jiggins (2015).** Multilocus species trees show the recent adaptive radiation of the mimetic *Heliconius* butterflies. *Molecular Phylogenetics and Evolution* 83:263–273. Basis for folding *Neruda* (*H. aoede*, *H. godmani*, *H. metharme*, *H. metis* + subspecies) and *Laparus* (*H. doris*) into ***Heliconius***.
5. **Rosser, N. & J. Mallet (2024).** *Heliconius* taxonomic checklist and geographic synthesis.
6. **Zhang, J., Q. Cong, J. Shen, E. Brockmann & N. V. Grishin (2019).** Genomics-guided refinement of butterfly taxonomy (*Taxonomic Report of the International Lepidoptera Survey*). Basis for folding *Agraulis* into ***Dione*** (*Agraulis vanillae* → *Dione vanillae*).
7. **Núñez, R., et al. (2022)** (operational aggregate policy). Although Núñez et al. (2022) and BoA `9-III-2024` split *Dione vanillae* and *Dryas iulia* into regional species, **30,019 of 50,272** records (59.7%) in the atlas carry no subspecies label; we retain the Lamas (2004) broad species aggregates *Dione vanillae* and *Dryas iulia* while keeping all constituent subspecies (`forbesi`, `galapagensis`, `incarnata`, `insularis`, `lucina`, `maculosa`, `nigrior`, `vanillae`; `alcionea`, `dominicana`, `framptoni`, `lucia`, `martinica`, `moderata`, `warneri`) accepted in `backbone_taxa.csv`.
8. **Penz, C. M., M. A. Marín & A. V. L. Freitas (2014).** *Zootaxa* 3873:501–548. Basis for ***Cithaerias aurora*** (+ *C. aurora aurora*) and synonymy of *C. phantoma* under *C. aurora*.
9. **Penz, C. M. (2021).** *Zootaxa* 4963:1–50. Basis for ***Cithaerias esmeralda*** (stat. rev.) and synonymy of *C. pellucida* and *C. philis* under *C. andromeda*.
10. **Zacca, T., R. R. Siewert, M. M. Casagrande, O. H. H. Mielke & A. V. L. Freitas (2016).** *Zootaxa* 4078:366–386. Basis for post-Lamas Brazilian Haeterini species ***Pierella keithbrowni***, ***Pierella kesselringi***, and ***Pierella nice***.
11. **Matos-Maraví, P., et al. (2019).** Phylogenomics and historical biogeography of Haeterini.
12. **de Moya, R. S., et al. (2017).** Phylogenetics of Argynnini (*Speyeria* folded into ***Argynnis***, matching BoA `9-III-2024`).
13. **Mallet, J., M. Beltrán, W. Neukirchen & M. Linares (2007).** Natural hybridization in heliconiine butterflies (*BMC Evolutionary Biology* 7:28). Basis for flagging ***Heliconius hippola*** as a named wild hybrid (`provisional_taxa.csv`).
14. **Catalogue of Life XR 2026 (`dataset/3LR`, ChecklistBank)** & **Global Lepidoptera Index (`dataset/55434`, ChecklistBank)** & **GBIF Backbone Taxonomy**. Basis for verifying the 11 non-focal Meier Group moths, *Necyria bellona*, *Eresia mimas*, *Eresia quintilla*, and the 2 Old World Argynnini geographic outliers (*Argynnis paphia*, *Issoria hanningtoni*).

---

## 3. Primary-Source Adjudication Table (15 / 15 Verified; 0 Unresolved)

All 13 BoA-absent focal synonyms, plus the `Elzunia humboldtii bonplandii` spelling variant, plus Doré's `Pseudoscada timnaCOSTARICA` (18 rows) were checked live against primary type-specimen pages and checklists during Wave 1. **Zero** items required deferral to `unresolved_pending_review.csv`.

| # | Input Taxon | Adjudicated Canonical Target | Rank | Records | Primary Source Verification (Exact URL / Reference) | Notes |
|---:|---|---|---|---:|---|---|
| 1 | *Callithomia callipero* | *Callithomia lenea agrippina* | subspecies | 1 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Callithomia_lenea_agrippina_a.htm) (`callipero Bates 1863 ST Panama` listed as junior synonym under *Callithomia lenea agrippina*); Lamas (2004) | Verified |
| 2 | *Episcada carcinia* | *Episcada sylvo* | species | 96 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Episcada_sylvo_a.htm) (`carcinia Schaus 1902 T Brazil (Pr)` listed as junior synonym under *Episcada sylvo*); Lamas (2004) | Verified |
| 3 | *Episcada helena* | *Episcada salvinia apia* | subspecies | 5 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Episcada_salvinia_apia_a.htm) (`helena Haensch 1905 HT Colombia` listed as junior synonym under *Episcada salvinia apia*); Lamas (2004) | Verified |
| 4 | *Forbestra huallaga* | *Forbestra olivencia* | species | 6 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Forbestra_o_olivencia_a.htm) (`huallaga Staudinger [1884] HT Peru` listed as junior synonym under *Forbestra olivencia olivencia*); Lamas (2004) | Mapped at species rank (records carry no subspecies) |
| 5 | *Hypoleria mirza* (+ *H. mirza riffarthi*) | *Hypoleria lavinia* (+ *H. lavinia riffarthi*) | species (trinomial: subspecies) | 7 | Lamas (2004, Checklist Part 4A `#327a`: *Ithomia mirza* Hewitson, 1869 replacement name / junior synonym of *H. lavinia lavinia*, indexed at [Funet Hypoleria](https://www.nic.funet.fi/pub/sci/bio/life/insecta/lepidoptera/ditrysia/papilionoidea/nymphalidae/danainae/hypoleria/)); [BoA type page](https://www.butterfliesofamerica.com/L/t/Hypoleria_lavinia_riffarthi_a.htm) (`riffarthi Haensch 1905 HT Ecuador` under *H. lavinia riffarthi*, Lamas 2004 `#327p`); CoL XR `5J38B` / GLI `516385` | All 7 disk records are *H. mirza riffarthi* → *H. lavinia riffarthi* |
| 6 | *Oleria placidina* | *Oleria ilerdina* | species | 2 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Oleria_i_ilerdina_a.htm) (`placidina d'Almeida 1964 HT Brazil (Am)` listed as junior synonym under *Oleria ilerdina ilerdina*); Lamas (2004) | Mapped at species rank |
| 7 | *Pteronymia aselliata* | *Pteronymia andreas* | species | 1 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Pteronymia_andreas_a.htm) (`aselliata Haensch 1903 LT Ecuador` listed as junior synonym under *Pteronymia andreas andreas*); Lamas (2004) | Mapped at species rank |
| 8 | ***Pteronymia bueya*** | ***Pteronymia tamina*** | species | 4 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Pteronymia_tamina_a.htm) (`bueya Haensch 1909 LT Bolivia` listed as junior synonym under *Pteronymia tamina tamina*); Lamas (2004) | **CORRECTED** from erroneous Stage 0 tentative target *P. granica*! |
| 9 | *Pteronymia nepiscada* | *Episcada hymenaea hymenaea* | subspecies | 3 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Episcada_h_hymenaea_a.htm) (`nepiscada Haensch 1905 HT [Bolivia]` listed as junior synonym under *Episcada hymenaea hymenaea*); Lamas (2004) | Verified |
| 10 | *Pteronymia olyrilla* | *Pteronymia picta notilla* | subspecies | 1 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Pteronymia_picta_notilla_a.htm) (`olyrilla Butler & Druce 1872 ST Costa Rica` listed as junior synonym under *Pteronymia picta notilla*); Lamas (2004) | Verified |
| 11 | *Pteronymia splendida* | *Pteronymia picta picta* | subspecies | 1 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Pteronymia_p_picta_a.htm) (`splendida Haensch 1905 HT Colombia` listed as junior synonym under *Pteronymia picta picta*); Lamas (2004) | Verified |
| 12 | *Pierella dracontis* | *Pierella hyalinus* | species | 3 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Pierella_h_hyalinus_a.htm) (`dracontis Hübner [1819] NT Surinam` listed as junior synonym under *Pierella hyalinus hyalinus*); Lamas (2004) | Mapped at species rank |
| 13 | *Podotricha euchroia* | *Podotricha judith* | species | 19 | [BoA type page](https://www.butterfliesofamerica.com/L/t/Podotricha_j_judith_a.htm) (`euchroia Doubleday [1847] T Colombia` listed as junior synonym under *Podotricha judith judith*); Lamas (2004) | Mapped strictly at species rank (no *P. judith euchroia* in BoA); Case B drops repeated `euchroia` on 12 *P. euchroia euchroia* records into `subspecies_original` |
| 14 | *Elzunia humboldtii bonplandii* | *Elzunia bomplandii* | species | 12 | [BoA species page](https://www.butterfliesofamerica.com/L/t/Elzunia_bomplandii_a.htm) (original spelling *Helicona bomplandii* Guérin-Méneville, [1844]); [GBIF Backbone 12206690](https://www.gbif.org/species/12206690); [CoL XR BLBM8](https://www.checklistbank.org/dataset/3LR/taxon/BLBM8) (`Elzunia humboldtii bonplandii`); Lamas (2004, `#18a`); Fox (1956, *Bull. Am. Mus. Nat. Hist.* 111(1):62) | Verified spelling variant & trinomial override |
| 15 | *Pseudoscada timnaCOSTARICA* | *Pseudoscada pusio* | species | 18 | Doré et al. (2021) `Ithomiini_mimicry_classification.xlsx` row 1265 (`P. pusio` absent from Doré species list) & Doré et al. (2022) `Ithomiini_grid_cell_records.xlsx` (all 18 rows strictly in Nicaragua [1], Costa Rica [8], Panama [9]); [BoA species page](https://www.butterfliesofamerica.com/L/t/Pseudoscada_pusio_a.htm) (*Pseudoscada pusio* (Godman & Salvin, 1877), "Timna Clearwing", Nicaragua to Panama); [CoL XR 5KQXF](https://www.checklistbank.org/dataset/3LR/taxon/5KQXF) (*Pseudoscada utilla pusio*) | Verified Doré geographic lineage crosswalk |

---

## 4. Corrections Made to Legacy Display Rules During Programmatic BoA Verification

Programmatic verification of all 143 legacy display rules (`public/data/taxonomy_name_corrections.json`) against `boa_taxa.json` identified 5 legacy targets absent from BoA `9-III-2024` (typos or junior subspecies synonyms), all corrected against BoA type pages and Lamas (2004):

| Legacy Display Rule | Legacy Target (Absent from BoA) | Corrected BoA `9-III-2024` Target | Primary Citation |
|---|---|---|---|
| *Eueides cleobaea zorcaon* | *Eueides isabella zorcaon* | ***Eueides isabella eva*** | Lamas (2004, `#2385h`); Pelham (2008, *J. Res. Lepid.* 40:293); [BoA](https://www.butterfliesofamerica.com/L/t/Eueides_isabella_eva_a.htm) |
| *Heliconius numatus isabellinus* | *Heliconius numata isabellinus* | ***Heliconius numata aurora*** | [BoA type page](https://www.butterfliesofamerica.com/L/t/Heliconius_numata_a.htm) (`isabellinus Bates 1862 T Brazil (Am)` under *H. numata aurora*) |
| *Heliconius numatus mira* | *Heliconius numata mira* | ***Heliconius numata mirus*** | [BoA](https://www.butterfliesofamerica.com/L/t/Heliconius_numata_mirus_a.htm) (masculine gender agreement: *mirus* Weymer, 1894) |
| *Heliconius numatus spadicarius* | *Heliconius numata spadicarius* | ***Heliconius numata mirus*** | [BoA type page](https://www.butterfliesofamerica.com/L/t/Heliconius_numata_a.htm) (`spadicarius Weeks 1901 T Bolivia` under *H. numata mirus*) |
| *Hypothyris noinonia apollonis* | *Hypothyris ninonia apollonis* | ***Hypothyris ninonia apollinis*** | [BoA](https://www.butterfliesofamerica.com/L/t/Hypothyris_ninonia_apollinis_a.htm) (*apollinis* Staudinger, 1884; legacy rule misspelled `apollonis`) |

---

## 5. Non-Focal Meier Group Taxa Verified Outside BoA `9-III-2024`

| Taxon | Family | Primary Checklist Citation |
|---|---|---|
| *Agyrtidia uranophila* | Erebidae | [CoL XR `BBVG`](https://www.checklistbank.org/dataset/3LR/taxon/BBVG); GLI `316800` |
| *Angelabella tecomae* | Gracillariidae | [CoL XR `DYQT`](https://www.checklistbank.org/dataset/3LR/taxon/DYQT); Vargas & Parra (2005) |
| *Chetone histrio* | Erebidae | [CoL XR `TYJ4`](https://www.checklistbank.org/dataset/3LR/taxon/TYJ4); GLI `321486` |
| *Chetone ithrana* | Erebidae | [CoL XR `TYJ8`](https://www.checklistbank.org/dataset/3LR/taxon/TYJ8); GLI `321485` |
| *Chetone mimica* | Erebidae | [CoL XR `TYJC`](https://www.checklistbank.org/dataset/3LR/taxon/TYJC); GLI `321487` |
| *Dioptis charon* | Notodontidae | [CoL XR `36BR3`](https://www.checklistbank.org/dataset/3LR/taxon/36BR3); GLI `328321` |
| *Dioptis pallene* | Notodontidae | [CoL XR `36BRG`](https://www.checklistbank.org/dataset/3LR/taxon/36BRG); GLI `328333` |
| *Dysschema buckleyi* | Erebidae | [CoL XR `6DSH5`](https://www.checklistbank.org/dataset/3LR/taxon/6DSH5); GLI `321561` |
| *Eucyane celadon* | Erebidae | [GBIF Backbone `10379581`](https://www.gbif.org/species/10379581); *Phalaena celadon* Cramer, [1777] |
| *Gazera heliconioides* | Castniidae | [GBIF Backbone `5141558`](https://www.gbif.org/species/5141558); [CoL XR `3FG3S`](https://www.checklistbank.org/dataset/3LR/taxon/3FG3S) / GLI `422599` (*Prometheus heliconioides*) |
| *Notophyson heliconides* | Erebidae | [CoL XR `47XRH`](https://www.checklistbank.org/dataset/3LR/taxon/47XRH); GLI `321860` |
| *Necyria bellona* | Riodinidae | [CoL XR `747KP`](https://www.checklistbank.org/dataset/3LR/taxon/747KP); GLI `461859` (*Lyropteryx bellona* in BoA 9-III-2024) |
| *Eresia mimas* | Nymphalidae | [CoL XR `6GH56`](https://www.checklistbank.org/dataset/3LR/taxon/6GH56); GLI `498824` (*Eresia ithomioides mimas* in BoA 9-III-2024) |
| *Eresia quintilla* | Nymphalidae | [CoL XR `6GH4S`](https://www.checklistbank.org/dataset/3LR/taxon/6GH4S); GLI `498828` (*Eresia ithomioides quintilla* in BoA 9-III-2024) |

---

## 6. Round 1 Adjudication: Trapped Species-Rank Trinomials & Cited Subspecies Typos

### 6.1 Unambiguous Species-Rank `trinomial_override` Rules (31 rules; 512 records / 185 thinned SDM points)

An audit of all 37 focal-tribe `subspecies_unresolved` trinomials whose `Genus + subspecies_epithet` matches an accepted species in `backbone_taxa.csv` (528 records; 190 thinned SDM points) confirmed **31 unambiguous historical subspecies combinations** now accepted at species rank in BoA `9-III-2024` (and Lamas 2004 / Doré 2021 / Penz et al. 2014 / Rosser & Mallet 2024):

- *Heliconius sapho hewitsoni* → *Heliconius hewitsoni* (117), *Ceratinia tutia poecila* → *Ceratinia poecila* (83), *Heliconius cydno pachinus* → *Heliconius pachinus* (78), *Pteronymia oneida asopo* → *Pteronymia asopo* (45), *Olyras crathis theon* → *Olyras theon* (40), *Pseudoscada timna pusio* → *Pseudoscada pusio* (40), *Cithaerias pireta aurorina* → *Cithaerias aurorina* (17), *Pteronymia alissa andreas* → *Pteronymia andreas* (16), *Episcada sulphurea arcadia* → *Episcada arcadia* (9), *Oleria victorine paula* → *Oleria paula* (7), *Melinaea ludovica idae* → *Melinaea idae* (6), *Hyposcada illinissa dujardini* → *Hyposcada dujardini* (6), *Melinaea ethra lilis* → *Melinaea lilis* (5), *Mechanitis lysimnia menapis* → *Mechanitis menapis* (5), *Pteronymia teresita thabena* → *Pteronymia thabena* (5), *Hypomenitis libethris dercetis* → *Hypomenitis dercetis* (4), *Pteronymia gertschi sexpunctata* → *Pteronymia sexpunctata* (4), *Ithomia agnosia pseudoagalla* → *Ithomia pseudoagalla* (3), *Pierella astyoche lucia* → *Pierella lucia* (2), *Philaethria dido diatonica* → *Philaethria diatonica* (2), *Euptoieta claudia hortensia* → *Euptoieta hortensia* (2), *Hyalyris oulita ocna* → *Hyalyris ocna* (2), *Napeogenes inachia pharo* → *Napeogenes pharo* (2), *Pteronymia zerlina alina* → *Pteronymia alina* (2), *Napeogenes apulia lycora* → *Napeogenes lycora* (2), *Veladyris pardalis cytharista* → *Veladyris cytharista* (2), *Godyris nepos hewitsoni* → *Godyris hewitsoni* (2), *Cithaerias pyritosa aurora* → *Cithaerias aurora* (1; Penz et al. 2014), *Euptoieta claudia sunides* → *Euptoieta sunides* (1), *Napeogenes apulia sulphureophila* → *Napeogenes sulphureophila* (1), and *Oleria onega agarista* → *Oleria agarista* (1).

### 6.2 Excluded / Ambiguous Trinomials Retained Unmoved (6 combinations; 16 records / 5 thinned points)

The remaining **6** combinations were intentionally **not** auto-reassigned and remain flagged `subspecies_unresolved` pending specimen review:

| Recorded Trinomial | Records (Thinned) | Geography / Institution | Reason Excluded from Automatic Species Transfer |
|---|---:|---|---|
| *Heliconius timareta tristero* | 10 (2) | Colombia | Rank disputed between primary authorities: Brower (1996) & BoA `9-III-2024` list *H. tristero* as a species, whereas Mérot et al. (2013) & Rosser & Mallet (2024) place *tristero* as a subspecies of *H. timareta*. Conservatively retained under *H. timareta*. |
| *Melinaea ethra mnemopsis* | 2 (1) | Bolivia (RBINS) | Ambiguous historical museum label (*M. mnemopsis* TL Peru; *M. ethra* complex revised by van der Heijden et al. 2025). |
| *Heliconius melpomene cydno* | 1 (0) | Colombia (IAvH) | Likely hybrid (*H. melpomene* × *H. cydno*) or concatenated two-species label. |
| *Heliconius melpomene numata* | 1 (0) | Colombia (IAvH) | Likely mislabeled / concatenated two-species label (*H. melpomene* + *H. numata*). |
| *Heliconius melpomene heurippa* | 1 (1) | Colombia (IAvH) | Hybrid species (*H. heurippa*, Mavárez et al. 2006) recorded under *H. melpomene* at the same institution as the two concatenated labels above. |
| *Napeogenes inachia paruensis* | 1 (1) | Peru (CLEV) | Geographic mismatch (*Napeogenes paruensis* d'Almeida, 1958 has TL Pará, Brazil / Guianas; specimen is from Huallaga, Peru). |

### 6.3 Cited `subspecies_typo` Rules (15 rules; 5,382 records) & Skipped Legacy Auto-Matcher Changes

Fifteen verified 1-edit subspecies misspellings matching an exact accepted BoA `9-III-2024` subspecies of the same species were added to `synonym_rules.csv`:

- **High-volume unresolved misspellings (9 rules; 5,372 records):** *Dione juno huascama* → *huascuma* (5,229), *Pierella luna palida* → *pallida* (71), *Dione moneta poeyi* → *poeyii* (21), *Heliconius hecalesia logarena* → *longarena* (17), *Heliconius burneyi lindingii* → *lindigii* (11), *Scada zibia quotodiana* → *quotidiana* (6), *Melinaea marsaeus riley* → *rileyi* (6), *Eueides lampeto acacates* → *acacetes* (6), *Melinaea mnasias erastosthenes* → *eratosthenes* (5).
- **Restored genuine GBIF typos compared to baseline `2c7c07b` (6 rules; 10 records):** *Episcada polita cabensis* → *cabenis* (4), *Pierella lena hrasiliensis* → *brasiliensis* (2), *Heliconius clysonymus hygiona* → *hygiana* (1), *Heliconius burneyi nuebneri* → *huebneri* (1), *Heliconius erato demaphoon* → *demophoon* (1), *Ceratinia tutia tufia* → *tutia* (1).
- **Intentionally skipped legacy auto-matcher rewrites (3 groups; 9 records):** *Pierella luna pallida* → *palida* (4; legacy matcher inverted valid BoA spelling), *Hypoleria lavinia vaniliana* → *vanilia* (1; legacy matcher overwrote valid BoA subspecies), and *Hypothyris euclea eucania* → *leucania* (4; neither spelling is accepted in BoA `9-III-2024`).
