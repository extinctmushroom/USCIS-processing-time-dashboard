/* ==========================================================================
   USCIS Form I-130 Wait Time Reality Dashboard — Application Logic
   ========================================================================== */

(() => {
  'use strict';

  const SPEEDUPVISA_BASE = 'https://speedupvisa.com';
  const STORAGE_KEY = 'uscis_i130_dashboard_prefs_v1';

  const state = {
    data: null,
    path: 'consular', // 'consular' | 'aos'
    receiptDate: '',
    selectedOffice: 'NATIONAL',
    embassyPace: 'typical',
    chartOptions: {
      showP93: true,
      showNbc: false,
      showFodPreTransfer: false,
      range: 'all', // 'all' | '24'
    },
    officeSort: { key: 'p80_months', dir: 'asc' },
    officeFilter: '',
    charts: {
      main: null,
      quarterly: null,
      longTerm: null,
    },
  };

  // ---------- Utility Helpers ----------
  const $ = (id) => document.getElementById(id);

  function fmtNum(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return '—';
    return Number(val).toLocaleString('en-US');
  }

  function fmtMo(val, decimals = 1) {
    if (val === null || val === undefined || Number.isNaN(val)) return '—';
    return `${Number(val).toFixed(decimals)} mo`;
  }

  function fmtMonthYear(dateObj) {
    if (!dateObj || Number.isNaN(dateObj.getTime())) return '—';
    return dateObj.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }

  function fmtFullDate(dateObj) {
    if (!dateObj || Number.isNaN(dateObj.getTime())) return '—';
    return dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function addMonths(dateObj, monthsFloat) {
    const d = new Date(dateObj.getTime());
    const days = Math.round(monthsFloat * 30.4375);
    d.setDate(d.getDate() + days);
    return d;
  }

  function subtractDays(dateObj, days) {
    const d = new Date(dateObj.getTime());
    d.setDate(d.getDate() - Math.round(days));
    return d;
  }

  function parseIsoDate(str) {
    if (!str) return null;
    const parts = str.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function toIsoDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function toMonthsFromRange(entry) {
    if (!entry || entry.value === null || entry.value === undefined) return null;
    const val = Number(entry.value);
    if (Number.isNaN(val)) return null;
    const unit = String(entry.unit || 'Months').toLowerCase();
    if (unit.includes('week')) return Math.round((val / 4.34524) * 100) / 100;
    if (unit.includes('day')) return Math.round((val / 30.4375) * 100) / 100;
    return Math.round(val * 100) / 100;
  }

  function extractP80P93(rec) {
    const rng = Array.isArray(rec.range) ? rec.range : [];
    const vals = rng.map(toMonthsFromRange).filter((v) => v !== null);
    if (vals.length >= 2) return { p80: vals[1], p93: vals[0] };
    if (vals.length === 1) return { p80: vals[0], p93: null };
    return { p80: null, p93: null };
  }

  function parsePublicationToIso(str, fallback) {
    if (!str) return fallback;
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      return toIsoDate(parsed);
    }
    return fallback;
  }

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (saved.path === 'consular' || saved.path === 'aos') state.path = saved.path;
      if (saved.receiptDate) state.receiptDate = saved.receiptDate;
      if (saved.selectedOffice) state.selectedOffice = saved.selectedOffice;
      if (saved.embassyPace) state.embassyPace = saved.embassyPace;
    } catch (_) {
      // Ignore storage failures
    }
    if (!state.receiptDate) {
      // Default to 9 months before today so the visualization immediately feels concrete
      const def = addMonths(new Date(), -9);
      state.receiptDate = toIsoDate(def);
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          path: state.path,
          receiptDate: state.receiptDate,
          selectedOffice: state.selectedOffice,
          embassyPace: state.embassyPace,
        })
      );
    } catch (_) {
      // Ignore storage failures
    }
  }

  // ---------- Live Sync Status UI ----------
  function setSyncStatus(mode, text, metaText) {
    const dot = $('syncDot');
    const txt = $('syncStatusText');
    const meta = $('syncDateMeta');
    dot.classList.remove('is-syncing', 'is-cached');
    if (mode === 'syncing') dot.classList.add('is-syncing');
    if (mode === 'cached') dot.classList.add('is-cached');
    txt.textContent = text;
    if (metaText) meta.textContent = metaText;
  }

  // ---------- Live Browser CORS Sync with SpeedUpVisa ----------
  async function syncLiveFromSpeedUpVisa(isManual = false) {
    const btn = $('refreshLiveBtn');
    if (btn) btn.disabled = true;
    setSyncStatus('syncing', 'Checking SpeedUpVisa live feed…');

    try {
      const [idxResp, latestResp, qResp] = await Promise.all([
        fetch(`${SPEEDUPVISA_BASE}/data/index.json`, { cache: 'no-store' }),
        fetch(`${SPEEDUPVISA_BASE}/data/uscis-processing-times.json`, { cache: 'no-store' }),
        fetch(`${SPEEDUPVISA_BASE}/data/uscis-quarterly.json`, { cache: 'no-store' }),
      ]);

      if (!idxResp.ok || !latestResp.ok) {
        throw new Error(`HTTP ${idxResp.status}/${latestResp.status}`);
      }

      const indexJson = await idxResp.json();
      const latestJson = await latestResp.json();
      const quarterlyJson = qResp.ok ? await qResp.json() : null;

      let updatedCount = 0;

      // 1. Check if latest snapshot is newer than our bundled dataset
      const liveSnap = latestJson.snapshot;
      const latestIdxEntry = (indexJson.snapshots || [])[0] || {};
      const livePubRaw = latestIdxEntry.uscis_publication_date || liveSnap;
      const livePubIso = parsePublicationToIso(livePubRaw, liveSnap);

      if (liveSnap && state.data) {
        const currentLatestPub = state.data.metadata.latest_uscis_publication_iso || '';
        const records = latestJson.records || [];

        // Extract latest I-130 IR records
        const irRecs = records.filter(
          (r) =>
            r.formName === 'I-130' &&
            (r.formType === '134A-IR' ||
              String(r.subtypeInfoEn || '')
                .toLowerCase()
                .includes('u.s. citizen filing for a spouse, parent'))
        );

        if (irRecs.length > 0 && livePubIso >= currentLatestPub) {
          const officesMap = {};
          const scP80 = [];
          const scP93 = [];

          for (const r of irRecs) {
            const code = r.officeCode || 'UNK';
            const { p80, p93 } = extractP80P93(r);
            officesMap[code] = {
              office_code: code,
              office_name: r.officeNameEn || code,
              p80_months: p80,
              p93_months: p93,
              inquiry_offset_days: r.inquiryOffsetDays ?? null,
              service_request_date: r.serviceRequestDate ?? null,
            };
            if (['CSC', 'ESC', 'NSC', 'SSC', 'YSC', 'SCD'].includes(code)) {
              if (p80 !== null) scP80.push(p80);
              if (p93 !== null) scP93.push(p93);
            }
          }

          const fod = officesMap.FOD;
          const nbc = officesMap.NBC;
          const scd = officesMap.SCD;
          const pubDt = parseIsoDate(livePubIso) || new Date();
          const fyNum = pubDt.getMonth() >= 9 ? pubDt.getFullYear() + 1 : pubDt.getFullYear();
          const latestMed = state.data.uscis_historic_medians[state.data.uscis_historic_medians.length - 1];

          const newPoint = {
            publication_date: livePubIso,
            publication_label: livePubRaw,
            snapshot_date: liveSnap,
            fy: `FY ${fyNum}`,
            uscis_fy_median: latestMed ? latestMed.i130_ir_median : 12.7,
            service_center_p80: scd ? scd.p80_months : scP80.length ? scP80.reduce((a, b) => a + b, 0) / scP80.length : null,
            service_center_p93: scd ? scd.p93_months : scP93.length ? scP93.reduce((a, b) => a + b, 0) / scP93.length : null,
            service_center_mode: scd ? 'SCOPS/Consolidated' : scP80.length ? 'Individual Centers' : 'Removed (Transferred to Field Offices)',
            fod_p80: fod ? fod.p80_months : null,
            fod_p93: fod ? fod.p93_months : null,
            fod_inquiry_offset_days: fod ? fod.inquiry_offset_days : null,
            nbc_p80: nbc ? nbc.p80_months : null,
            nbc_p93: nbc ? nbc.p93_months : null,
            nbc_inquiry_offset_days: nbc ? nbc.inquiry_offset_days : null,
            offices: officesMap,
          };

          const existingIdx = state.data.ir_timeline.findIndex((p) => p.publication_date === livePubIso);
          if (existingIdx >= 0) {
            state.data.ir_timeline[existingIdx] = newPoint;
          } else {
            state.data.ir_timeline.push(newPoint);
            state.data.ir_timeline.sort((a, b) => a.publication_date.localeCompare(b.publication_date));
            updatedCount++;
          }

          // Update all 6 I-130 categories
          state.data.i130_categories_latest = records
            .filter((r) => r.formName === 'I-130')
            .map((r) => {
              const { p80, p93 } = extractP80P93(r);
              return {
                form_type: r.formType,
                subtype: r.subtypeInfoEn,
                office_code: r.officeCode,
                office_name: r.officeNameEn,
                p80_months: p80,
                p93_months: p93,
                inquiry_offset_days: r.inquiryOffsetDays ?? null,
                service_request_date: r.serviceRequestDate ?? null,
                is_immediate_relative: r.formType === '134A-IR',
              };
            });

          // Update 90 Family I-485 field offices while preserving YoY deltas
          const prevOfficeMap = new Map(state.data.i485_family_offices.map((o) => [o.office_code, o]));
          const liveOffices = records
            .filter((r) => r.formName === 'I-485' && r.formType === '131A-FAM')
            .map((r) => {
              const { p80, p93 } = extractP80P93(r);
              const old = prevOfficeMap.get(r.officeCode);
              const prevP80 = old ? old.yoy_prev_p80 : null;
              return {
                office_code: r.officeCode,
                office_name: r.officeNameEn,
                p80_months: p80,
                p93_months: p93,
                inquiry_offset_days: r.inquiryOffsetDays ?? null,
                yoy_prev_p80: prevP80,
                yoy_delta_months: p80 !== null && prevP80 !== null ? Math.round((p80 - prevP80) * 10) / 10 : null,
              };
            })
            .sort((a, b) => (a.p80_months ?? 999) - (b.p80_months ?? 999));

          if (liveOffices.length > 0) {
            state.data.i485_family_offices = liveOffices;
            const validP80 = liveOffices.map((o) => o.p80_months).filter((v) => v !== null).sort((a, b) => a - b);
            state.data.i485_family_summary.office_count = validP80.length;
            state.data.i485_family_summary.fastest_months = validP80[0];
            state.data.i485_family_summary.median_office_p80_months = validP80[Math.floor(validP80.length / 2)];
            state.data.i485_family_summary.slowest_months = validP80[validP80.length - 1];
          }

          state.data.metadata.latest_snapshot = liveSnap;
          state.data.metadata.latest_uscis_publication_date = livePubRaw;
          state.data.metadata.latest_uscis_publication_iso = livePubIso;
        }
      }

      // 2. Check if a newer quarterly report appeared
      if (quarterlyJson && quarterlyJson.quarter && state.data) {
        const qInfo = quarterlyJson.quarter;
        const qKey = `FY${qInfo.fiscal_year}Q${qInfo.quarter}`;
        const exists = state.data.quarterly_reports.some((q) => q.key === qKey);
        const irRow = (quarterlyJson.rows || []).find(
          (r) => r.code === 'I-130' && String(r.title || '').includes('Immediate')
        );
        if (!exists && irRow) {
          const comp = irRow.completions || 0;
          const rec = irRow.received || 0;
          const pend = irRow.pending || 0;
          const appr = irRow.approved || 0;
          const ytd = irRow.ytd || {};
          const ytdComp = ytd.completions || 0;
          state.data.quarterly_reports.push({
            label: qInfo.label || qKey,
            key: qKey,
            fiscal_year: qInfo.fiscal_year,
            quarter: qInfo.quarter,
            start: qInfo.start,
            end: qInfo.end,
            derived: false,
            source_xlsx: quarterlyJson.source?.url || null,
            ir: {
              received: rec,
              approved: appr,
              denied: irRow.denied || 0,
              completions: comp,
              pending: pend,
              net_change: rec - comp,
              approval_rate_pct: comp > 0 ? Math.round((appr / comp) * 1000) / 10 : null,
              median_months: irRow.median,
              implied_queue_months_qtr_pace: comp > 0 ? Math.round((pend / (comp / 3)) * 10) / 10 : null,
              implied_queue_months_ytd_pace: ytdComp > 0 ? Math.round((pend / (ytdComp / (qInfo.quarter * 3))) * 10) / 10 : null,
              ytd,
            },
          });
          state.data.quarterly_reports.sort((a, b) => a.key.localeCompare(b.key));
          updatedCount++;
        }
      }

      renderAll();

      const pubLabel = state.data.metadata.latest_uscis_publication_date || state.data.metadata.latest_snapshot;
      const snapLabel = state.data.metadata.latest_snapshot;
      const statusMsg =
        updatedCount > 0
          ? `Live Synced (+${updatedCount} new update merged)`
          : isManual
            ? 'Live Verified — Already on Latest USCIS Release'
            : 'Live Synced with SpeedUpVisa';
      setSyncStatus('live', statusMsg, `USCIS publication: ${pubLabel} · Snapshot: ${snapLabel}`);
    } catch (err) {
      const pubLabel = state.data?.metadata?.latest_uscis_publication_date || '—';
      const snapLabel = state.data?.metadata?.latest_snapshot || '—';
      setSyncStatus(
        'cached',
        'Using Repository Snapshot (Live Sync Offline)',
        `USCIS publication: ${pubLabel} · Snapshot: ${snapLabel}`
      );
      console.warn('Live CORS sync skipped:', err);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- Render KPI Strip ----------
  function renderKpis() {
    const d = state.data;
    const latestPt = d.ir_timeline[d.ir_timeline.length - 1];
    const latestMed = d.uscis_historic_medians[d.uscis_historic_medians.length - 1];
    const nonDerivedQtrs = d.quarterly_reports.filter((q) => !q.derived);
    const latestQ = nonDerivedQtrs[nonDerivedQtrs.length - 1];

    $('kpiMedianVal').textContent = latestMed.i130_ir_median.toFixed(1);
    const qMedStr = latestQ?.ir?.median_months != null ? `${latestQ.ir.median_months.toFixed(1)} mo` : '—';
    $('kpiMedianSub').innerHTML = `${latestMed.fy} full-year median (<strong class="mono">${qMedStr}</strong> in ${latestQ?.label || 'latest qtr'}). Counts only completed cases &amp; mixes faster concurrent AOS filings.`;

    const p80 = latestPt.fod_p80 ?? latestPt.service_center_p80;
    const p93 = latestPt.fod_p93 ?? latestPt.service_center_p93;
    const offsetDays = latestPt.fod_inquiry_offset_days ?? 1302;
    const nbcP80 = latestPt.nbc_p80;

    $('kpiP80Val').textContent = p80 != null ? p80.toFixed(1) : '—';
    $('kpiPubDate').textContent = d.metadata.latest_uscis_publication_date || latestPt.publication_date;
    $('kpiNbcVal').textContent = nbcP80 != null ? `${nbcP80.toFixed(1)} mo` : '—';

    $('kpiP93Val').textContent = p93 != null ? p93.toFixed(1) : '—';
    const inquiryCutoff = subtractDays(new Date(), offsetDays);
    $('kpiInquiryDate').textContent = fmtFullDate(inquiryCutoff);
    $('kpiOffsetDays').textContent = fmtNum(offsetDays);

    if (latestQ) {
      $('kpiQueueVal').textContent =
        latestQ.ir.implied_queue_months_ytd_pace != null
          ? latestQ.ir.implied_queue_months_ytd_pace.toFixed(1)
          : '—';
      $('kpiPendingVal').textContent = fmtNum(latestQ.ir.pending);
      $('kpiQtrQueueVal').textContent =
        latestQ.ir.implied_queue_months_qtr_pace != null
          ? `${latestQ.ir.implied_queue_months_qtr_pace.toFixed(1)} mo`
          : '—';
    }

    // Update NVC stage cards
    const nvc = d.nvc_timeframes;
    if (nvc) {
      const nvcMonths = ((nvc.case_creation_days + nvc.document_review_days) / 30.4375).toFixed(1);
      $('stage1P80').textContent = p80 != null ? `${p80.toFixed(1)} mo` : '27.5 mo';
      $('stage2Time').textContent = `~${nvcMonths} months`;
      $('nvcAsOf').textContent = fmtFullDate(parseIsoDate(nvc.as_of));
      $('nvcCreateDays').textContent = nvc.case_creation_days;
      $('nvcCreateDate').textContent = fmtFullDate(parseIsoDate(nvc.case_creation_receipt_date));
      $('nvcReviewDays').textContent = nvc.document_review_days;
      $('nvcReviewDate').textContent = fmtFullDate(parseIsoDate(nvc.document_review_submitted_date));
      $('postStageHint').textContent = `NVC currently reviews docs ~${nvc.document_review_days} days after submission + ~${nvc.case_creation_days} days case creation (as of ${nvc.as_of}).`;
    }

    $('footerBuildInfo').textContent = `Dataset built: ${d.metadata.generated_at_utc.slice(0, 10)} · ${d.metadata.unique_publication_dates} USCIS releases`;
  }

  // ---------- Populate Field Office Dropdown ----------
  function populateOfficeDropdown() {
    const sel = $('fieldOfficeSelect');
    const current = state.selectedOffice;
    const offices = [...state.data.i485_family_offices].sort((a, b) =>
      String(a.office_name || '').localeCompare(String(b.office_name || ''))
    );

    sel.innerHTML = '<option value="NATIONAL">National Baseline (All Offices)</option>';
    for (const o of offices) {
      const opt = document.createElement('option');
      opt.value = o.office_code;
      opt.textContent = `${o.office_name} (${o.p80_months} mo I-485 80%)`;
      sel.appendChild(opt);
    }
    sel.value = current && [...sel.options].some((o) => o.value === current) ? current : 'NATIONAL';
  }

  // ---------- Personalized Case Estimator ----------
  function updateEstimator() {
    const d = state.data;
    if (!d) return;

    const receiptDt = parseIsoDate(state.receiptDate) || addMonths(new Date(), -9);
    const today = new Date();
    const diffMs = today.getTime() - receiptDt.getTime();
    const daysWaited = Math.max(0, Math.floor(diffMs / 86400000));
    const monthsWaited = daysWaited / 30.4375;

    const latestPt = d.ir_timeline[d.ir_timeline.length - 1];
    const latestMed = d.uscis_historic_medians[d.uscis_historic_medians.length - 1];
    const officeObj = d.i485_family_offices.find((o) => o.office_code === state.selectedOffice) || null;
    const medOfficeP80 = d.i485_family_summary.median_office_p80_months || 16.0;

    // Toggle UI labels based on path
    const isAos = state.path === 'aos';
    $('postStageFieldGroup').style.display = isAos ? 'none' : 'flex';
    $('officeFieldLabel').textContent = isAos
      ? 'Your Local USCIS Field Office (Primary Driver)'
      : 'Local USCIS Field Office (Optional Congestion Context)';

    let p50, p80, p93, inquiryOffsetDays, realLow, realHigh;
    let totalLow, totalHigh, totalNote;

    if (!isAos) {
      // Standalone Consular (Spouse Abroad — CR-1 / IR-1)
      p50 = latestMed.i130_ir_median; // 12.7 mo
      p80 = latestPt.fod_p80 ?? latestPt.service_center_p80 ?? 27.5;
      p93 = latestPt.fod_p93 ?? latestPt.service_center_p93 ?? 43.0;
      inquiryOffsetDays = latestPt.fod_inquiry_offset_days ?? Math.round(p93 * 30.4375);

      // Calibrated realistic standalone window:
      // Anchored between FY26 national median + consular premium (~14.5 mo) and pre-transfer SCOPS / Little's Law pace (~22 mo).
      // Mildly adjust (±1.5 mo) if user selects a very fast or very congested local field office.
      let officeShift = 0;
      if (officeObj && officeObj.p80_months != null) {
        officeShift = Math.max(-1.5, Math.min(2.5, (officeObj.p80_months - medOfficeP80) * 0.18));
      }
      realLow = Math.round((14.5 + officeShift) * 10) / 10;
      realHigh = Math.round((22.0 + officeShift) * 10) / 10;

      // Post-I-130 stage (NVC + Embassy)
      const nvcDays = (d.nvc_timeframes?.case_creation_days || 14) + (d.nvc_timeframes?.document_review_days || 79);
      const nvcMo = nvcDays / 30.4375;

      const embassyBands = {
        i130_only: [0, 0, 'USCIS I-130 petition approval only (excludes NVC & embassy)'],
        fast: [nvcMo + 2, nvcMo + 4, `Includes ~${nvcMo.toFixed(1)} mo NVC + 2–4 mo fast embassy interview`],
        typical: [nvcMo + 4, nvcMo + 7, `Includes ~${nvcMo.toFixed(1)} mo NVC + 4–7 mo typical embassy wait`],
        slow: [nvcMo + 8, nvcMo + 14, `Includes ~${nvcMo.toFixed(1)} mo NVC + 8–14 mo high-backlog embassy wait`],
      };
      const [addLo, addHi, noteTxt] = embassyBands[state.embassyPace] || embassyBands.typical;
      totalLow = realLow + addLo;
      totalHigh = realHigh + addHi;
      totalNote = noteTxt;

      $('estRealisticLabel').textContent = 'Realistic I-130 Decision Window';
      $('estTotalLabel').textContent =
        state.embassyPace === 'i130_only' ? 'USCIS Posted 80% Upper Bound' : 'Est. Visa-in-Hand Window';
    } else {
      // Concurrent AOS (Spouse in U.S. — I-130 + I-485)
      p50 = latestMed.i485_family_median; // 6.4 mo national median
      p80 = officeObj ? officeObj.p80_months : medOfficeP80;
      p93 = officeObj ? officeObj.p93_months : Math.round(medOfficeP80 * 1.45 * 10) / 10;
      inquiryOffsetDays = officeObj?.inquiry_offset_days ?? Math.round(p93 * 30.4375);

      // Realistic AOS window scales cleanly with local field office 80% time
      realLow = Math.max(5.5, Math.round(p80 * 0.52 * 10) / 10);
      realHigh = p80;

      // Also show I-765 EAD median milestone
      const eadMed = latestMed.i765_aos_median || 6.6;
      totalLow = Math.max(2.5, Math.round((eadMed - 2) * 10) / 10);
      totalHigh = Math.round((eadMed + 2.5) * 10) / 10;
      totalNote = `Work permit (I-765 c(9)) FY26 national median: ${eadMed.toFixed(1)} mo`;

      $('estRealisticLabel').textContent = officeObj
        ? `Realistic Green Card (${officeObj.office_name})`
        : 'Realistic Green Card (Median Office)';
      $('estTotalLabel').textContent = 'Typical Work Permit (I-765 EAD)';
    }

    // Populate 4 summary stats
    $('estWaitedVal').textContent = `${monthsWaited.toFixed(1)} mo`;
    $('estWaitedDays').textContent = `${fmtNum(daysWaited)} days since ${fmtFullDate(receiptDt)}`;

    const winStart = addMonths(receiptDt, realLow);
    const winEnd = addMonths(receiptDt, realHigh);
    $('estRealisticWindow').textContent = `${fmtMonthYear(winStart)} – ${fmtMonthYear(winEnd)}`;
    $('estRealisticMonths').textContent = `${realLow.toFixed(1)} – ${realHigh.toFixed(1)} months from filing`;

    if (!isAos && state.embassyPace === 'i130_only') {
      const p80Date = addMonths(receiptDt, p80);
      $('estTotalWindow').textContent = fmtMonthYear(p80Date);
      $('estTotalNote').textContent = `${p80.toFixed(1)} mo posted All Field Offices 80% line`;
    } else {
      const totStart = addMonths(receiptDt, totalLow);
      const totEnd = addMonths(receiptDt, totalHigh);
      $('estTotalWindow').textContent = `${fmtMonthYear(totStart)} – ${fmtMonthYear(totEnd)}`;
      $('estTotalNote').textContent = totalNote;
    }

    // Case Inquiry Eligibility Date = receiptDate + inquiryOffsetDays
    const inquiryOpenDate = addMonths(receiptDt, inquiryOffsetDays / 30.4375);
    const isInquiryOpen = today >= inquiryOpenDate;
    $('estInquiryDate').textContent = isInquiryOpen ? 'Eligible Now' : fmtFullDate(inquiryOpenDate);
    $('estInquiryNote').textContent = isInquiryOpen
      ? `Past ${p93.toFixed(1)} mo (93rd pct) — file USCIS e-Request`
      : `Opens at ${p93.toFixed(1)} mo (${fmtNum(inquiryOffsetDays)} days from filing)`;

    // Render Horizontal Progress Scale
    const maxScale = Math.max(p93 * 1.08, monthsWaited * 1.12, 30);
    const pct = (m) => `${Math.max(0, Math.min(100, (m / maxScale) * 100)).toFixed(2)}%`;

    $('bandRealistic').style.left = pct(realLow);
    $('bandRealistic').style.width = `${Math.max(2, ((realHigh - realLow) / maxScale) * 100).toFixed(2)}%`;
    $('fillWaited').style.width = pct(monthsWaited);

    $('markerP50').style.left = pct(p50);
    $('tagP50').textContent = `50%: ${p50.toFixed(1)}m`;

    $('markerP80').style.left = pct(p80);
    $('tagP80').textContent = `80%: ${p80.toFixed(1)}m`;

    $('markerP93').style.left = pct(p93);
    $('tagP93').textContent = `93%: ${p93.toFixed(1)}m`;

    $('markerYou').style.left = pct(monthsWaited);
    $('tagYou').textContent = `You: ${monthsWaited.toFixed(1)}m`;

    // Prevent label collisions on bottom tags if very close
    const gap50_80 = ((p80 - p50) / maxScale) * 100;
    $('tagP50').style.transform = gap50_80 < 14 ? 'translateX(-80%)' : 'translateX(-50%)';
    $('tagP80').style.transform = gap50_80 < 14 ? 'translateX(-20%)' : 'translateX(-50%)';

    $('scaleLegendRange').textContent = `Teal band = realistic window (${realLow.toFixed(1)}–${realHigh.toFixed(1)} mo)`;

    // Plain-English Diagnosis
    const diag = $('caseDiagnosis');
    diag.classList.remove('is-overdue', 'is-approaching');

    let msg = '';
    if (!isAos) {
      if (isInquiryOpen) {
        diag.classList.add('is-overdue');
        msg = `<strong>Actionable — Outside Normal Processing Time:</strong> At <strong>${monthsWaited.toFixed(1)} months</strong>, your petition is past USCIS's 93rd-percentile gate (${p93.toFixed(1)} mo). You can submit an official <a href="https://egov.uscis.gov/e-request/ccpt" target="_blank" rel="noopener noreferrer">USCIS e-Request</a>, request a Congressional inquiry through your U.S. Representative/Senator, or consult an attorney regarding mandamus options.`;
      } else if (monthsWaited >= p80) {
        diag.classList.add('is-overdue');
        msg = `<strong>In the USCIS "Dead Zone" (${p80.toFixed(1)}–${p93.toFixed(1)} mo):</strong> At <strong>${monthsWaited.toFixed(1)} months</strong>, your standalone I-130 has waited longer than 80% of completed cases, yet USCIS blocks standard e-Requests until <strong>${fmtFullDate(inquiryOpenDate)}</strong>. A Congressional office inquiry is often the most practical escalation step at this stage.`;
      } else if (monthsWaited >= realLow) {
        diag.classList.add('is-approaching');
        msg = `<strong>Inside the Active Approval Window:</strong> You have waited <strong>${monthsWaited.toFixed(1)} months</strong> — right inside the realistic <strong>${realLow.toFixed(1)}–${realHigh.toFixed(1)} month</strong> standalone consular range (even though USCIS's lookup currently shows ${p80.toFixed(1)} mo due to the 2026 Service Center → Field Office transfer). Keep civil documents and I-864 financial records ready so you can move quickly once NVC creates your case.`;
      } else {
        const remLow = Math.max(0.5, realLow - monthsWaited).toFixed(1);
        const remHigh = Math.max(1, realHigh - monthsWaited).toFixed(1);
        msg = `<strong>Early/Mid-Queue — Roughly ${remLow} to ${remHigh} Months Remaining for I-130:</strong> At <strong>${monthsWaited.toFixed(1)} months</strong>, don't be alarmed by USCIS's ${p80.toFixed(1)}-month All Field Offices headline or the 50.5-month NBC line — those are skewed by the 2026 mass transfer and outlier tail. On the flip side, USCIS's 9.0–12.7 mo median is optimistic for standalone consular filers because it mixes faster concurrent I-485 cases.`;
      }
    } else {
      const officeLabel = officeObj ? officeObj.office_name : 'the median USCIS Field Office';
      if (isInquiryOpen) {
        diag.classList.add('is-overdue');
        msg = `<strong>Actionable — Past ${officeLabel}'s 93% Inquiry Gate:</strong> At <strong>${monthsWaited.toFixed(1)} months</strong>, you can file an official <a href="https://egov.uscis.gov/e-request/ccpt" target="_blank" rel="noopener noreferrer">USCIS e-Request</a> for your concurrent I-130/I-485.`;
      } else if (monthsWaited >= realLow) {
        diag.classList.add('is-approaching');
        msg = `<strong>Inside ${officeLabel}'s Typical Decision Window (${realLow.toFixed(1)}–${p80.toFixed(1)} mo):</strong> Concurrent immediate-relative cases are adjudicated together by your local field office. Watch for an interview notice or RFE; 80% of family I-485s at ${officeLabel} finish by <strong>${p80.toFixed(1)} months</strong>.`;
      } else {
        msg = `<strong>On Track for Concurrent AOS (${officeLabel}):</strong> You've waited <strong>${monthsWaited.toFixed(1)} months</strong>. Nationwide, half of family-based I-485s finish in <strong>${p50.toFixed(1)} months</strong>, while 80% at ${officeLabel} finish within <strong>${p80.toFixed(1)} months</strong>. Because you're adjusting inside the U.S., you bypass NVC and consular queues completely.`;
      }
    }

    diag.innerHTML = msg;
  }

  // ---------- Chart 1: Main 50th vs 80th vs 93rd Percentile Timeline ----------
  function renderMainChart() {
    const ctx = $('mainComparisonChart');
    if (!ctx || typeof Chart === 'undefined') return;

    let timeline = state.data.ir_timeline;
    if (state.chartOptions.range === '24') {
      const latestDt = parseIsoDate(timeline[timeline.length - 1].publication_date) || new Date();
      const cutoffIso = toIsoDate(addMonths(latestDt, -24));
      timeline = timeline.filter((p) => p.publication_date >= cutoffIso);
    }

    const labels = timeline.map((p) => {
      const dtObj = parseIsoDate(p.publication_date);
      return dtObj ? dtObj.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }) : p.publication_date;
    });

    const datasets = [
      {
        label: 'USCIS Historical Median (50th pct · FY)',
        data: timeline.map((p) => p.uscis_fy_median),
        borderColor: '#1b3a5c',
        backgroundColor: 'rgba(27, 58, 92, 0.08)',
        borderWidth: 2.5,
        borderDash: [6, 4],
        stepped: 'middle',
        pointRadius: 0,
        pointHoverRadius: 5,
        tension: 0,
      },
      {
        label: 'Service Centers / SCOPS (80th pct Posted)',
        data: timeline.map((p) => p.service_center_p80),
        borderColor: '#c85a28',
        backgroundColor: 'rgba(200, 90, 40, 0.12)',
        borderWidth: 3,
        pointRadius: 2.5,
        pointHoverRadius: 6,
        tension: 0.2,
        spanGaps: false,
      },
      {
        label: state.chartOptions.showFodPreTransfer
          ? 'All Field Offices (80th pct · Full History)'
          : 'All Field Offices (80th pct · Post-Transfer)',
        data: timeline.map((p) => {
          if (!state.chartOptions.showFodPreTransfer && p.publication_date < '2026-11-01') {
            return null;
          }
          return p.fod_p80;
        }),
        borderColor: '#0f766e',
        backgroundColor: 'rgba(15, 118, 110, 0.14)',
        borderWidth: 3,
        pointRadius: 3.5,
        pointHoverRadius: 6,
        tension: 0.15,
        spanGaps: false,
      },
    ];

    if (state.chartOptions.showP93) {
      datasets.push({
        label: 'SCOPS / Service Centers Inquiry Gate (93rd pct)',
        data: timeline.map((p) => p.service_center_p93),
        borderColor: '#b42318',
        borderWidth: 1.8,
        borderDash: [3, 3],
        pointRadius: 0,
        pointHoverRadius: 5,
        tension: 0.2,
        spanGaps: false,
      });
      datasets.push({
        label: 'All Field Offices Inquiry Gate (93rd pct)',
        data: timeline.map((p) => {
          if (!state.chartOptions.showFodPreTransfer && p.publication_date < '2026-11-01') {
            return null;
          }
          return p.fod_p93;
        }),
        borderColor: '#7f1d1d',
        borderWidth: 2,
        borderDash: [2, 2],
        pointRadius: 2.5,
        pointHoverRadius: 5,
        tension: 0.15,
        spanGaps: false,
      });
    }

    if (state.chartOptions.showNbc) {
      datasets.push({
        label: 'National Benefits Center — NBC (80th pct)',
        data: timeline.map((p) => p.nbc_p80),
        borderColor: '#6c6860',
        borderWidth: 2,
        borderDash: [5, 3],
        pointRadius: 1.5,
        pointHoverRadius: 5,
        tension: 0.2,
        spanGaps: false,
      });
    }

    if (state.charts.main) {
      state.charts.main.destroy();
    }

    state.charts.main = new Chart(ctx, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              usePointStyle: true,
              boxWidth: 10,
              padding: 16,
              font: { family: "'Plus Jakarta Sans', sans-serif", size: 12, weight: '600' },
              color: '#434d5e',
            },
          },
          tooltip: {
            backgroundColor: '#141a24',
            titleFont: { family: "'Plus Jakarta Sans', sans-serif", size: 13, weight: '700' },
            bodyFont: { family: "'JetBrains Mono', monospace", size: 12 },
            padding: 12,
            cornerRadius: 8,
            callbacks: {
              title: (items) => {
                const idx = items[0]?.dataIndex;
                const pt = timeline[idx];
                return pt ? `USCIS Published ${pt.publication_date} (${pt.fy})` : '';
              },
              label: (item) => {
                if (item.parsed.y == null) return null;
                return ` ${item.dataset.label}: ${item.parsed.y.toFixed(1)} mo`;
              },
              afterBody: (items) => {
                const idx = items[0]?.dataIndex;
                const pt = timeline[idx];
                if (!pt) return '';
                return `\nMode: ${pt.service_center_mode}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              maxTicksLimit: 12,
              font: { family: "'JetBrains Mono', monospace", size: 11 },
              color: '#6b7280',
            },
          },
          y: {
            beginAtZero: true,
            title: {
              display: true,
              text: 'Processing Time (Months)',
              font: { family: "'Plus Jakarta Sans', sans-serif", size: 12, weight: '600' },
              color: '#434d5e',
            },
            grid: { color: '#eae7df' },
            ticks: {
              font: { family: "'JetBrains Mono', monospace", size: 11 },
              color: '#6b7280',
              callback: (v) => `${v}m`,
            },
          },
        },
      },
    });
  }

  // ---------- Chart 2: Quarterly Throughput & Pending ----------
  function renderQuarterlySection() {
    const qtrs = state.data.quarterly_reports;
    const ctx = $('quarterlyVolumeChart');

    if (ctx && typeof Chart !== 'undefined') {
      if (state.charts.quarterly) state.charts.quarterly.destroy();

      state.charts.quarterly = new Chart(ctx, {
        type: 'bar',
        data: {
          labels: qtrs.map((q) => q.label),
          datasets: [
            {
              label: 'New Petitions Received',
              data: qtrs.map((q) => q.ir.received),
              backgroundColor: 'rgba(27, 58, 92, 0.78)',
              borderRadius: 4,
              yAxisID: 'y',
            },
            {
              label: 'Cases Completed (Appr + Den)',
              data: qtrs.map((q) => q.ir.completions),
              backgroundColor: 'rgba(15, 118, 110, 0.78)',
              borderRadius: 4,
              yAxisID: 'y',
            },
            {
              type: 'line',
              label: 'Pending Backlog (Right Axis)',
              data: qtrs.map((q) => q.ir.pending),
              borderColor: '#b42318',
              backgroundColor: '#b42318',
              borderWidth: 2.5,
              pointRadius: 4,
              tension: 0.2,
              spanGaps: true,
              yAxisID: 'y1',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              position: 'bottom',
              labels: {
                usePointStyle: true,
                boxWidth: 9,
                font: { family: "'Plus Jakarta Sans', sans-serif", size: 11.5, weight: '600' },
                color: '#434d5e',
              },
            },
            tooltip: {
              backgroundColor: '#141a24',
              bodyFont: { family: "'JetBrains Mono', monospace", size: 11.5 },
              padding: 10,
              cornerRadius: 8,
            },
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: { font: { family: "'JetBrains Mono', monospace", size: 11 }, color: '#6b7280' },
            },
            y: {
              beginAtZero: true,
              position: 'left',
              grid: { color: '#eae7df' },
              ticks: {
                font: { family: "'JetBrains Mono', monospace", size: 10.5 },
                color: '#6b7280',
                callback: (v) => `${Math.round(v / 1000)}K`,
              },
            },
            y1: {
              position: 'right',
              min: 650000,
              grid: { drawOnChartArea: false },
              ticks: {
                font: { family: "'JetBrains Mono', monospace", size: 10.5 },
                color: '#b42318',
                callback: (v) => `${Math.round(v / 1000)}K`,
              },
            },
          },
        },
      });
    }

    // Populate table
    const tbody = $('quarterlyTableBody');
    tbody.innerHTML = qtrs
      .map((q) => {
        const ir = q.ir;
        const noteBadge = q.derived ? ' <span class="kpi-tag tag-amber" title="Derived from Q2 YTD minus Q2">derived</span>' : '';
        return `
          <tr>
            <td><strong>${q.label}</strong>${noteBadge}</td>
            <td class="num-col">${fmtNum(ir.received)}</td>
            <td class="num-col">${fmtNum(ir.completions)}</td>
            <td class="num-col">${fmtNum(ir.pending)}</td>
            <td class="num-col">${ir.approval_rate_pct != null ? `${ir.approval_rate_pct}%` : '—'}</td>
            <td class="num-col">${ir.median_months != null ? `${ir.median_months.toFixed(1)}m` : '—'}</td>
            <td class="num-col">${ir.implied_queue_months_qtr_pace != null ? `<strong>${ir.implied_queue_months_qtr_pace.toFixed(1)}m</strong>` : '—'}</td>
          </tr>
        `;
      })
      .join('');
  }

  // ---------- Chart 3: 13-Year Historical Medians (FY 2014–FY 2026) ----------
  function renderLongTermSection() {
    const meds = state.data.uscis_historic_medians;
    const invMap = new Map(state.data.annual_pending_inventory.map((i) => [i.fy, i.ir_pending]));
    const ctx = $('longTermMedianChart');

    if (ctx && typeof Chart !== 'undefined') {
      if (state.charts.longTerm) state.charts.longTerm.destroy();

      state.charts.longTerm = new Chart(ctx, {
        type: 'line',
        data: {
          labels: meds.map((m) => m.fy.replace('FY ', "'")),
          datasets: [
            {
              label: 'I-130 Immediate Relative',
              data: meds.map((m) => m.i130_ir_median),
              borderColor: '#1b3a5c',
              backgroundColor: 'rgba(27, 58, 92, 0.1)',
              borderWidth: 3,
              pointRadius: 3,
              tension: 0.25,
            },
            {
              label: 'I-485 Family-Based (AOS)',
              data: meds.map((m) => m.i485_family_median),
              borderColor: '#0f766e',
              borderWidth: 2.2,
              pointRadius: 2.5,
              tension: 0.25,
            },
            {
              label: 'I-129F Fiancé(e) K-1',
              data: meds.map((m) => m.i129f_median),
              borderColor: '#c85a28',
              borderWidth: 2,
              borderDash: [4, 3],
              pointRadius: 2,
              tension: 0.25,
            },
            {
              label: 'I-765 Work Permit (AOS)',
              data: meds.map((m) => m.i765_aos_median),
              borderColor: '#6c6860',
              borderWidth: 1.8,
              borderDash: [2, 2],
              pointRadius: 1.5,
              tension: 0.25,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              position: 'bottom',
              labels: {
                usePointStyle: true,
                boxWidth: 9,
                font: { family: "'Plus Jakarta Sans', sans-serif", size: 11.5, weight: '600' },
                color: '#434d5e',
              },
            },
            tooltip: {
              backgroundColor: '#141a24',
              bodyFont: { family: "'JetBrains Mono', monospace", size: 11.5 },
              padding: 10,
              cornerRadius: 8,
              callbacks: {
                label: (item) => ` ${item.dataset.label}: ${item.parsed.y.toFixed(1)} mo`,
              },
            },
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: { font: { family: "'JetBrains Mono', monospace", size: 11 }, color: '#6b7280' },
            },
            y: {
              beginAtZero: true,
              grid: { color: '#eae7df' },
              ticks: {
                font: { family: "'JetBrains Mono', monospace", size: 10.5 },
                color: '#6b7280',
                callback: (v) => `${v}m`,
              },
            },
          },
        },
      });
    }

    // Show recent 8 fiscal years in compact table (FY 2019–2026)
    const tbody = $('longTermTableBody');
    const recent = [...meds].slice(-8).reverse();
    tbody.innerHTML = recent
      .map((m) => {
        const pend = invMap.get(m.fy);
        return `
          <tr>
            <td><strong>${m.fy}</strong></td>
            <td class="num-col"><strong>${m.i130_ir_median.toFixed(1)}m</strong></td>
            <td class="num-col">${m.i485_family_median.toFixed(1)}m</td>
            <td class="num-col">${m.i129f_median.toFixed(1)}m</td>
            <td class="num-col">${m.i765_aos_median.toFixed(1)}m</td>
            <td class="num-col">${pend ? fmtNum(pend) : '—'}</td>
          </tr>
        `;
      })
      .join('');
  }

  // ---------- Annual Comparison Matrix ----------
  function renderAnnualComparisonTable() {
    const rows = state.data.annual_comparison;
    const tbody = $('annualComparisonBody');
    tbody.innerHTML = rows
      .map((r) => {
        const p93End = r.fod_p93_end ?? r.sc_p93_end;
        const spreadTxt = r.p80_minus_p50 != null ? `+${r.p80_minus_p50.toFixed(1)} mo` : '—';
        const isCurrent = r.fy.includes('2027') || r.fy === 'FY 2026';
        return `
          <tr class="${isCurrent ? 'highlight-row' : ''}">
            <td><strong>${r.fy}</strong>${r.note ? `<div style="font-size:11.5px;color:var(--ink-muted);">${r.note}</div>` : ''}</td>
            <td class="num-col">${fmtMo(r.uscis_median_p50)}</td>
            <td class="num-col">${fmtMo(r.sc_p80_avg)}</td>
            <td class="num-col">${fmtMo(r.sc_p80_end)}</td>
            <td class="num-col">${fmtMo(r.fod_p80_end)}</td>
            <td class="num-col">${fmtMo(p93End)}</td>
            <td class="num-col">${spreadTxt}</td>
            <td class="num-col">${fmtNum(r.ir_pending_end)}</td>
          </tr>
        `;
      })
      .join('');
  }

  // ---------- Field Office Explorer Table (90 Offices) ----------
  function renderFieldOfficesTable() {
    const sum = state.data.i485_family_summary;
    $('officeSummaryLine').innerHTML = `Showing <strong>${sum.office_count}</strong> Field Offices · Fastest: <strong class="mono">${sum.fastest_months} mo</strong> · Median office: <strong class="mono">${sum.median_office_p80_months} mo</strong> · Slowest: <strong class="mono">${sum.slowest_months} mo</strong>`;

    const query = state.officeFilter.trim().toLowerCase();
    let list = state.data.i485_family_offices.filter(
      (o) =>
        !query ||
        String(o.office_name || '').toLowerCase().includes(query) ||
        String(o.office_code || '').toLowerCase().includes(query)
    );

    const { key, dir } = state.officeSort;
    const mult = dir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string') return av.localeCompare(bv) * mult;
      return (av - bv) * mult;
    });

    const maxP80 = sum.slowest_months || 36;
    const tbody = $('fieldOfficeTableBody');
    tbody.innerHTML = list
      .map((o) => {
        const pct = o.p80_months != null ? Math.min(100, (o.p80_months / maxP80) * 100) : 0;
        const barCls = o.p80_months >= 22 ? 'is-slow' : o.p80_months >= 16 ? 'is-mid' : '';
        let deltaHtml = '<span class="delta-flat">—</span>';
        if (o.yoy_delta_months != null) {
          if (o.yoy_delta_months > 0) deltaHtml = `<span class="delta-up">+${o.yoy_delta_months.toFixed(1)}m</span>`;
          else if (o.yoy_delta_months < 0) deltaHtml = `<span class="delta-down">${o.yoy_delta_months.toFixed(1)}m</span>`;
          else deltaHtml = '<span class="delta-flat">0.0m</span>';
        }
        const selected = o.office_code === state.selectedOffice;
        return `
          <tr class="${selected ? 'highlight-row' : ''}">
            <td><strong>${o.office_name}</strong> <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${o.office_code}</span></td>
            <td class="num-col"><strong>${fmtMo(o.p80_months)}</strong></td>
            <td class="inline-bar-cell">
              <div class="mini-bar-track"><div class="mini-bar-fill ${barCls}" style="width:${pct.toFixed(1)}%"></div></div>
            </td>
            <td class="num-col">${fmtMo(o.p93_months)}</td>
            <td class="num-col">${deltaHtml}</td>
            <td><button type="button" class="btn-select-office" data-office-code="${o.office_code}">${selected ? 'Selected' : 'Use Office'}</button></td>
          </tr>
        `;
      })
      .join('');
  }

  // ---------- All 6 I-130 Categories Table ----------
  function renderCategoriesTable() {
    const cats = [...state.data.i130_categories_latest].sort((a, b) => {
      if (a.is_immediate_relative !== b.is_immediate_relative) return a.is_immediate_relative ? -1 : 1;
      return (a.p80_months ?? 999) - (b.p80_months ?? 999);
    });

    const today = new Date();
    const tbody = $('categoriesTableBody');
    tbody.innerHTML = cats
      .map((c) => {
        const cutoff = c.inquiry_offset_days != null ? fmtFullDate(subtractDays(today, c.inquiry_offset_days)) : c.service_request_date || '—';
        const capTag = c.is_immediate_relative
          ? '<span class="kpi-tag tag-teal">No Visa Cap</span>'
          : '<span class="kpi-tag tag-amber">Visa Bulletin Cap</span>';
        return `
          <tr class="${c.is_immediate_relative ? 'highlight-row' : ''}">
            <td class="mono"><strong>${c.form_type}</strong></td>
            <td>${c.subtype}</td>
            <td>${c.office_name}</td>
            <td class="num-col"><strong>${fmtMo(c.p80_months)}</strong></td>
            <td class="num-col">${fmtMo(c.p93_months)}</td>
            <td class="num-col">${cutoff}</td>
            <td>${capTag}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderAll() {
    renderKpis();
    populateOfficeDropdown();
    updateEstimator();
    renderMainChart();
    renderAnnualComparisonTable();
    renderQuarterlySection();
    renderLongTermSection();
    renderFieldOfficesTable();
    renderCategoriesTable();
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Path toggle buttons
    document.querySelectorAll('.path-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.path = btn.dataset.path;
        document.querySelectorAll('.path-btn').forEach((b) => {
          const isAct = b.dataset.path === state.path;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-selected', String(isAct));
        });
        savePrefs();
        updateEstimator();
      });
    });

    // Receipt date input & quick presets
    const dateInput = $('receiptDateInput');
    dateInput.value = state.receiptDate;
    dateInput.addEventListener('change', (e) => {
      if (e.target.value) {
        state.receiptDate = e.target.value;
        savePrefs();
        updateEstimator();
      }
    });

    document.querySelectorAll('.preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const mo = Number(chip.dataset.monthsAgo);
        state.receiptDate = toIsoDate(addMonths(new Date(), -mo));
        dateInput.value = state.receiptDate;
        savePrefs();
        updateEstimator();
      });
    });

    // Office dropdown & embassy selector
    $('fieldOfficeSelect').addEventListener('change', (e) => {
      state.selectedOffice = e.target.value;
      savePrefs();
      updateEstimator();
      renderFieldOfficesTable();
    });

    $('embassyPaceSelect').value = state.embassyPace;
    $('embassyPaceSelect').addEventListener('change', (e) => {
      state.embassyPace = e.target.value;
      savePrefs();
      updateEstimator();
    });

    // Chart toggles
    const wireToggle = (id, key) => {
      const btn = $(id);
      btn.addEventListener('click', () => {
        state.chartOptions[key] = !state.chartOptions[key];
        btn.classList.toggle('active', state.chartOptions[key]);
        btn.setAttribute('aria-pressed', String(state.chartOptions[key]));
        renderMainChart();
      });
    };
    wireToggle('toggleP93Btn', 'showP93');
    wireToggle('toggleNbcBtn', 'showNbc');
    wireToggle('toggleFodFullBtn', 'showFodPreTransfer');

    ['rangeAllBtn', 'range24Btn'].forEach((id) => {
      const btn = $(id);
      btn.addEventListener('click', () => {
        state.chartOptions.range = btn.dataset.range;
        $('rangeAllBtn').classList.toggle('active', state.chartOptions.range === 'all');
        $('range24Btn').classList.toggle('active', state.chartOptions.range === '24');
        renderMainChart();
      });
    });

    // Explorer tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const act = b.dataset.tab === target;
          b.classList.toggle('active', act);
          b.setAttribute('aria-selected', String(act));
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === `tab-${target}`);
        });
      });
    });

    // Office table search, sort & quick-select
    $('officeSearchInput').addEventListener('input', (e) => {
      state.officeFilter = e.target.value;
      renderFieldOfficesTable();
    });

    document.querySelectorAll('#tab-offices th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.officeSort.key === key) {
          state.officeSort.dir = state.officeSort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          state.officeSort = { key, dir: 'asc' };
        }
        renderFieldOfficesTable();
      });
    });

    $('fieldOfficeTableBody').addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-select-office');
      if (!btn) return;
      state.selectedOffice = btn.dataset.officeCode;
      $('fieldOfficeSelect').value = state.selectedOffice;
      savePrefs();
      updateEstimator();
      renderFieldOfficesTable();
      $('case-estimator').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Manual Live Refresh button
    $('refreshLiveBtn').addEventListener('click', () => syncLiveFromSpeedUpVisa(true));
  }

  // ---------- Bootstrap ----------
  async function init() {
    loadPrefs();

    // Sync active path button state with saved prefs
    document.querySelectorAll('.path-btn').forEach((b) => {
      const isAct = b.dataset.path === state.path;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-selected', String(isAct));
    });

    bindEvents();

    try {
      const resp = await fetch('data/i130_dashboard_data.json', { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.data = await resp.json();
      renderAll();

      // Immediately attempt silent live CORS sync for the very freshest weekly snapshot
      syncLiveFromSpeedUpVisa(false);
    } catch (err) {
      setSyncStatus('cached', 'Error loading local dataset', String(err));
      console.error('Failed to load dashboard data:', err);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
