#!/usr/bin/env python3
"""
USCIS Form I-130 (Immediate Relative / U.S. Citizen Spouse) Data Pipeline.

Fetches all historical snapshots and quarterly service-wide reports from SpeedUpVisa's
CC0-1.0 open dataset (derived from USCIS Case Processing Times & Number of Service-wide
Forms), combines them with verified USCIS Historical National Median Processing Times
(FY 2014–FY 2026), Service Center-to-Field Office transfer inventory records, and
Department of State NVC Timeframes, and writes clean JSON + CSV artifacts for the
GitHub Pages dashboard.

Usage:
    python3 scripts/update_data.py
"""

from __future__ import annotations

import concurrent.futures
import csv
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

SPEEDUPVISA_BASE = "https://speedupvisa.com"
USER_AGENT = "USCIS-I130-Processing-Dashboard/1.0 (+https://github.com/extinctmushroom/USCIS-processing-time-dashboard)"

# Official USCIS Historical National Median Processing Times (in months)
# Sources:
#   - https://egov.uscis.gov/processing-times/historic-pt (FY 2021–FY 2026, queried Oct 2026)
#   - https://egov.uscis.gov/processing-times/historic-pt-2 (FY 2014–FY 2019, queried Oct 2023)
#   - USCIS Historical Processing Times Trends Fact Sheet FY 2016–2024 (FY 2020 confirmed: 8.3 mo for I-130 IR)
USCIS_HISTORIC_MEDIANS = [
    {
        "fy": "FY 2014",
        "fy_num": 2014,
        "period_end": "2014-09-30",
        "i130_ir_median": 6.4,
        "i130_note": "FY 2014–2015 historic-pt-2 reported Immediate & Preference relatives combined",
        "i485_family_median": 5.0,
        "i765_aos_median": 2.2,
        "i131_ap_median": 2.2,
        "i129f_median": 3.5,
    },
    {
        "fy": "FY 2015",
        "fy_num": 2015,
        "period_end": "2015-09-30",
        "i130_ir_median": 5.4,
        "i130_note": "FY 2014–2015 historic-pt-2 reported Immediate & Preference relatives combined",
        "i485_family_median": 6.4,
        "i765_aos_median": 2.3,
        "i131_ap_median": 2.4,
        "i129f_median": 3.0,
    },
    {
        "fy": "FY 2016",
        "fy_num": 2016,
        "period_end": "2016-09-30",
        "i130_ir_median": 4.9,
        "i130_note": "Immediate Relative only (USCIS FY 2016–2024 Historical Trends Fact Sheet)",
        "i485_family_median": 6.1,
        "i765_aos_median": 2.5,
        "i131_ap_median": 2.3,
        "i129f_median": 2.6,
    },
    {
        "fy": "FY 2017",
        "fy_num": 2017,
        "period_end": "2017-09-30",
        "i130_ir_median": 6.5,
        "i130_note": "Immediate Relative only",
        "i485_family_median": 7.9,
        "i765_aos_median": 3.0,
        "i131_ap_median": 3.0,
        "i129f_median": 3.6,
    },
    {
        "fy": "FY 2018",
        "fy_num": 2018,
        "period_end": "2018-09-30",
        "i130_ir_median": 7.6,
        "i130_note": "Immediate Relative only",
        "i485_family_median": 10.2,
        "i765_aos_median": 4.1,
        "i131_ap_median": 3.6,
        "i129f_median": 6.5,
    },
    {
        "fy": "FY 2019",
        "fy_num": 2019,
        "period_end": "2019-09-30",
        "i130_ir_median": 8.6,
        "i130_note": "Immediate Relative only",
        "i485_family_median": 10.9,
        "i765_aos_median": 5.1,
        "i131_ap_median": 4.5,
        "i129f_median": 5.2,
    },
    {
        "fy": "FY 2020",
        "fy_num": 2020,
        "period_end": "2020-09-30",
        "i130_ir_median": 8.3,
        "i130_note": "Immediate Relative only (USCIS FY 2016–2024 Fact Sheet)",
        "i485_family_median": 8.7,
        "i765_aos_median": 4.8,
        "i131_ap_median": 4.5,
        "i129f_median": 4.6,
    },
    {
        "fy": "FY 2021",
        "fy_num": 2021,
        "period_end": "2021-09-30",
        "i130_ir_median": 10.2,
        "i130_note": "Immediate Relative only (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 12.9,
        "i765_aos_median": 7.1,
        "i131_ap_median": 7.7,
        "i129f_median": 8.0,
    },
    {
        "fy": "FY 2022",
        "fy_num": 2022,
        "period_end": "2022-09-30",
        "i130_ir_median": 10.3,
        "i130_note": "Immediate Relative only (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 10.6,
        "i765_aos_median": 6.7,
        "i131_ap_median": 7.3,
        "i129f_median": 12.1,
    },
    {
        "fy": "FY 2023",
        "fy_num": 2023,
        "period_end": "2023-09-30",
        "i130_ir_median": 11.8,
        "i130_note": "Immediate Relative only (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 11.4,
        "i765_aos_median": 5.5,
        "i131_ap_median": 5.8,
        "i129f_median": 13.9,
    },
    {
        "fy": "FY 2024",
        "fy_num": 2024,
        "period_end": "2024-09-30",
        "i130_ir_median": 11.7,
        "i130_note": "Immediate Relative only (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 8.9,
        "i765_aos_median": 3.7,
        "i131_ap_median": 5.9,
        "i129f_median": 8.5,
    },
    {
        "fy": "FY 2025",
        "fy_num": 2025,
        "period_end": "2025-09-30",
        "i130_ir_median": 14.4,
        "i130_note": "Immediate Relative only (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 7.4,
        "i765_aos_median": 2.2,
        "i131_ap_median": 6.0,
        "i129f_median": 7.7,
    },
    {
        "fy": "FY 2026",
        "fy_num": 2026,
        "period_end": "2026-09-30",
        "i130_ir_median": 12.7,
        "i130_note": "Immediate Relative only, Oct 1 2025 – Sep 30 2026 (egov.uscis.gov/processing-times/historic-pt)",
        "i485_family_median": 6.4,
        "i765_aos_median": 6.6,
        "i131_ap_median": 6.1,
        "i129f_median": 8.5,
    },
]

