/* ═══════════════════════════════════════════════════════════════
   CarDataAnalyser3000 — app.js
   All JavaScript logic lives here. Sections are clearly labelled.
═══════════════════════════════════════════════════════════════ */


/* ─────────────────────────────────────────────
   1. PID METADATA
   Define every OBD-II channel we support:
   label, unit, gauge max, default warn & critical thresholds.
───────────────────────────────────────────── */
const PID_META = {
  rpm:            { label: 'Engine RPM',   unit: 'rpm',  gaugeMax: 8000, warnDef: 5500, critDef: 7000 },
  speed:          { label: 'Speed',        unit: 'km/h', gaugeMax: 240,  warnDef: 150,  critDef: 200  },
  coolant_temp:   { label: 'Coolant Temp', unit: '°C',   gaugeMax: 130,  warnDef: 95,   critDef: 110  },
  throttle:       { label: 'Throttle',     unit: '%',    gaugeMax: 100,  warnDef: 85,   critDef: 95   },
  engine_load:    { label: 'Engine Load',  unit: '%',    gaugeMax: 100,  warnDef: 80,   critDef: 95   },
  fuel_rate:      { label: 'Fuel Rate',    unit: 'L/h',  gaugeMax: 50,   warnDef: 30,   critDef: 45   },
  engine_runtime: { label: 'Runtime',      unit: 's',    gaugeMax: null, warnDef: null, critDef: null },
  fuel_level:          { label: 'Fuel Level',        unit: '%',    gaugeMax: 100,  warnDef: null, critDef: null },
  fuel_temp:           { label: 'Fuel Temp',         unit: '°C',   gaugeMax: 100,  warnDef: 60,   critDef: 80   },
  intake_temp:         { label: 'Intake Temp',       unit: '°C',   gaugeMax: 100,  warnDef: 60,   critDef: 80   },
  oil_temp:            { label: 'Oil Temp',          unit: '°C',   gaugeMax: 150,  warnDef: 110,  critDef: 130  },
  intake_air_temp:     { label: 'Intake Air Temp',   unit: '°C',   gaugeMax: 100,  warnDef: 60,   critDef: 80   },
  fuel_pressure:       { label: 'Fuel Pressure',     unit: 'kPa',  gaugeMax: 500,  warnDef: 400,  critDef: 450  },
  barometric_pressure: { label: 'Barometric Pres',   unit: 'kPa',  gaugeMax: 120,  warnDef: null, critDef: null },
  throttle_abs:        { label: 'Abs Throttle',      unit: '%',    gaugeMax: 100,  warnDef: 85,   critDef: 95   },
};

// Chart colours assigned per PID (index-based)
const CHART_COLORS = ['#00C8F0', '#30D158', '#FF9500', '#FF2D55', '#BF5AF2', '#64D2FF', '#FFD60A'];


/* ─────────────────────────────────────────────
   2. GLOBAL APPLICATION STATE
───────────────────────────────────────────── */
// Parsed CSV data
let driveData    = [];   // array of row objects
let headers      = [];   // column names from CSV header row
let dataByKey    = {};   // { pid: [number, number, ...] }

// Auto-refresh
let autoRefresh  = false;
let refreshTimer = null;

// Live chart instances { pid: Chart }
let liveCharts   = {};

// Expanded chart modal
let modalChart   = null;

// Toast deduplication: track last time each pid was toasted
let activeToasts = {};

// Thresholds: { pid: { warnEnabled, warn, critEnabled, crit } }
let thresholds   = {};

// Replay state
let replayIndex   = 0;
let replayPlaying = false;
let replaySpeed   = 1;
let replayTimer   = null;
let replayCharts  = {};  // { pid: Chart }

// Compare state
let cmpData = {
  A: null,
  B: null,
  name: { A: '', B: '' }
};
let cmpCharts = {};  // { pid: Chart }


/* ─────────────────────────────────────────────
   3. UTILITY FUNCTIONS
───────────────────────────────────────────── */

/**
 * Parse CSV text into { headers, rows }.
 * Each row is a plain object keyed by column name.
 */
function parseCSV(text) {
  const lines = text.trim().split('\n').filter(l => l.trim());
  if (lines.length < 2) return { headers: [], rows: [] };

  const h = lines[0].split(',').map(s => s.trim());
  const rows = lines.slice(1).map(line => {
    const cols = line.split(',');
    const obj  = {};
    h.forEach((key, i) => { obj[key] = (cols[i] || '').trim(); });
    return obj;
  });

  return { headers: h, rows };
}

/**
 * Format a raw CSV value for display.
 * Returns '—' for missing / non-numeric values.
 */
function formatValue(rawVal, pid) {
  if (rawVal == null || rawVal === '' || rawVal === 'None') return '—';
  const n = parseFloat(rawVal);
  if (isNaN(n)) return '—';

  if (pid === 'engine_runtime') return n.toFixed(0);
  if (pid === 'fuel_rate')      return n.toFixed(2);
  if (pid === 'throttle' || pid === 'engine_load' || pid === 'throttle_abs' || pid === 'fuel_level') return n.toFixed(1);
  return n.toFixed(0);
}

/**
 * Convert seconds into MM:SS string.
 */
