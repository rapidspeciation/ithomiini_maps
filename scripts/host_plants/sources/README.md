# Host-plant source archive

`archive` is a local link to the folder with the full texts that back every "Observed" record. It is not committed,
because most papers are copyrighted. `source_registry.json` lists each file with its SHA-256 hash and where it came
from, so another copy can be checked against the one that was read.

`verify_host_plants.py` reads the archive from here, or from the folder in `HOST_PLANT_ARCHIVE`.