# Verified September 30 end-of-FY pending inventory for Form I-130 (USCIS I-130 performance reports)
ANNUAL_PENDING_INVENTORY = [
    {"fy": "FY 2020", "date": "2020-09-30", "ir_pending": 445522, "other_pending": 1027266, "total_pending": 1472788, "i485_family_pending": 357639},
    {"fy": "FY 2021", "date": "2021-09-30", "ir_pending": 504822, "other_pending": 1015084, "total_pending": 1519906, "i485_family_pending": 349350},
    {"fy": "FY 2022", "date": "2022-09-30", "ir_pending": 701392, "other_pending": 1106848, "total_pending": 1808240, "i485_family_pending": 441992},
    {"fy": "FY 2023", "date": "2023-09-30", "ir_pending": 700530, "other_pending": 1233255, "total_pending": 1933785, "i485_family_pending": 499765},
    {"fy": "FY 2024", "date": "2024-09-30", "ir_pending": 784279, "other_pending": 1410094, "total_pending": 2194373, "i485_family_pending": 515225},
    {"fy": "FY 2025", "date": "2025-09-30", "ir_pending": 801745, "other_pending": 1555603, "total_pending": 2357348, "i485_family_pending": 543486},
    {"fy": "FY 2026", "date": "2026-09-30", "ir_pending": 838447, "other_pending": 1644909, "total_pending": 2483356, "i485_family_pending": 607581},
]

# Documented FY 2026 Q2 -> Q3 -> Q4 mass transfer of standalone Immediate Relative I-130s
# from Regional Service Centers to Local Field Offices (USCIS I-130 Quarterly Performance Reports)
SERVICE_CENTER_TRANSFER_HISTORY = [
    {"quarter": "FY2025 Q4", "period": "Jul–Sep 2025", "service_centers_pending": 524979, "all_offices_pending": 801745, "service_centers_received": 98546, "service_centers_completions": 119369},
    {"quarter": "FY2026 Q1", "period": "Oct–Dec 2025", "service_centers_pending": 497422, "all_offices_pending": None, "service_centers_received": 89261, "service_centers_completions": 96861},
    {"quarter": "FY2026 Q2", "period": "Jan–Mar 2026", "service_centers_pending": 480881, "all_offices_pending": 761638, "service_centers_received": 75381, "service_centers_completions": 80609, "field_offices_pending": 255509, "nbc_pending": 12624},
    {"quarter": "FY2026 Q3", "period": "Apr–Jun 2026", "service_centers_pending": 62418, "all_offices_pending": 786723, "service_centers_received": None, "service_centers_completions": None, "field_offices_pending": 711526, "nbc_pending": 12779},
    {"quarter": "FY2026 Q4", "period": "Jul–Sep 2026", "service_centers_pending": 20510, "all_offices_pending": 838447, "service_centers_received": 9, "service_centers_completions": 12289},
]