function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const secs = Math.floor(totalSeconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

/**
 * Parse a row's timestamp field to a Unix timestamp in seconds.
 * Returns 0 if missing / invalid.
 */
function rowTimestampSeconds(row) {
  const ts = row.timestamp || '';
  if (!ts) return 0;
  return new Date(ts).getTime() / 1000;
}

/**
 * Extract HH:MM:SS from an ISO timestamp string.
 */
function shortTime(ts) {
  return ts ? ts.substring(11, 19) : '';
}

/**
 * Compute basic stats for an array of numbers.
 */
function computeStats(arr) {
  const valid = arr.filter(v => !isNaN(v) && v !== null);
  if (!valid.length) return { avg: 0, min: 0, max: 0, stddev: 0 };
  const avg    = valid.reduce((a, b) => a + b, 0) / valid.length;
  const min    = Math.min(...valid);
  const max    = Math.max(...valid);
  const stddev = Math.sqrt(valid.reduce((a, b) => a + (b - avg) ** 2, 0) / valid.length);
  return { avg, min, max, stddev };
}

/**
 * Downsample an array to at most ~200 points for chart rendering.
 * Returns the same array if already short enough.
 */
function downsample(arr, targetLen = 200) {
  const step = Math.max(1, Math.floor(arr.length / targetLen));
  return arr.filter((_, i) => i % step === 0);
}


/* ─────────────────────────────────────────────
   4. SECTION / TAB NAVIGATION
───────────────────────────────────────────── */
function showSection(name) {
  // Hide all sections and deactivate all nav tabs
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(b => b.classList.remove('active'));

  // Show the selected section and mark its tab active
  document.getElementById('sec-' + name).classList.add('active');
  event.target.classList.add('active');

  // Special setup for sections that need it
  if (name === 'replay') initReplay();
}


/* ─────────────────────────────────────────────
   5. FILE LOADING
───────────────────────────────────────────── */

/** Called when the user selects a file via the hidden <input>. */
function loadCSV(input) {
  const file = input.files[0];
  if (!file) return;
  readFile(file);
}

/** Called when the user drops a file onto the drop zone. */
function dropFile(event) {
  event.preventDefault();
  dragLeave(event);
  const file = event.dataTransfer.files[0];
  if (!file || !file.name.endsWith('.csv')) return;
  readFile(file);
}

function dragOver(event) {
  event.preventDefault();
  document.getElementById('drop-zone').classList.add('drag');
}

function dragLeave(event) {
  document.getElementById('drop-zone').classList.remove('drag');
}

/** Read a File object and hand its text to processCSV(). */
function readFile(file) {
  const reader = new FileReader();
  reader.onload = e => processCSV(e.target.result);
  reader.readAsText(file);
}

/** Parse CSV text, populate global state, then render the dashboard. */
function processCSV(text) {
  const parsed = parseCSV(text);
  if (!parsed.headers.length) {
    alert('Could not parse CSV — make sure it has a header row.');
    return;
  }

  headers   = parsed.headers;
  driveData = parsed.rows;

  // Build per-PID numeric arrays
  dataByKey = {};
  Object.keys(PID_META).forEach(pid => {
    if (headers.includes(pid)) {
      dataByKey[pid] = driveData.map(r => parseFloat(r[pid]) || 0);
    }
  });

  // Show the dashboard and hide the upload zone
  document.getElementById('upload-area').style.display = 'none';
  document.getElementById('dashboard').style.display   = 'block';

  // Build threshold controls (first load only; they persist across reloads)
  buildThresholds();

  // Draw charts and update gauges/cards to the last data point
  buildLiveCharts();
  updateDashboard(driveData.length - 1);
  updateConnectionStatus();
}


/* ─────────────────────────────────────────────
   6. AUTO-REFRESH
───────────────────────────────────────────── */

/** Toggle continuous auto-refresh of the CSV file. */
function toggleAutoRefresh() {
  autoRefresh = !autoRefresh;
  const btn = document.getElementById('refresh-btn');
  btn.textContent   = `⟳ Auto-Refresh: ${autoRefresh ? 'ON' : 'OFF'}`;
  btn.style.borderColor = autoRefresh ? 'var(--cyan)' : '';
  btn.style.color       = autoRefresh ? 'var(--cyan)' : '';

  if (autoRefresh) {
    // In a browser without filesystem access, we can only re-read via the
    // <input>. Poll the connection status indicator every 2s as a heartbeat.
    refreshTimer = setInterval(updateConnectionStatus, 2000);
  } else {
    clearInterval(refreshTimer);
  }
}


/* ─────────────────────────────────────────────
   7. CONNECTION STATUS INDICATOR
───────────────────────────────────────────── */
function updateConnectionStatus() {
  const dot   = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');

  if (!driveData.length) {
    dot.className   = 'status-dot err';
    label.textContent = 'No data';
    return;
  }

  const lastRow   = driveData[driveData.length - 1];
  const lastTs    = rowTimestampSeconds(lastRow);
  const nowSecs   = Date.now() / 1000;
  const ageSeconds = nowSecs - lastTs;

  // Update the data-range tag in the toolbar
  const firstTs = rowTimestampSeconds(driveData[0]);
  const duration = lastTs - firstTs;
  document.getElementById('data-range-tag').textContent =
    `${driveData.length} rows · ${formatTime(duration)}`;

  if (!lastTs || ageSeconds < 10) {
    dot.className     = 'status-dot';
    label.textContent = `Live · ${driveData.length} rows`;
  } else if (ageSeconds < 60) {
    dot.className     = 'status-dot warn';
    label.textContent = `Stale · ${Math.round(ageSeconds)}s ago`;
  } else {
    dot.className     = 'status-dot err';
    label.textContent = `Offline · ${Math.round(ageSeconds / 60)}m ago`;
  }
}


/* ─────────────────────────────────────────────
   8. SVG GAUGE HELPERS
───────────────────────────────────────────── */

/**
 * Build an SVG arc path string.
 * Centre (cx, cy), radius r, from startDeg to endDeg (clockwise from top).
 */
function describeArc(cx, cy, r, startDeg, endDeg) {
  if (Math.abs(endDeg - startDeg) < 0.1) endDeg = startDeg + 0.1;
  const toRad   = d => (d - 90) * Math.PI / 180;
  const x1 = cx + r * Math.cos(toRad(startDeg));
  const y1 = cy + r * Math.sin(toRad(startDeg));
  const x2 = cx + r * Math.cos(toRad(endDeg));
  const y2 = cy + r * Math.sin(toRad(endDeg));
  const largeArc = (endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

// Gauge arc spans from -90° to +90° (180° total sweep, semi-circle)
const GAUGE_CX    = 110;
const GAUGE_CY    = 115;
const GAUGE_R     = 85;
const GAUGE_START = -90;    // degrees (top = 0, so -90 is exactly left)
const GAUGE_RANGE = 180;

/**
 * Draw the static track and tick marks for a gauge.
 * prefix: 'rpm' or 'spd'
 * max: maximum value (e.g. 8000 for RPM)
 * tickValues: array of values to mark (e.g. [0, 2000, 4000, ...])
 */
function buildGauge(prefix, max, tickValues) {
  const trackPath = document.getElementById(prefix + '-track');
  trackPath.setAttribute('d', describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START, GAUGE_START + GAUGE_RANGE));

  const tickGroup = document.getElementById(prefix + '-ticks');
  tickGroup.innerHTML = '';

  tickValues.forEach(val => {
    const pct    = val / max;
    const deg    = GAUGE_START + pct * GAUGE_RANGE;
    const rad    = (deg - 90) * Math.PI / 180;
    const innerR = 75;
    const outerR = 82;
    const textR  = 68;

    // Tick line
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', (GAUGE_CX + innerR * Math.cos(rad)).toFixed(1));
    line.setAttribute('y1', (GAUGE_CY + innerR * Math.sin(rad)).toFixed(1));
    line.setAttribute('x2', (GAUGE_CX + outerR * Math.cos(rad)).toFixed(1));
    line.setAttribute('y2', (GAUGE_CY + outerR * Math.sin(rad)).toFixed(1));
    line.setAttribute('stroke', '#2A2A45');
    line.setAttribute('stroke-width', '1.5');
    tickGroup.appendChild(line);

    // Tick label
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', (GAUGE_CX + textR * Math.cos(rad)).toFixed(1));
    text.setAttribute('y', (GAUGE_CY + textR * Math.sin(rad) + 3).toFixed(1));
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('fill', '#55556A');
    text.setAttribute('font-family', 'Rajdhani');
    text.setAttribute('font-size', '9');
    text.textContent = val;
    tickGroup.appendChild(text);
  });
}

/**
 * Update the fill arc and needle for a gauge to reflect a new value.
 * prefix: 'rpm' or 'spd'
 * value: current reading
 * max: gauge maximum
 * color: stroke colour for the arc and needle
 */
function updateGauge(prefix, value, max, color) {
  const pct    = Math.min(Math.max(value / max, 0), 1);
  const endDeg = GAUGE_START + pct * GAUGE_RANGE;

  // Arc fill
  const fill = document.getElementById(prefix + '-fill');
  fill.setAttribute('d', describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START, endDeg));
  fill.setAttribute('stroke', color);
  fill.style.filter = `drop-shadow(0px 0px 6px ${color})`;

  // Needle tip position
  const rad = (endDeg - 90) * Math.PI / 180;
  const needleLen = 60;
  const nx = GAUGE_CX + needleLen * Math.cos(rad);
  const ny = GAUGE_CY + needleLen * Math.sin(rad);

  const needle = document.getElementById(prefix + '-needle');
  needle.setAttribute('x2', nx.toFixed(1));
  needle.setAttribute('y2', ny.toFixed(1));
  needle.setAttribute('stroke', color);
  needle.style.filter = `drop-shadow(0px 0px 4px ${color})`;

  // Centre text
  document.getElementById(prefix + '-text').textContent = value.toFixed(0);
}

/** Choose RPM needle/arc colour based on how high the revs are. */
function rpmColor(rpm) {
  if (rpm > 7000) return '#FF2D55';  // critical red
  if (rpm > 5500) return '#FF9500';  // warning amber
  return '#00C8F0';                  // normal cyan
}

// Build all gauge track/ticks once on page load
buildGauge('rpm', 8000, [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000]);
buildGauge('spd', 240,  [0, 40,   80,   120,  160,  200,  240]);
buildGauge('replay-rpm', 8000, [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000]);
buildGauge('replay-spd', 240,  [0, 40,   80,   120,  160,  200,  240]);


/* ─────────────────────────────────────────────
   9. DASHBOARD UPDATE
   Updates gauges, metric cards, and charts to
   reflect the data at a given row index.
───────────────────────────────────────────── */
function updateDashboard(index) {
  if (!driveData.length) return;
  index = Math.min(Math.max(index, 0), driveData.length - 1);
  const row = driveData[index];

  // ── Gauges ──
  const rpm   = parseFloat(row.rpm)   || 0;
  const speed = parseFloat(row.speed) || 0;
  updateGauge('rpm', rpm,   8000, rpmColor(rpm));
  updateGauge('spd', speed, 240,  '#30D158');
  checkGaugeThreshold('rpm', rpm);
  checkGaugeThreshold('speed', speed);

  // ── Quick metric cards ──
  updateMetricCard('coolant',  row.coolant_temp,  'coolant_temp');
  updateMetricCard('throttle', row.throttle,      'throttle');
  updateMetricCard('load',     row.engine_load,   'engine_load');
  updateMetricCard('fuel',     row.fuel_rate,     'fuel_rate');
  updateMetricCard('fuel_level', row.fuel_level, 'fuel_level');
  updateMetricCard('fuel_temp', row.fuel_temp, 'fuel_temp');
  updateMetricCard('intake_temp', row.intake_temp, 'intake_temp');
  updateMetricCard('oil_temp', row.oil_temp, 'oil_temp');
  updateMetricCard('intake_air_temp', row.intake_air_temp, 'intake_air_temp');
  updateMetricCard('fuel_pressure', row.fuel_pressure, 'fuel_pressure');
  updateMetricCard('barometric_pressure', row.barometric_pressure, 'barometric_pressure');
  updateMetricCard('throttle_abs', row.throttle_abs, 'throttle_abs');
}

/**
 * Update a single metric card's value and warn/danger state.
 * cardKey: the suffix used in element IDs (e.g. 'coolant')
 * rawVal:  raw string from CSV row
 * pid:     key into PID_META and thresholds
 */
function updateMetricCard(cardKey, rawVal, pid) {
  const card     = document.getElementById('mc-' + cardKey);
  const valueEl  = document.getElementById('mv-' + cardKey);
  if (!card || !valueEl) return;

  valueEl.textContent  = formatValue(rawVal, pid);
  card.className       = 'metric-card';  // reset state classes

  const numVal   = parseFloat(rawVal);
  const thresh   = thresholds[pid];
  if (isNaN(numVal) || !thresh) return;

  if (thresh.critEnabled && numVal >= thresh.crit) {
    card.classList.add('danger');
  } else if (thresh.warnEnabled && numVal >= thresh.warn) {
    card.classList.add('warn');
  }
  
  checkGaugeThreshold(pid, numVal);
}

/** Check threshold and show toast for a specific PID */
function checkGaugeThreshold(pid, numVal) {
  const thresh = thresholds[pid];
  if (!thresh || isNaN(numVal)) return;

  if (thresh.critEnabled && numVal >= thresh.crit) {
    showToast(PID_META[pid].label, `${numVal.toFixed(1)} ${PID_META[pid].unit} — CRITICAL`, true, pid);
  } else if (thresh.warnEnabled && numVal >= thresh.warn) {
    showToast(PID_META[pid].label, `${numVal.toFixed(1)} ${PID_META[pid].unit} — Warning`, false, pid);
  }
}


/* ─────────────────────────────────────────────
   10. TOAST NOTIFICATIONS
───────────────────────────────────────────── */

/**
 * Show a toast notification.
 * Deduplicates: the same pid won't toast again within 5 seconds.
 */
function showToast(title, message, isDanger, dedupeKey) {
  const now = Date.now();
  if (activeToasts[dedupeKey] && (now - activeToasts[dedupeKey]) < 5000) return;
  activeToasts[dedupeKey] = now;

  const container = document.getElementById('toast-container');
  const toast     = document.createElement('div');
  toast.className = 'toast' + (isDanger ? ' danger' : '');
  toast.innerHTML = `
    <div class="toast-title">${isDanger ? '⛔' : '⚠'} ${title}</div>
    <div class="toast-msg">${message}</div>
  `;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

/** Generate threshold line datasets for charts */
function getThresholdDatasets(pid, length) {
  const thresh = thresholds[pid];
  const datasets = [];
  if (thresh) {
    if (thresh.critEnabled && thresh.crit != null) {
      datasets.push({
        label: 'Critical',
        data: Array(length).fill(thresh.crit),
        borderColor: '#FF2D55',
        borderWidth: 1.5,
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false,
        tension: 0
      });
    }
    if (thresh.warnEnabled && thresh.warn != null) {
      datasets.push({
        label: 'Warning',
        data: Array(length).fill(thresh.warn),
        borderColor: '#FF9500',
        borderWidth: 1.5,
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false,
        tension: 0
      });
    }
  }
  return datasets;
}


/* ─────────────────────────────────────────────
   11. LIVE CHARTS
───────────────────────────────────────────── */

/** Build all chart cards in the Live section's chart grid. */
function buildLiveCharts() {
  const grid = document.getElementById('charts-grid');
  grid.innerHTML = '';

  // Destroy any existing Chart instances to free memory
  Object.values(liveCharts).forEach(c => c.destroy());
  liveCharts = {};

  const pids  = Object.keys(PID_META).filter(pid => dataByKey[pid]);
  const times = driveData.map(r => shortTime(r.timestamp));

  pids.forEach((pid, i) => {
    const meta          = PID_META[pid];
    const sampledTimes  = downsample(times);
    const sampledData   = downsample(dataByKey[pid]);
    const color         = CHART_COLORS[i % CHART_COLORS.length];

    // Create the card HTML
    const card = document.createElement('div');
    card.className = 'chart-card';
    card.innerHTML = `
      <div class="chart-card-header">
        <div class="chart-title">${meta.label}</div>
        <div class="chart-badge">${meta.unit}</div>
      </div>
      <div class="chart-canvas-wrap">
        <canvas id="lc-${pid}" role="img" aria-label="${meta.label} over time">
          ${meta.label} data chart
        </canvas>
      </div>
    `;
    card.addEventListener('click', () => expandChart(pid));
    grid.appendChild(card);

    // Create the Chart.js instance
    const ctx = document.getElementById('lc-' + pid).getContext('2d');
    liveCharts[pid] = new Chart(ctx, {
      type: 'line',
      data: {
        labels: sampledTimes,
        datasets: [
          {
            label:           meta.label,
            data:            sampledData,
            borderColor:     color,
            backgroundColor: color + '22',
            borderWidth:     1.5,
            pointRadius:     0,
            fill:            true,
            tension:         0.3,
          },
          ...getThresholdDatasets(pid, sampledTimes.length)
        ]
      },
      options: chartOptions({ showXAxis: false })
    });
  });
}


/* ─────────────────────────────────────────────
   12. EXPANDED CHART MODAL
───────────────────────────────────────────── */

/** Open the modal and render a full-size chart for the given PID. */
function expandChart(pid) {
  const meta  = PID_META[pid];
  const color = CHART_COLORS[Object.keys(PID_META).indexOf(pid) % CHART_COLORS.length];
  const times = driveData.map(r => shortTime(r.timestamp));
  const data  = dataByKey[pid] || [];

  document.getElementById('modal-title').textContent = meta.label;
  document.getElementById('chart-modal').classList.add('open');

  // Destroy previous modal chart if any
  if (modalChart) { modalChart.destroy(); modalChart = null; }

  const ctx = document.getElementById('modal-chart').getContext('2d');
  modalChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: times,
      datasets: [
        {
          label:           meta.label,
          data:            data,
          borderColor:     color,
          backgroundColor: color + '18',
          borderWidth:     2,
          pointRadius:     0,
          fill:            true,
          tension:         0.3,
        },
        ...getThresholdDatasets(pid, times.length),
        ...(document.getElementById('sec-replay').classList.contains('active') ? [{
          label:                'Position',
          data:                 data.map((_, j) => j === replayIndex ? data[j] : null),
          borderColor:          '#FFFFFF',
          borderWidth:          2,
          pointRadius:          6,
          pointBackgroundColor: '#FFFFFF',
          showLine:             false,
        }] : [])
      ]
    },
    options: chartOptions({ showXAxis: true })
  });

  // Compute and display stats below the chart
  const stats   = computeStats(data);
  const statsEl = document.getElementById('modal-stats');
  statsEl.innerHTML = `
    <div class="modal-stat">
      <div class="modal-stat-label">Average</div>
      <div class="modal-stat-val">${stats.avg.toFixed(1)} ${meta.unit}</div>
    </div>
    <div class="modal-stat">
      <div class="modal-stat-label">Peak</div>
      <div class="modal-stat-val">${stats.max.toFixed(1)} ${meta.unit}</div>
    </div>
    <div class="modal-stat">
      <div class="modal-stat-label">Minimum</div>
      <div class="modal-stat-val">${stats.min.toFixed(1)} ${meta.unit}</div>
    </div>
    <div class="modal-stat">
      <div class="modal-stat-label">Std Dev</div>
      <div class="modal-stat-val">${stats.stddev.toFixed(1)}</div>
    </div>
  `;
}

