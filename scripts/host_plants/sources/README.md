# Host-plant source archive

`archive` is a local link to the folder with the full texts that back every "Observed" record. It is not committed,
because most papers are copyrighted. `source_registry.json` lists each file with its SHA-256 hash and where it came
from, so another copy can be checked against the one that was read.

`verify_host_plants.py` reads the archive from here, or from the folder in `HOST_PLANT_ARCHIVE`.

## Data files

Three sources are open data files, each read by its own script in this folder:

| Script | Source | Licence |
|---|---|---|
| `ingest_acg.py` | Caterpillar vouchers from Guanacaste, Costa Rica (Quicke et al. 2025) | CC BY 4.0 |
| `ingest_nhm_hosts.py` | HOSTS database, Natural History Museum, London | CC0 |
| `ingest_mclellan_2024.py` | Heliconiini host tables (McLellan & Montgomery 2024) | CC BY 4.0 |

Each script checks the file's hash and replaces only its own records in `host_plant_ledger.json`, so it can be run again.
The verifier needs the first two files even with `--archive-optional`. Without them the tests cover the other sources only.

## Papers read one by one

`ingest_wave2_primary.py` adds host records quoted from primary papers, one butterfly group at a time. It reads two files
from `archive`: the extraction, and a second reader's decision on every row. A row without a decision stops the run, a
rejected row is never written, and corrections are applied as signed. A pair already in the ledger from the same paper is
updated under its own `record_id`. The signature is kept in each record's `second_reader` field.