# Default fallback NVC timeframes (verified Dec 28, 2026 from travel.state.gov)
DEFAULT_NVC_TIMEFRAMES = {
    "as_of": "2026-12-28",
    "case_creation_receipt_date": "2026-12-14",
    "case_creation_days": 14,
    "document_review_submitted_date": "2026-10-10",
    "document_review_days": 79,
    "public_inquiry_date": "2026-12-16",
    "public_inquiry_days": 12,
    "source_url": "https://travel.state.gov/content/travel/en/us-visas/immigrate/nvc-timeframes.html",
    "live_fetched": False,
}

# Community & operational benchmark reference (updated from public trackers)
COMMUNITY_BENCHMARKS = {
    "trackmyvisa_consular_ir_estimate_months": [18, 20],
    "trackmyvisa_note": "TrackMyVisaNow (Dec 2026) reports Immediate Relative consular I-130s running ~18–20 months and rising following a processing slowdown beginning mid-March 2026.",
    "uscis_cycle_time_goal_months": 6.0,
    "uscis_cycle_time_goal_note": "USCIS established a 6-month internal cycle time goal for Immediate Relative I-130s in March 2022.",
}


def fetch_url(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_json(url: str, timeout: int = 20) -> Any:
    return json.loads(fetch_url(url, timeout=timeout).decode("utf-8"))


def to_months(entry: dict[str, Any] | None) -> float | None:
    if not entry:
        return None
    val = entry.get("value")
    unit = (entry.get("unit") or "Months").lower()
    if val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if "week" in unit:
        return round(num / 4.34524, 2)
    if "day" in unit:
        return round(num / 30.4375, 2)
    return round(num, 2)


def parse_pub_date(date_str: str | None) -> str | None:
    if not date_str:
        return None
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%Y-%m-%d"):
        try:
            return dt.datetime.strptime(date_str.strip(), fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return date_str


def parse_nvc_date(s: str) -> dt.date | None:
    for fmt in ("%d-%b-%y", "%d-%b-%Y", "%B %d, %Y", "%b %d, %Y"):
        try:
            return dt.datetime.strptime(s.strip(), fmt).date()
        except ValueError:
            continue
    return None


def try_fetch_nvc_timeframes() -> dict[str, Any]:
    """Attempt to fetch live NVC timeframes from travel.state.gov; fallback safely if blocked."""
    result = dict(DEFAULT_NVC_TIMEFRAMES)
    try:
        html = fetch_url(DEFAULT_NVC_TIMEFRAMES["source_url"], timeout=10).decode("utf-8", errors="ignore")
        text = re.sub(r"<[^>]+>", " ", html)
        text = re.sub(r"\s+", " ", text)

        m_create = re.search(
            r"As of\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4}),\s*we are working on cases that were received from USCIS on\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4})",
            text,
            re.IGNORECASE,
        )
        m_review = re.search(
            r"As of\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4}),\s*we are reviewing documents submitted to us on\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4})",
            text,
            re.IGNORECASE,
        )
        m_inq = re.search(
            r"As of\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4}),\s*we are responding to inquiries received on\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{2,4})",
            text,
            re.IGNORECASE,
        )
        if m_create and m_review:
            d_asof = parse_nvc_date(m_create.group(1))
            d_create = parse_nvc_date(m_create.group(2))
            d_review = parse_nvc_date(m_review.group(2))
            if d_asof and d_create and d_review:
                result["as_of"] = d_asof.isoformat()
                result["case_creation_receipt_date"] = d_create.isoformat()
                result["case_creation_days"] = max(0, (d_asof - d_create).days)
                result["document_review_submitted_date"] = d_review.isoformat()
                result["document_review_days"] = max(0, (d_asof - d_review).days)
                if m_inq:
                    d_inq = parse_nvc_date(m_inq.group(2))
                    if d_inq:
                        result["public_inquiry_date"] = d_inq.isoformat()
                        result["public_inquiry_days"] = max(0, (d_asof - d_inq).days)
                result["live_fetched"] = True
                print(f"[NVC] Live fetched as of {result['as_of']} (review: {result['document_review_days']}d)")
    except Exception as exc:
        print(f"[NVC] Live fetch unavailable ({exc}); using verified baseline ({result['as_of']})")
    return result


def fetch_all_speedupvisa_snapshots() -> tuple[dict[str, Any], list[tuple[dict[str, Any], dict[str, Any]]]]:
    index = fetch_json(f"{SPEEDUPVISA_BASE}/data/index.json")
    snaps = index.get("snapshots", [])
    print(f"[SpeedUpVisa] Found {len(snaps)} snapshots in index.json")

    def _load(meta: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]] | None:
        url = SPEEDUPVISA_BASE + meta["json"]
        try:
            payload = fetch_json(url, timeout=25)
            return (meta, payload)
        except Exception as exc:
            print(f"  [WARN] Failed {url}: {exc}", file=sys.stderr)
            return None

    loaded: list[tuple[dict[str, Any], dict[str, Any]]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        for res in pool.map(_load, snaps):
            if res is not None:
                loaded.append(res)

    loaded.sort(key=lambda x: x[0]["snapshot"])
    print(f"[SpeedUpVisa] Successfully downloaded {len(loaded)} snapshots")
    return index, loaded


def fetch_quarterly_reports() -> list[dict[str, Any]]:
    """Fetch latest + all archived quarterly JSON files from SpeedUpVisa."""
    found: dict[str, dict[str, Any]] = {}

    # Always fetch latest first
    try:
        latest = fetch_json(f"{SPEEDUPVISA_BASE}/data/uscis-quarterly.json")
        q_info = latest.get("quarter", {})
        label = f"FY{q_info['fiscal_year']}Q{q_info['quarter']}"
        found[label] = latest
    except Exception as exc:
        print(f"[WARN] Could not fetch uscis-quarterly.json: {exc}", file=sys.stderr)

    # Probe archived quarters from FY2024Q1 through next year
    current_year = dt.date.today().year + 1
    candidates = [
        f"FY{fy}Q{q}"
        for fy in range(2024, current_year + 1)
        for q in range(1, 5)
        if f"FY{fy}Q{q}" not in found
    ]

    def _probe(lbl: str) -> tuple[str, dict[str, Any]] | None:
        url = f"{SPEEDUPVISA_BASE}/data/uscis-quarterly-{lbl}.json"
        try:
            return (lbl, fetch_json(url, timeout=12))
        except Exception:
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(_probe, candidates):
            if res is not None:
                found[res[0]] = res[1]

    quarters_out: list[dict[str, Any]] = []
    raw_by_label: dict[str, dict[str, Any]] = {}

    for label in sorted(found.keys()):
        doc = found[label]
        q_info = doc.get("quarter", {})
        rows = doc.get("rows", [])
        ir_row = next((r for r in rows if r.get("code") == "I-130" and "Immediate" in (r.get("title") or "")), None)
        other_row = next((r for r in rows if r.get("code") == "I-130" and "All Other" in (r.get("title") or "")), None)
        i485_fam = next((r for r in rows if r.get("code") == "I-485" and "Family" in (r.get("title") or "")), None)
        if not ir_row:
            continue

        raw_by_label[label] = ir_row
        comp = ir_row.get("completions") or 0
        rec = ir_row.get("received") or 0
        pend = ir_row.get("pending") or 0
        appr = ir_row.get("approved") or 0
        den = ir_row.get("denied") or 0
        implied_queue_months = round(pend / (comp / 3.0), 1) if comp > 0 else None
        ytd = ir_row.get("ytd") or {}
        ytd_comp = ytd.get("completions") or 0
        q_num = q_info.get("quarter", 4)
        implied_ytd_months = round(pend / (ytd_comp / (q_num * 3.0)), 1) if ytd_comp > 0 else None

        quarters_out.append({
            "label": q_info.get("label", label),
            "key": label,
            "fiscal_year": q_info.get("fiscal_year"),
            "quarter": q_num,
            "start": q_info.get("start"),
            "end": q_info.get("end"),
            "derived": False,
            "source_xlsx": (doc.get("source") or {}).get("url"),
            "ir": {
                "received": rec,
                "approved": appr,
                "denied": den,
                "completions": comp,
                "pending": pend,
                "net_change": rec - comp,
                "approval_rate_pct": round((appr / comp) * 100, 1) if comp > 0 else None,
                "median_months": ir_row.get("median"),
                "implied_queue_months_qtr_pace": implied_queue_months,
                "implied_queue_months_ytd_pace": implied_ytd_months,
                "ytd": ytd,
            },
            "other_relatives": {
                "received": other_row.get("received") if other_row else None,
                "completions": other_row.get("completions") if other_row else None,
                "pending": other_row.get("pending") if other_row else None,
                "median_months": other_row.get("median") if other_row else None,
            },
            "i485_family": {
                "received": i485_fam.get("received") if i485_fam else None,
                "completions": i485_fam.get("completions") if i485_fam else None,
                "pending": i485_fam.get("pending") if i485_fam else None,
                "median_months": i485_fam.get("median") if i485_fam else None,
            },
        })

    # Derive FY2026Q1 exactly from FY2026Q2 YTD - FY2026Q2 if Q1 is missing
    if "FY2026Q2" in raw_by_label and "FY2026Q1" not in raw_by_label:
        q2 = raw_by_label["FY2026Q2"]
        ytd = q2.get("ytd") or {}
        if ytd.get("received") and q2.get("received"):
            rec = ytd["received"] - q2["received"]
            appr = (ytd.get("approved") or 0) - (q2.get("approved") or 0)
            den = (ytd.get("denied") or 0) - (q2.get("denied") or 0)
            comp = (ytd.get("completions") or 0) - (q2.get("completions") or 0)
            quarters_out.append({
                "label": "FY2026 Q1",
                "key": "FY2026Q1",
                "fiscal_year": 2026,
                "quarter": 1,
                "start": "2025-10-01",
                "end": "2025-12-31",
                "derived": True,
                "derived_note": "Derived exactly from USCIS FY2026 Q2 YTD minus FY2026 Q2 single-quarter totals.",
                "source_xlsx": None,
                "ir": {
                    "received": rec,
                    "approved": appr,
                    "denied": den,
                    "completions": comp,
                    "pending": None,
                    "net_change": rec - comp,
                    "approval_rate_pct": round((appr / comp) * 100, 1) if comp > 0 else None,
                    "median_months": None,
                    "implied_queue_months_qtr_pace": None,
                    "implied_queue_months_ytd_pace": None,
                    "ytd": None,
                },
                "other_relatives": None,
                "i485_family": None,
            })

    quarters_out.sort(key=lambda x: x["key"])
    print(f"[Quarterly] Built {len(quarters_out)} quarterly records: {[q['key'] for q in quarters_out]}")
    return quarters_out


def extract_range_metrics(rec: dict[str, Any]) -> tuple[float | None, float | None]:
    """
    Extract (p80_months, p93_months) per SpeedUpVisa schema:
      - range[0] is the 93rd-percentile inquiry basis (the larger figure)
      - range[1] is the 80th-percentile headline figure USCIS displays
    If only one item exists, treat it as p80.
    """
    rng = rec.get("range") or []
    vals = [to_months(item) for item in rng]
    vals = [v for v in vals if v is not None]
    if len(vals) >= 2:
        # Per SpeedUpVisa docs: range[0] = inquiry basis (93%), range[1] = headline (80%)
        p93 = vals[0]
        p80 = vals[1]
        return p80, p93
    if len(vals) == 1:
        return vals[0], None
    return None, None


def build_datasets() -> dict[str, Any]:
    index, loaded = fetch_all_speedupvisa_snapshots()
    quarterly = fetch_quarterly_reports()
    nvc = try_fetch_nvc_timeframes()

    # Deduplicate by USCIS publication date (keeping latest snapshot for each publication date,
    # while preserving all distinct USCIS publication cycles from March 2022 to present).
    pub_buckets: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for meta, payload in loaded:
        pub_iso = parse_pub_date(meta.get("uscis_publication_date")) or meta["snapshot"]
        # Always keep the latest snapshot for a given publication date (or first — month figures are identical)
        if pub_iso not in pub_buckets or meta["snapshot"] > pub_buckets[pub_iso][0]["snapshot"]:
            pub_buckets[pub_iso] = (meta, payload)

    deduped_snaps = [pub_buckets[k] for k in sorted(pub_buckets.keys())]
    print(f"[Process] {len(loaded)} raw snapshots -> {len(deduped_snaps)} unique USCIS publication dates")

    ir_timeline: list[dict[str, Any]] = []
    ir_flat_rows: list[dict[str, Any]] = []
    office_catalog: dict[str, str] = {}

    for meta, payload in deduped_snaps:
        snap_date = meta["snapshot"]
        pub_raw = meta.get("uscis_publication_date") or snap_date
        pub_iso = parse_pub_date(pub_raw) or snap_date
        records = payload.get("records", [])

        ir_records = [
            r for r in records
            if r.get("formName") == "I-130"
            and (
                r.get("formType") == "134A-IR"
                or "u.s. citizen filing for a spouse, parent" in (r.get("subtypeInfoEn") or "").lower()
            )
        ]

        offices_map: dict[str, dict[str, Any]] = {}
        sc_p80s: list[float] = []
        sc_p93s: list[float] = []

        for r in ir_records:
            code = r.get("officeCode") or "UNK"
            name = r.get("officeNameEn") or code
            office_catalog[code] = name
            p80, p93 = extract_range_metrics(r)
            entry = {
                "office_code": code,
                "office_name": name,
                "p80_months": p80,
                "p93_months": p93,
                "inquiry_offset_days": r.get("inquiryOffsetDays"),
                "service_request_date": r.get("serviceRequestDate"),
            }
            offices_map[code] = entry

            # Track service center values (individual centers in 2022–2023 or consolidated SCD in 2023–2026)
            if code in ("CSC", "ESC", "NSC", "SSC", "YSC", "SCD"):
                if p80 is not None:
                    sc_p80s.append(p80)
                if p93 is not None:
                    sc_p93s.append(p93)

            ir_flat_rows.append({
                "publication_date": pub_iso,
                "snapshot_date": snap_date,
                "office_code": code,
                "office_name": name,
                "p80_months": p80,
                "p93_months": p93,
                "gap_months": round(p93 - p80, 2) if (p80 is not None and p93 is not None) else None,
                "inquiry_offset_days": r.get("inquiryOffsetDays"),
                "service_request_date": r.get("serviceRequestDate"),
            })

        sc_avg_p80 = round(sum(sc_p80s) / len(sc_p80s), 2) if sc_p80s else None
        sc_min_p80 = round(min(sc_p80s), 2) if sc_p80s else None
        sc_max_p80 = round(max(sc_p80s), 2) if sc_p80s else None
        sc_avg_p93 = round(sum(sc_p93s) / len(sc_p93s), 2) if sc_p93s else None

        fod = offices_map.get("FOD")
        nbc = offices_map.get("NBC")
        scd = offices_map.get("SCD")

        # Determine fiscal year for linking to USCIS historic median
        pub_dt = dt.date.fromisoformat(pub_iso)
        fy_num = pub_dt.year + 1 if pub_dt.month >= 10 else pub_dt.year
        fy_match = next((h for h in USCIS_HISTORIC_MEDIANS if h["fy_num"] == fy_num), None)
        if fy_match is None and fy_num > USCIS_HISTORIC_MEDIANS[-1]["fy_num"]:
            fy_match = USCIS_HISTORIC_MEDIANS[-1]

        ir_timeline.append({
            "publication_date": pub_iso,
            "publication_label": pub_raw,
            "snapshot_date": snap_date,
            "fy": f"FY {fy_num}",
            "uscis_fy_median": fy_match["i130_ir_median"] if fy_match else None,
            "service_center_p80": scd["p80_months"] if scd else sc_avg_p80,
            "service_center_p93": scd["p93_months"] if scd else sc_avg_p93,
            "service_center_min_p80": sc_min_p80,
            "service_center_max_p80": sc_max_p80,
            "service_center_mode": "SCOPS/Consolidated" if scd else ("Individual Centers" if sc_p80s else "Removed (Transferred to Field Offices)"),
            "fod_p80": fod["p80_months"] if fod else None,
            "fod_p93": fod["p93_months"] if fod else None,
            "fod_inquiry_offset_days": fod["inquiry_offset_days"] if fod else None,
            "nbc_p80": nbc["p80_months"] if nbc else None,
            "nbc_p93": nbc["p93_months"] if nbc else None,
            "nbc_inquiry_offset_days": nbc["inquiry_offset_days"] if nbc else None,
            "offices": offices_map,
        })

    # Latest snapshot details: all I-130 categories + all 90 Family I-485 field offices
    latest_meta, latest_payload = loaded[-1]
    latest_records = latest_payload.get("records", [])

    # Find ~1 year ago snapshot for YoY delta on I-485 field offices
    latest_dt = dt.date.fromisoformat(latest_meta["snapshot"])
    target_yoy = latest_dt - dt.timedelta(days=365)
    yoy_meta, yoy_payload = min(
        loaded,
        key=lambda item: abs((dt.date.fromisoformat(item[0]["snapshot"]) - target_yoy).days),
    )
    yoy_i485_map: dict[str, float | None] = {}
    for r in yoy_payload.get("records", []):
        if r.get("formName") == "I-485" and r.get("formType") == "131A-FAM":
            p80, _ = extract_range_metrics(r)
            yoy_i485_map[r.get("officeCode", "")] = p80

    # All I-130 categories in latest snapshot
    i130_categories: list[dict[str, Any]] = []
    for r in latest_records:
        if r.get("formName") == "I-130":
            p80, p93 = extract_range_metrics(r)
            i130_categories.append({
                "form_type": r.get("formType"),
                "subtype": r.get("subtypeInfoEn"),
                "office_code": r.get("officeCode"),
                "office_name": r.get("officeNameEn"),
                "p80_months": p80,
                "p93_months": p93,
                "inquiry_offset_days": r.get("inquiryOffsetDays"),
                "service_request_date": r.get("serviceRequestDate"),
                "is_immediate_relative": r.get("formType") == "134A-IR",
            })

    # Family-Based I-485 across all ~90 local Field Offices
    i485_family_offices: list[dict[str, Any]] = []
    for r in latest_records:
        if r.get("formName") == "I-485" and r.get("formType") == "131A-FAM":
            code = r.get("officeCode") or ""
            p80, p93 = extract_range_metrics(r)
            prev_p80 = yoy_i485_map.get(code)
            yoy_delta = round(p80 - prev_p80, 1) if (p80 is not None and prev_p80 is not None) else None
            i485_family_offices.append({
                "office_code": code,
                "office_name": r.get("officeNameEn"),
                "p80_months": p80,
                "p93_months": p93,
                "inquiry_offset_days": r.get("inquiryOffsetDays"),
                "yoy_delta_months": yoy_delta,
                "yoy_prev_p80": prev_p80,
            })
    i485_family_offices.sort(key=lambda x: (x["p80_months"] if x["p80_months"] is not None else 999, x["office_name"] or ""))

    # Compute summary statistics for Family I-485 offices
    valid_485_p80 = sorted([o["p80_months"] for o in i485_family_offices if o["p80_months"] is not None])
    i485_summary = {
        "office_count": len(valid_485_p80),
        "fastest_months": valid_485_p80[0] if valid_485_p80 else None,
        "median_office_p80_months": valid_485_p80[len(valid_485_p80) // 2] if valid_485_p80 else None,
        "slowest_months": valid_485_p80[-1] if valid_485_p80 else None,
        "yoy_comparison_snapshot": yoy_meta["snapshot"],
    }

    # Build annual comparison summary table (FY 2022–FY 2026+)
    annual_comparison: list[dict[str, Any]] = []
    for fy_row in USCIS_HISTORIC_MEDIANS:
        fy_num = fy_row["fy_num"]
        if fy_num < 2022:
            continue
        fy_start = f"{fy_num - 1}-10-01"
        fy_end = f"{fy_num}-09-30"
        pts = [p for p in ir_timeline if fy_start <= p["publication_date"] <= fy_end]
        sc_vals = [p["service_center_p80"] for p in pts if p["service_center_p80"] is not None]
        sc_93s = [p["service_center_p93"] for p in pts if p["service_center_p93"] is not None]
        fod_vals = [p["fod_p80"] for p in pts if p["fod_p80"] is not None]
        inv = next((a for a in ANNUAL_PENDING_INVENTORY if a["fy"] == fy_row["fy"]), None)
        annual_comparison.append({
            "fy": fy_row["fy"],
            "uscis_median_p50": fy_row["i130_ir_median"],
            "sc_p80_avg": round(sum(sc_vals) / len(sc_vals), 1) if sc_vals else None,
            "sc_p80_end": sc_vals[-1] if sc_vals else None,
            "sc_p93_end": sc_93s[-1] if sc_93s else None,
            "fod_p80_end": fod_vals[-1] if fod_vals else None,
            "p80_minus_p50": round((sum(sc_vals) / len(sc_vals)) - fy_row["i130_ir_median"], 1) if sc_vals else None,
            "ir_pending_end": inv["ir_pending"] if inv else None,
            "snapshot_count": len(pts),
        })

    # Add FY 2027 YTD (Oct 2026 onward) if present
    fy27_pts = [p for p in ir_timeline if p["publication_date"] >= "2026-10-01"]
    if fy27_pts:
        latest_pt = fy27_pts[-1]
        annual_comparison.append({
            "fy": "FY 2027 (YTD)",
            "uscis_median_p50": None,
            "sc_p80_avg": None,
            "sc_p80_end": latest_pt["service_center_p80"],
            "sc_p93_end": latest_pt["service_center_p93"],
            "fod_p80_end": latest_pt["fod_p80"],
            "fod_p93_end": latest_pt["fod_p93"],
            "p80_minus_p50": None,
            "ir_pending_end": None,
            "snapshot_count": len(fy27_pts),
            "note": "SCOPS removed from I-130 table after Q3 FY26 transfer to Local Field Offices",
        })

    output = {
        "metadata": {
            "generated_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "latest_snapshot": latest_meta["snapshot"],
            "latest_uscis_publication_date": latest_meta.get("uscis_publication_date"),
            "latest_uscis_publication_iso": parse_pub_date(latest_meta.get("uscis_publication_date")),
            "total_raw_snapshots": len(loaded),
            "unique_publication_dates": len(deduped_snaps),
            "earliest_publication_iso": ir_timeline[0]["publication_date"] if ir_timeline else None,
            "sources": {
                "speedupvisa": "https://speedupvisa.com/en/uscis-data",
                "speedupvisa_index": "https://speedupvisa.com/data/index.json",
                "speedupvisa_latest": "https://speedupvisa.com/data/uscis-processing-times.json",
                "speedupvisa_quarterly": "https://speedupvisa.com/data/uscis-quarterly.json",
                "uscis_historic": "https://egov.uscis.gov/processing-times/historic-pt",
                "uscis_processing_times": "https://egov.uscis.gov/processing-times/",
                "nvc_timeframes": DEFAULT_NVC_TIMEFRAMES["source_url"],
            },
            "license_note": "Underlying USCIS data is U.S. government public domain; SpeedUpVisa cleaned dataset is CC0-1.0.",
        },
        "uscis_historic_medians": USCIS_HISTORIC_MEDIANS,
        "annual_pending_inventory": ANNUAL_PENDING_INVENTORY,
        "service_center_transfer_history": SERVICE_CENTER_TRANSFER_HISTORY,
        "annual_comparison": annual_comparison,
        "ir_timeline": ir_timeline,
        "i130_categories_latest": i130_categories,
        "i485_family_offices": i485_family_offices,
        "i485_family_summary": i485_summary,
        "quarterly_reports": quarterly,
        "nvc_timeframes": nvc,
        "community_benchmarks": COMMUNITY_BENCHMARKS,
    }

    # Write unified JSON
    out_json = DATA_DIR / "i130_dashboard_data.json"
    with out_json.open("w", encoding="utf-8") as f:
        json.dump(output, f, indent=2)
    print(f"[Write] Saved {out_json} ({out_json.stat().st_size:,} bytes)")

    # Write downloadable CSV of I-130 Immediate Relative historical timeline
    out_csv = DATA_DIR / "i130_ir_historical_comparison.csv"
    fieldnames = [
        "publication_date",
        "snapshot_date",
        "office_code",
        "office_name",
        "p80_months",
        "p93_months",
        "gap_months",
        "inquiry_offset_days",
        "service_request_date",
    ]
    with out_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(ir_flat_rows)
    print(f"[Write] Saved {out_csv} ({len(ir_flat_rows)} rows)")

    # Write downloadable CSV of USCIS Historical National Medians (FY 2014–2026)
    med_csv = DATA_DIR / "uscis_historic_medians_fy2014_fy2026.csv"
    med_fields = [
        "fy",
        "period_end",
        "i130_ir_median",
        "i485_family_median",
        "i765_aos_median",
        "i131_ap_median",
        "i129f_median",
        "i130_note",
    ]
    with med_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=med_fields)
        writer.writeheader()
        for row in USCIS_HISTORIC_MEDIANS:
            writer.writerow({k: row[k] for k in med_fields})
    print(f"[Write] Saved {med_csv} ({len(USCIS_HISTORIC_MEDIANS)} rows)")

    return output


if __name__ == "__main__":
    build_datasets()