function closeModal() {
  document.getElementById('chart-modal').classList.remove('open');
  if (modalChart) { modalChart.destroy(); modalChart = null; }
}

// Close modal when clicking the dark overlay (not the box itself)
document.getElementById('chart-modal').addEventListener('click', function(e) {
  if (e.target === this) closeModal();
});


/* ─────────────────────────────────────────────
   13. SHARED CHART.JS OPTIONS
───────────────────────────────────────────── */

/** Return a Chart.js options object. Pass { showXAxis: true/false }. */
function chartOptions({ showXAxis }) {
  return {
    responsive:          true,
    maintainAspectRatio: false,
    animation:           false,
    plugins: {
      legend: { display: false },
      tooltip: {
        mode:            'index',
        intersect:       false,
        backgroundColor: '#0E0E1A',
        borderColor:     '#2A2A45',
        borderWidth:     1,
        titleColor:      '#8888AA',
        bodyColor:       '#E8E8F0',
      }
    },
    scales: {
      x: {
        display: showXAxis,
        grid:    { color: '#1E1E35' },
        ticks:   { color: '#8888AA', font: { size: 11 }, maxTicksLimit: 12, maxRotation: 0 }
      },
      y: {
        grid:   { color: '#1E1E35' },
        ticks:  { color: '#8888AA', font: { size: 11 }, maxTicksLimit: 4 },
        border: { display: false }
      }
    }
  };
}


