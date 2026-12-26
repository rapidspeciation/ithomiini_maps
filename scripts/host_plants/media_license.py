"""Which photos may be published: an open license and a credit that GBIF gives for the image itself.

Only values of the archive's multimedia.txt belong here. The license, collector or rights holder of the specimen record
says nothing about who made the photo, so it is never used instead.
"""
from __future__ import annotations

import re
from typing import Any

CC0 = "CC0 1.0"
CC_URL = re.compile(
    r"^https?://(?:www\.)?creativecommons\.org/"
    r"(?:licenses/(?P<kind>by(?:-nc)?)/(?P<version>[1-4]\.0)|publicdomain/zero/1\.0)"
    r"/?(?:legalcode(?:\.en)?|deed\.en)?/?$", re.I)
# What some publishers write when they do not know the name.
NO_NAME = re.compile(
    r"^(?:\(?anon(?:ymous|ymus|\.)?\)?|unknown|not? (?:given|available|provided|recorded|data|name|disponible)|none|null|nan|n/?a|"
    r"s\.? ?n\.?|sin (?:nombre|datos)|desconocido|[\W\d_]*)$", re.I)
PRIVATE = re.compile(r"\b(?:CAM|FS|FD)[-_]?\d{3,}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

LICENSE_POLICY = {
    "basis": "multimedia.txt of the GBIF download: license, creator and rightsHolder of the image itself",
    "commercial_safe": [CC0, "CC BY"],
    "non_commercial": ["CC BY-NC"],
    "text": (
        "Only photos that GBIF itself lists as CC0 1.0, CC BY or CC BY-NC (versions 1.0 to 4.0), with a named creator or "
        "rights holder unless CC0. Photos without a license, with other terms, ShareAlike or NoDerivatives are left out. "
        "The license of the specimen record is never used for a photo."
    ),
}


def parse_media_license(raw: str | None) -> dict[str, Any] | None:
    """The license fields of an item, or None when the license is missing or not on the list."""
    match = CC_URL.match((raw or "").strip())
    if not match:
        return None
    if not match["kind"]:
        return {"media_license": CC0, "media_license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
                "media_commercial_safe": True}
    kind, version = match["kind"].lower(), match["version"]
    return {"media_license": f"CC {kind.upper()} {version}",
            "media_license_url": f"https://creativecommons.org/licenses/{kind}/{version}/",
            "media_commercial_safe": kind == "by"}


def clean_name(raw: str | None) -> str | None:
    name = re.sub(r"\s+", " ", raw or "").strip(" ;,|<>")
    return None if NO_NAME.match(name) else name


def parse_media_credit(creator: str | None, rights_holder: str | None, license_code: str) -> dict[str, Any] | None:
    """The credit fields of an item, or None when a license that needs a credit has none."""
    creator, holder = clean_name(creator), clean_name(rights_holder)
    if creator:
        credit = {"media_creator": creator, "media_creator_basis": "media.creator"}
    elif holder:
        credit = {"media_creator": holder, "media_creator_basis": "media.rightsHolder"}
    elif license_code == CC0:
        return {"media_creator_basis": "cc0_uncredited"}
    else:
        return None
    if holder and holder != credit["media_creator"]:
        credit["media_rights_holder"] = holder
    return credit


def is_private(*values: str | None) -> bool:
    """A specimen code of the lab or an email address in any of the values."""
    return any(value and PRIVATE.search(value) for value in values)
