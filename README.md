# USCIS Form I-130 (U.S. Citizen Spouse) Processing Time Dashboard

An auto-updating GitHub Pages dashboard that reconciles **USCIS Historical National Medians (50th percentile)**, **USCIS / SpeedUpVisa Archived Posted Processing Times (80th & 93rd percentiles)**, **USCIS Quarterly Service-Wide Volumes & Backlog Pace**, and **Department of State NVC Timeframes** so U.S. citizens petitioning for a spouse (**Immediate Relative · 134A-IR · CR-1 / IR-1**) can get a realistic, transparent estimate of where their case actually stands.

## Why This Exists

Looking up Form I-130 (U.S. citizen filing for a spouse) on USCIS produces wildly contradictory numbers:
- **9.0 months** — USCIS FY 2026 Q4 quarterly completed-case median
- **12.7 months** — USCIS FY 2026 full-year historical national median (`egov.uscis.gov/processing-times/historic-pt`)
- **27.5 months** — USCIS posted 80th-percentile "normal range" for *All Field Offices* (Dec 15, 2026), down sharply from **83.5 months** in Oct 2026
- **43.0 months** — USCIS 93rd-percentile Case Inquiry gate (you cannot file an e-Request until past this threshold)
- **50.5 months** — National Benefits Center (NBC) 80th-percentile line

This dashboard brings all 49 USCIS publications archived since March 2022 together with quarterly throughput & pending counts to expose *why* those numbers diverge (percentile skew, the FY 2026 Q3 transfer of >400,000 standalone I-130s from Service Centers to Local Field Offices, and completion-mix bias in medians) and translates them into a practical personalized case timeline.

## Features

- **Personalized Case Estimator** — Enter your receipt date (saved locally in `localStorage`), switch between **Standalone Consular (Spouse Abroad)** and **Concurrent AOS (Spouse in U.S.)**, pick any of the **90 USCIS Field Offices**, and optionally include live **NVC + Embassy Interview** windows.
- **50th vs. 80th vs. 93rd Percentile Historical Chart (2022–Present)** — Tracks all 49 unique USCIS releases across all three eras (5 Regional Service Centers → Consolidated SCOPS → Post-Transfer Field Offices).
- **Quarterly Throughput & Little's Law Backlog Analysis** — Contrasts quarterly receipts, completions, approval rates, pending inventory (`838,447` in FY26 Q4), and implied queue length.
- **13-Year National Median Trends (FY 2014–FY 2026)** — Compares I-130 Immediate Relative against Family I-485, I-129F (K-1), and I-765 EAD.
- **Searchable 90 Local Field Office Explorer** — Sort and filter Family-Based I-485 processing times and year-over-year changes across all 90 USCIS field offices.
- **Two-Layer Auto-Updating Data** — Runs weekly via GitHub Actions **and** checks SpeedUpVisa's open CORS JSON endpoints directly in the browser on page load so you always see the latest snapshot.

## Repository Structure

```text
├── index.html                                    # Dashboard markup
├── styles.css                                    # Design system & responsive styles
├── app.js                                        # Live CORS sync, estimator & Chart.js visuals
├── scripts/
│   └── update_data.py                            # Zero-dependency Python 3 data pipeline
├── data/
│   ├── i130_dashboard_data.json                  # Unified dataset powering the UI
│   ├── i130_ir_historical_comparison.csv         # Downloadable 2022–present comparison CSV
│   └── uscis_historic_medians_fy2014_fy2026.csv  # Official USCIS FY 2014–2026 medians CSV
└── .github/workflows/
    └── update-and-deploy.yml                     # Weekly data refresh + GitHub Pages deploy
```

## Running Locally

```bash
# Refresh data from SpeedUpVisa & NVC
python3 scripts/update_data.py

# Serve locally
python3 -m http.server 8000
# Open http://localhost:8000
```

## Enabling GitHub Pages

1. Go to **Settings → Pages** in this repository.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Push to `main` (or trigger **Actions → Update USCIS Data & Deploy GitHub Pages → Run workflow**).

## Data Sources & License

- [SpeedUpVisa USCIS Open Data](https://speedupvisa.com/en/uscis-data) (CC0-1.0, weekly archive of USCIS processing times & quarterly service-wide reports)
- [USCIS Historic Processing Times](https://egov.uscis.gov/processing-times/historic-pt) (U.S. Government public domain)
- [U.S. Department of State NVC Timeframes](https://travel.state.gov/content/travel/en/us-visas/immigrate/nvc-timeframes.html)

*Disclaimer: Informational analytics based on public government data; not legal advice.*