/* ─────────────────────────────────────────────
   14. THRESHOLDS SECTION
───────────────────────────────────────────── */

/**
 * Build the threshold editor cards.
 * Skips PIDs that have no default thresholds (e.g. engine_runtime).
 * Also initialises the thresholds object with default values.
 */
function buildThresholds() {
  const grid = document.getElementById('thresh-grid');

  // Only clear and rebuild once (they persist across CSV reloads)
  if (Object.keys(thresholds).length > 0) return;
  grid.innerHTML = '';

  Object.entries(PID_META).forEach(([pid, meta]) => {
    if (meta.warnDef == null) return;

    // Initialise threshold values
    thresholds[pid] = {
      warnEnabled: true,
      warn:        meta.warnDef,
      critEnabled: true,
      crit:        meta.critDef,
    };

    // Build the card
    const card = document.createElement('div');
    card.className = 'thresh-card';
    card.innerHTML = `
      <div class="thresh-name">
        ${meta.label} <span>(${meta.unit})</span>
      </div>

      <div class="thresh-row">
        <input type="checkbox" id="tw-${pid}" checked
               onchange="thresholds['${pid}'].warnEnabled = this.checked">
        <label class="warn-label" for="tw-${pid}">⚠ Warn at</label>
        <input type="number" id="twv-${pid}" value="${meta.warnDef}"
               oninput="thresholds['${pid}'].warn = parseFloat(this.value)">
        <span class="thresh-unit">${meta.unit}</span>
      </div>

      <div class="thresh-row">
        <input type="checkbox" id="tc-${pid}" checked
               onchange="thresholds['${pid}'].critEnabled = this.checked">
        <label class="crit-label" for="tc-${pid}">⛔ Critical at</label>
        <input type="number" id="tcv-${pid}" value="${meta.critDef}"
               oninput="thresholds['${pid}'].crit = parseFloat(this.value)">
        <span class="thresh-unit">${meta.unit}</span>
      </div>
    `;
    grid.appendChild(card);
  });
}


