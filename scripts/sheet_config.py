"""Google Sheets configuration for Sanger collection and taxonomy data.

Kept strictly side-effect-free (zero file I/O, zero sequencing_evidence.json or
SANGER_KEYCHECK loading) so public refresh tooling and data pipelines can share
Sheet URLs without touching local evidence state.
"""

GOOGLE_SHEET_ID = "1QZj6YgHAJ9NmFXFPCtu-i-1NDuDmAdMF2Wogts7S2_4"
SHEET_GIDS = {
    "Collection_data": "900206579",
    "Photo_links": "439406691",
    "Taxonomy_v18Jun25": "1251116294",
}


def get_google_export_url(gid):
    """Generate CSV export URL for a Google Sheet tab."""
    return f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/export?format=csv&gid={gid}"