/* ─────────────────────────────────────────────
   15. REPLAY SECTION
───────────────────────────────────────────── */

/** Set up the Replay section UI. Called every time the tab is opened. */
function initReplay() {
  if (!driveData.length) {
    document.getElementById('replay-no-data').style.display    = 'block';
    document.getElementById('replay-content').style.display = 'none';
    return;
  }

  document.getElementById('replay-no-data').style.display    = 'none';
  document.getElementById('replay-content').style.display = 'block';

  // Set up slider range
  const slider = document.getElementById('replay-slider');
  slider.max   = driveData.length - 1;
  slider.value = replayIndex;

  // Show total duration
  const t0 = rowTimestampSeconds(driveData[0]);
  const tn = rowTimestampSeconds(driveData[driveData.length - 1]);
  document.getElementById('replay-end-label').textContent = formatTime(tn - t0);

  // Build charts and metric cards if not yet built
  if (Object.keys(replayCharts).length === 0) buildReplayUI();

  updateReplayDisplay(replayIndex);
}

/** Build the metric cards and chart grid for the Replay section. */
function buildReplayUI() {
  const metricsGrid = document.getElementById('replay-gauges-container');
  const chartsGrid  = document.getElementById('replay-charts-grid');
  
  // Clear old metric cards but keep the static gauges
  metricsGrid.querySelectorAll('.metric-card').forEach(c => c.remove());
  chartsGrid.innerHTML  = '';

  Object.values(replayCharts).forEach(c => c.destroy());
  replayCharts = {};

  const pids  = Object.keys(PID_META).filter(pid => dataByKey[pid]);
  const times = driveData.map(r => shortTime(r.timestamp));

  // Metric cards (one per PID)
  pids.forEach(pid => {
    const meta = PID_META[pid];
    const card = document.createElement('div');
    card.className = 'metric-card';
    card.innerHTML = `
      <div class="mc-label">${meta.label}</div>
      <div>
        <span class="mc-val" id="rmc-${pid}">—</span>
        <span class="mc-unit">${meta.unit}</span>
      </div>
    `;
    metricsGrid.appendChild(card);
  });

  const sampledTimes = downsample(times);

  // Chart cards (one per PID) with a moving playhead dot
  pids.forEach((pid, i) => {
    const meta  = PID_META[pid];
    const color = CHART_COLORS[i % CHART_COLORS.length];

    const card = document.createElement('div');
    card.className = 'chart-card';
    card.innerHTML = `
      <div class="chart-card-header">
        <div class="chart-title">${meta.label}</div>
        <div class="chart-badge">${meta.unit}</div>
      </div>
      <div class="chart-canvas-wrap">
        <canvas id="rc-${pid}" role="img" aria-label="${meta.label} replay">
          ${meta.label} replay chart
        </canvas>
      </div>
    `;
    card.addEventListener('click', () => expandChart(pid));
    chartsGrid.appendChild(card);

    const sampledData = downsample(dataByKey[pid]);

    const ctx = document.getElementById('rc-' + pid).getContext('2d');
    replayCharts[pid] = new Chart(ctx, {
      type: 'line',
      data: {
        labels: sampledTimes,
        datasets: [
          // Background data line
          {
            label:           meta.label,
            data:            sampledData,
            borderColor:     color,
            backgroundColor: color + '22',
            borderWidth:     1.5,
            pointRadius:     0,
            fill:            true,
            tension:         0.3,
          },
          ...getThresholdDatasets(pid, sampledTimes.length),
          // Moving playhead dot
          {
            label:                'Position',
            data:                 sampledData.map((_, j) => j === 0 ? sampledData[0] : null),
            borderColor:          '#FFFFFF',
            borderWidth:          2,
            pointRadius:          6,
            pointBackgroundColor: '#FFFFFF',
            showLine:             false,
          }
        ]
      },
      options: chartOptions({ showXAxis: false })
    });
  });
}

/** Update all replay UI elements to reflect the row at a given index. */
function updateReplayDisplay(index) {
  replayIndex = Math.min(Math.max(Math.round(index), 0), driveData.length - 1);
  document.getElementById('replay-slider').value = replayIndex;

  // Update time label
  const t0  = rowTimestampSeconds(driveData[0]);
  const now = rowTimestampSeconds(driveData[replayIndex]);
  document.getElementById('replay-time-label').textContent = formatTime(now - t0);

  // Update metric card values
  const row = driveData[replayIndex];
  Object.keys(PID_META).filter(pid => dataByKey[pid]).forEach(pid => {
    const el = document.getElementById('rmc-' + pid);
    if (el) el.textContent = formatValue(row[pid], pid);
    
    // Check threshold for toast
    checkGaugeThreshold(pid, parseFloat(row[pid]));
  });

  // Update gauges
  const rpm = parseFloat(row.rpm) || 0;
  const speed = parseFloat(row.speed) || 0;
  updateGauge('replay-rpm', rpm, 8000, rpmColor(rpm));
  updateGauge('replay-spd', speed, 240, '#30D158');

  // Move the playhead dot on each chart
  const step        = Math.max(1, Math.floor(driveData.length / 200));
  const sampledIdx  = Math.round(replayIndex / step);

  Object.entries(replayCharts).forEach(([pid, chart]) => {
    const sampledData = downsample(dataByKey[pid]);
    const dsPos = chart.data.datasets.find(d => d.label === 'Position');
    if (dsPos) {
      dsPos.data = sampledData.map((v, j) => j === sampledIdx ? v : null);
      chart.update('none');  // 'none' = no animation, fast
    }
  });

  // Also update modalChart if open and in replay
  if (modalChart && document.getElementById('sec-replay').classList.contains('active')) {
    const dsPos = modalChart.data.datasets.find(d => d.label === 'Position');
    if (dsPos) {
      const expandedPid = Object.keys(PID_META).find(pid => PID_META[pid].label === modalChart.data.datasets[0].label);
      if (expandedPid) {
        dsPos.data = dataByKey[expandedPid].map((v, j) => j === replayIndex ? v : null);
        modalChart.update('none');
      }
    }
  }
}

/** Called by the slider's oninput. */
function seekReplay(value) {
  updateReplayDisplay(parseInt(value));
}

/** Toggle play/pause for the replay. */
function togglePlay() {
  replayPlaying = !replayPlaying;
  const btn = document.getElementById('play-btn');
  btn.textContent = replayPlaying ? '⏸' : '▶';
  btn.style.paddingLeft = replayPlaying ? '0' : '3px';
  if (replayPlaying) tickReplay();
  else clearTimeout(replayTimer);
}

/** Advance one frame and schedule the next tick. */
function tickReplay() {
  if (!replayPlaying) return;

  // Stop at the end
  if (replayIndex >= driveData.length - 1) {
    replayPlaying = false;
    document.getElementById('play-btn').textContent = '▶';
    return;
  }

  updateReplayDisplay(replayIndex + 1);

  // 500ms per row at 1× speed (each CSV row is ~0.5s of real time)
  const interval = 500 / replaySpeed;
  replayTimer = setTimeout(tickReplay, interval);
}

/** Set playback speed and highlight the active speed button. */
function setSpeed(speed) {
  replaySpeed = speed;
  document.querySelectorAll('.speed-btn').forEach(btn => {
    btn.classList.toggle('active', parseFloat(btn.textContent) === speed);
  });
}


/* ─────────────────────────────────────────────
   16. COMPARE SECTION
───────────────────────────────────────────── */

/** Trigger the file picker for a given drive slot ('A' or 'B'). */
function loadCompareFile(slot) {
  document.getElementById('cmp-' + slot.toLowerCase() + '-input').click();
}

/** Read and parse the CSV chosen for drive slot A or B. */
function readCompareFile(slot, input) {
  const file = input.files[0];
  if (!file) return;

  cmpData.name[slot] = file.name;
  document.getElementById('cmp-' + slot.toLowerCase() + '-name').textContent = file.name;

  const reader = new FileReader();
  reader.onload = e => {
    const parsed = parseCSV(e.target.result);
    const dbk    = {};

    Object.keys(PID_META).forEach(pid => {
      if (parsed.headers.includes(pid)) {
        dbk[pid] = parsed.rows.map(r => parseFloat(r[pid]) || 0);
      }
    });

    cmpData[slot] = { rows: parsed.rows, dataByKey: dbk };

    // Only build the comparison UI once both files are loaded
    if (cmpData.A && cmpData.B) buildCompare();
  };
  reader.readAsText(file);
}

/** Render the comparison charts and stats table. */
function buildCompare() {
  document.getElementById('cmp-empty').style.display   = 'none';
  document.getElementById('cmp-results').style.display = 'block';

  // Update column headers in the stats table
  document.getElementById('cth-a').textContent = cmpData.name.A || 'Drive A';
  document.getElementById('cth-b').textContent = cmpData.name.B || 'Drive B';

  // Destroy any existing compare charts
  Object.values(cmpCharts).forEach(c => c.destroy());
  cmpCharts = {};

  const wrap = document.getElementById('cmp-charts-wrap');
  wrap.innerHTML = '';

  const pids = Object.keys(PID_META).filter(
    pid => cmpData.A.dataByKey[pid] || cmpData.B.dataByKey[pid]
  );

  // ── Charts ──
  pids.forEach((pid, i) => {
    const meta  = PID_META[pid];
    const dA    = downsample(cmpData.A.dataByKey[pid] || []);
    const dB    = downsample(cmpData.B.dataByKey[pid] || []);
    const len   = Math.max(dA.length, dB.length);
    const labels = Array.from({ length: len }, (_, j) => j);

    const card = document.createElement('div');
    card.className = 'chart-card';
    card.style.cursor = 'default';
    card.innerHTML = `
      <div class="chart-card-header">
        <div class="chart-title">${meta.label}</div>
        <div class="chart-badge">${meta.unit}</div>
      </div>
      <div class="chart-canvas-wrap medium">
        <canvas id="cc-${pid}" role="img" aria-label="${meta.label} comparison between Drive A and Drive B">
          Comparison chart for ${meta.label}
        </canvas>
      </div>
      <div class="compare-legend">
        <span class="compare-legend-item">
          <span class="compare-legend-line" style="background:#00C8F0;"></span>
          ${cmpData.name.A || 'Drive A'}
        </span>
        <span class="compare-legend-item">
          <span class="compare-legend-line" style="background:#FF9500; border-top:2px dashed #FF9500;"></span>
          ${cmpData.name.B || 'Drive B'}
        </span>
      </div>
    `;
    wrap.appendChild(card);

    const ctx = document.getElementById('cc-' + pid).getContext('2d');
    cmpCharts[pid] = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label:           cmpData.name.A || 'Drive A',
            data:            dA,
            borderColor:     '#00C8F0',
            backgroundColor: '#00C8F022',
            borderWidth:     2,
            pointRadius:     0,
            fill:            false,
            tension:         0.3,
          },
          {
            label:           cmpData.name.B || 'Drive B',
            data:            dB,
            borderColor:     '#FF9500',
            backgroundColor: '#FF950022',
            borderWidth:     2,
            borderDash:      [5, 4],
            pointRadius:     0,
            fill:            false,
            tension:         0.3,
          },
          ...getThresholdDatasets(pid, labels.length)
        ]
      },
      options: chartOptions({ showXAxis: false })
    });
  });

  // ── Stats table ──
  const tbody = document.getElementById('cmp-tbody');
  tbody.innerHTML = '';

  pids.forEach(pid => {
    const meta   = PID_META[pid];
    const statsA = computeStats(cmpData.A.dataByKey[pid] || []);
    const statsB = computeStats(cmpData.B.dataByKey[pid] || []);
    const diff   = statsB.avg - statsA.avg;
    const diffStr = (diff >= 0 ? '+' : '') + diff.toFixed(1);

    // Decide if higher or lower average is "better" for this PID
    const higherIsBetter = ['rpm', 'speed', 'throttle'].includes(pid);
    let diffClass;
    if (diff === 0)              diffClass = 'neutral';
    else if (higherIsBetter)     diffClass = diff > 0 ? 'better' : 'worse';
    else                         diffClass = diff < 0 ? 'better' : 'worse';

    tbody.innerHTML += `
      <tr>
        <td class="label-cell">${meta.label}</td>
        <td>Avg ${statsA.avg.toFixed(1)} / Peak ${statsA.max.toFixed(1)} ${meta.unit}</td>
        <td>Avg ${statsB.avg.toFixed(1)} / Peak ${statsB.max.toFixed(1)} ${meta.unit}</td>
        <td class="${diffClass}">${diffStr} ${meta.unit}</td>
      </tr>
    `;
  });
}


/* ─────────────────────────────────────────────
   17. INITIALISATION
───────────────────────────────────────────── */

// Build threshold controls with default values immediately on load,
// so the Thresholds tab is usable even before a CSV is loaded.
buildThresholds();
