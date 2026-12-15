const POLLUTANT_ORDER = [
  "HCHO (ppm)",
  "TVOC (mg/m³)",
  "PM2.5 (µg/m³)",
  "PM10 (µg/m³)",
  "CO (mg/m³)",
  "CO2 (ppm)",
];

const QUADRANT_INFO = {
  HH: { label: "High-High (HH)", color: "#e11d48", bg: "bg-rose-100 text-rose-800" },
  LL: { label: "Low-Low (LL)", color: "#0284c7", bg: "bg-sky-100 text-sky-800" },
  HL: { label: "High-Low (HL)", color: "#d97706", bg: "bg-amber-100 text-amber-800" },
  LH: { label: "Low-High (LH)", color: "#7c3aed", bg: "bg-violet-100 text-violet-800" },
};

const COLOR_STOPS = [
  [16, 185, 129],  // Emerald (#10b981)
  [245, 158, 11],  // Amber   (#f59e0b)
  [249, 115, 22],  // Orange  (#f97316)
  [225, 29, 72],   // Rose    (#e11d48)
];

const state = {
  meta: null,
  analysis: null,
  parameter: "PM2.5 (µg/m³)",
  weightType: "knn",
  k: 5,
  distanceKm: 2.5,
  idwGlobal: false,
  idwPower: 1,
  rowStandardize: true,
  intensitas: "Semua",
  kelurahan: "Semua",
  colorMode: "value", // "value" | "quadrant"
  markerByIndex: new Map(),
};

let map = null;
let markersLayer = null;
let legendControl = null;
let scatterChart = null;
let analyzeAbortController = null;
let debounceTimer = null;

// --- Utility Helpers ---

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatNum(val, digits = 4) {
  if (val === null || val === undefined || Number.isNaN(val)) return "-";
  return Number(val).toFixed(digits);
}

function formatPValue(p) {
  if (p === null || p === undefined || Number.isNaN(p)) return "-";
  if (p < 0.0001) return p.toExponential(2);
  return p.toFixed(4);
}

function formatPollutantVal(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return "-";
  if (Math.abs(num) < 1) return num.toFixed(3);
  if (Math.abs(num) < 10) return num.toFixed(2);
  return num.toFixed(1);
}

function interpolateValueColor(t) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (COLOR_STOPS.length - 1);
  const idx = Math.min(Math.floor(scaled), COLOR_STOPS.length - 2);
  const frac = scaled - idx;
  const c0 = COLOR_STOPS[idx];
  const c1 = COLOR_STOPS[idx + 1];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * frac);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * frac);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * frac);
  return `rgb(${r}, ${g}, ${b})`;
}

function showAlert(message, type = "error") {
  const banner = document.getElementById("alert-banner");
  const box = document.getElementById("alert-box");
  const text = document.getElementById("alert-text");

  box.className = "rounded-xl px-4 py-3 text-sm font-medium flex items-center justify-between gap-3 border";
  if (type === "success") {
    box.classList.add("bg-teal-50", "border-teal-200", "text-teal-900");
  } else {
    box.classList.add("bg-rose-50", "border-rose-200", "text-rose-900");
  }
  text.textContent = message;
  banner.classList.remove("hidden");
}

function hideAlert() {
  document.getElementById("alert-banner").classList.add("hidden");
}

// --- Leaflet Map Setup ---

function initMap(centerLat = 1.485, centerLng = 124.845) {
  map = L.map("map", {
    center: [centerLat, centerLng],
    zoom: 13,
    zoomControl: true,
  });

  const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  });

  const satellite = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 19,
      attribution: "Tiles &copy; Esri",
    }
  );

  const dark = L.tileLayer(
    "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
    {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap &copy; CARTO",
    }
  );

  const light = L.tileLayer(
    "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
    {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap &copy; CARTO",
    }
  );

  osm.addTo(map);

  L.control
    .layers(
      {
        "OpenStreetMap": osm,
        "Satellite (Esri)": satellite,
        "Dark Mode": dark,
        "Light Clean": light,
      },
      null,
      { position: "topright" }
    )
    .addTo(map);

  markersLayer = L.layerGroup().addTo(map);

  legendControl = L.control({ position: "bottomright" });
  legendControl.onAdd = () => {
    const div = L.DomUtil.create("div", "map-legend-box");
    div.id = "map-legend-content";
    return div;
  };
  legendControl.addTo(map);
}

function buildPopupHtml(point, activeParam) {
  const qInfo = QUADRANT_INFO[point.quadrant] || QUADRANT_INFO.HH;
  const intensitasBadge =
    point.intensitas === "Tinggi"
      ? "bg-rose-100 text-rose-800"
      : "bg-emerald-100 text-emerald-800";

  const rowsHtml = POLLUTANT_ORDER.map((param) => {
    const isActive = param === activeParam;
    const val = formatPollutantVal(point.values[param]);
    return `
      <div class="flex items-center justify-between px-2 py-1 rounded ${
        isActive ? "bg-teal-50 border border-teal-200 font-bold text-teal-900" : "bg-slate-50 text-slate-700"
      }">
        <span class="text-[11px] truncate mr-2">${escapeHtml(param)}</span>
        <span class="font-mono-num text-[11px]">${val}</span>
      </div>
    `;
  }).join("");

  return `
    <div class="text-slate-800">
      <div class="bg-slate-900 text-white px-3.5 py-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-xs leading-snug">${escapeHtml(point.kelurahan)}</span>
          <span class="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 shrink-0">#${point.no} • ${escapeHtml(point.kode_titik)}</span>
        </div>
        <div class="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
          <span class="px-1.5 py-0.5 rounded font-semibold ${intensitasBadge}">Intensitas ${escapeHtml(point.intensitas)}</span>
          <span class="px-1.5 py-0.5 rounded font-semibold ${qInfo.bg}">${qInfo.label}</span>
        </div>
      </div>

      <div class="p-3 space-y-2.5 bg-white">
        <div class="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600 border-b border-slate-100 pb-2">
          <div>
            <span class="block text-[10px] text-slate-400 uppercase font-semibold">Koordinat</span>
            <span class="font-mono-num text-slate-800">${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</span>
          </div>
          <div>
            <span class="block text-[10px] text-slate-400 uppercase font-semibold">Tanggal Record</span>
            <span class="font-mono-num text-slate-800">${escapeHtml(point.tanggal)}</span>
          </div>
        </div>

        <div class="flex items-center justify-between gap-3 text-[11px] bg-slate-50 rounded px-2 py-1 border border-slate-200/70">
          <span>Std. Value (z): <strong class="font-mono-num">${point.z.toFixed(3)}</strong></span>
          <span>Spatial Lag (Wz): <strong class="font-mono-num">${point.wz.toFixed(3)}</strong></span>
        </div>

        <div class="space-y-1">
          <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Parameter Kualitas Udara</div>
          <div class="grid grid-cols-1 gap-1">${rowsHtml}</div>
        </div>
      </div>
    </div>
  `;
}

function updateLegend(data) {
  const el = document.getElementById("map-legend-content");
  if (!el) return;

  if (state.colorMode === "quadrant") {
    el.innerHTML = `
      <div class="font-bold text-slate-900 mb-1.5">Kuadran Moran's I</div>
      <div class="space-y-1">
        ${Object.entries(QUADRANT_INFO)
          .map(
            ([key, info]) => `
            <div class="flex items-center justify-between gap-3">
              <span class="inline-flex items-center gap-1.5">
                <span class="w-2.5 h-2.5 rounded-full inline-block" style="background:${info.color}"></span>
                <span>${info.label}</span>
              </span>
              <span class="font-mono-num font-semibold">${data.quadrant_counts[key] ?? 0}</span>
            </div>`
          )
          .join("")}
      </div>
    `;
    return;
  }

  const min = data.stats.min;
  const max = data.stats.max;
  const mid = (min + max) / 2;
  const unit = data.parameter_meta.unit;

  el.innerHTML = `
    <div class="font-bold text-slate-900 mb-1">${escapeHtml(data.parameter)}</div>
    <div class="h-2.5 w-full rounded-full mb-1" style="background: linear-gradient(90deg, rgb(16,185,129), rgb(245,158,11), rgb(249,115,22), rgb(225,29,72));"></div>
    <div class="flex justify-between font-mono-num text-[10.5px] text-slate-700 font-semibold">
      <span>${formatPollutantVal(min)}</span>
      <span>${formatPollutantVal(mid)}</span>
      <span>${formatPollutantVal(max)} ${escapeHtml(unit)}</span>
    </div>
    <div class="text-[10px] text-slate-500 mt-1">Ukuran &amp; warna marker mengikuti nilai polutan</div>
  `;
}

function renderMapMarkers(data, shouldFitBounds = false) {
  markersLayer.clearLayers();
  state.markerByIndex.clear();

  const points = data.points;
  const minVal = data.stats.min;
  const maxVal = data.stats.max;
  const span = maxVal - minVal || 1;

  // Group co-located coordinates so overlapping markers are still individually clickable
  const coordSeen = new Map();
  const bounds = [];

  points.forEach((pt, idx) => {
    const coordKey = `${pt.lat.toFixed(6)},${pt.lng.toFixed(6)}`;
    const dupCount = coordSeen.get(coordKey) || 0;
    coordSeen.set(coordKey, dupCount + 1);

    let renderLat = pt.lat;
    let renderLng = pt.lng;
    if (dupCount > 0) {
      const angle = (dupCount * 2.39996); // golden angle spiral (~4m offset)
      const radiusDeg = 0.00004 * Math.sqrt(dupCount);
      renderLat += radiusDeg * Math.sin(angle);
      renderLng += radiusDeg * Math.cos(angle);
    }

    const norm = Math.max(0, Math.min(1, (pt.value - minVal) / span));
    const radius = 5 + norm * 8;
    const fillColor =
      state.colorMode === "quadrant"
        ? (QUADRANT_INFO[pt.quadrant]?.color || "#0f766e")
        : interpolateValueColor(norm);

    const marker = L.circleMarker([renderLat, renderLng], {
      radius,
      fillColor,
      color: "#0f172a",
      weight: 1,
      opacity: 0.75,
      fillOpacity: 0.86,
    });

    marker.bindTooltip(
      `<strong>${escapeHtml(pt.kelurahan)}</strong> (${escapeHtml(pt.kode_titik)})<br>${escapeHtml(data.parameter_meta.short)}: <b>${formatPollutantVal(pt.value)} ${escapeHtml(data.parameter_meta.unit)}</b>`,
      { direction: "top", offset: [0, -4] }
    );

    marker.bindPopup(buildPopupHtml(pt, data.parameter), { maxWidth: 320 });
    marker.addTo(markersLayer);
    state.markerByIndex.set(idx, marker);
    bounds.push([renderLat, renderLng]);
  });

  updateLegend(data);

  if (shouldFitBounds && bounds.length > 0) {
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 15 });
  }
}

// --- Chart.js Moran Scatter Plot ---

const moranQuadrantPlugin = {
  id: "moranQuadrantPlugin",
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart;
    if (!chartArea || !scales.x || !scales.y) return;

    const xZero = scales.x.getPixelForValue(0);
    const yZero = scales.y.getPixelForValue(0);

    ctx.save();
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);

    if (xZero >= chartArea.left && xZero <= chartArea.right) {
      ctx.beginPath();
      ctx.moveTo(xZero, chartArea.top);
      ctx.lineTo(xZero, chartArea.bottom);
      ctx.stroke();
    }

    if (yZero >= chartArea.top && yZero <= chartArea.bottom) {
      ctx.beginPath();
      ctx.moveTo(chartArea.left, yZero);
      ctx.lineTo(chartArea.right, yZero);
      ctx.stroke();
    }
    ctx.restore();
  },
  afterDatasetsDraw(chart) {
    const { ctx, chartArea } = chart;
    if (!chartArea) return;

    ctx.save();
    ctx.font = "700 11px 'Plus Jakarta Sans', sans-serif";
    const pad = 8;

    ctx.fillStyle = "rgba(225, 29, 72, 0.85)";
    ctx.textAlign = "right";
    ctx.fillText("High-High (HH)", chartArea.right - pad, chartArea.top + 16);

    ctx.fillStyle = "rgba(124, 58, 237, 0.85)";
    ctx.textAlign = "left";
    ctx.fillText("Low-High (LH)", chartArea.left + pad, chartArea.top + 16);

    ctx.fillStyle = "rgba(217, 119, 6, 0.85)";
    ctx.textAlign = "right";
    ctx.fillText("High-Low (HL)", chartArea.right - pad, chartArea.bottom - 8);

    ctx.fillStyle = "rgba(2, 132, 199, 0.85)";
    ctx.textAlign = "left";
    ctx.fillText("Low-Low (LL)", chartArea.left + pad, chartArea.bottom - 8);

    ctx.restore();
  },
};

function renderScatterPlot(data) {
  const ctx = document.getElementById("moran-scatter-chart").getContext("2d");

  const grouped = { HH: [], LL: [], HL: [], LH: [] };
  data.points.forEach((pt, idx) => {
    grouped[pt.quadrant]?.push({
      x: pt.z,
      y: pt.wz,
      point: pt,
      idx,
    });
  });

  const { slope, intercept, min_z, max_z } = data.regression;
  const padZ = Math.max(0.3, (max_z - min_z) * 0.06);
  const lineStart = min_z - padZ;
  const lineEnd = max_z + padZ;

  const datasets = [
    {
      label: "High-High (HH)",
      data: grouped.HH,
      backgroundColor: "rgba(225, 29, 72, 0.78)",
      borderColor: "#9f1239",
      borderWidth: 1,
      pointRadius: 4.2,
      pointHoverRadius: 6.5,
    },
    {
      label: "Low-Low (LL)",
      data: grouped.LL,
      backgroundColor: "rgba(2, 132, 199, 0.78)",
      borderColor: "#075985",
      borderWidth: 1,
      pointRadius: 4.2,
      pointHoverRadius: 6.5,
    },
    {
      label: "High-Low (HL)",
      data: grouped.HL,
      backgroundColor: "rgba(217, 119, 6, 0.78)",
      borderColor: "#92400e",
      borderWidth: 1,
      pointRadius: 4.2,
      pointHoverRadius: 6.5,
    },
    {
      label: "Low-High (LH)",
      data: grouped.LH,
      backgroundColor: "rgba(124, 58, 237, 0.78)",
      borderColor: "#5b21b6",
      borderWidth: 1,
      pointRadius: 4.2,
      pointHoverRadius: 6.5,
    },
    {
      type: "line",
      label: `Garis Regresi (Slope = ${slope.toFixed(4)})`,
      data: [
        { x: lineStart, y: slope * lineStart + intercept },
        { x: lineEnd, y: slope * lineEnd + intercept },
      ],
      borderColor: "#0f172a",
      borderWidth: 2,
      pointRadius: 0,
      fill: false,
      tension: 0,
    },
  ];

  if (scatterChart) {
    scatterChart.destroy();
  }

  scatterChart = new Chart(ctx, {
    type: "scatter",
    data: { datasets },
    plugins: [moranQuadrantPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220 },
      onClick: (_event, elements) => {
        if (!elements.length) return;
        const el = elements[0];
        const raw = scatterChart.data.datasets[el.datasetIndex]?.data[el.index];
        if (!raw || raw.idx === undefined) return;
        const marker = state.markerByIndex.get(raw.idx);
        if (marker && map) {
          map.setView(marker.getLatLng(), Math.max(map.getZoom(), 15), { animate: true });
          marker.openPopup();
        }
      },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            boxWidth: 10,
            font: { size: 10.5, family: "'Plus Jakarta Sans', sans-serif" },
          },
        },
        tooltip: {
          callbacks: {
            label(context) {
              const raw = context.raw;
              if (!raw.point) {
                return `Regresi Moran's I (Slope = ${slope.toFixed(4)})`;
              }
              const p = raw.point;
              return [
                `${p.kelurahan} (${p.kode_titik}, ${p.intensitas})`,
                `${data.parameter_meta.short}: ${formatPollutantVal(p.value)} ${data.parameter_meta.unit}`,
                `z = ${p.z.toFixed(3)}, Wz = ${p.wz.toFixed(3)} [${p.quadrant}]`,
              ];
            },
          },
        },
      },
      scales: {
        x: {
          title: {
            display: true,
            text: `Standardized ${data.parameter_meta.short} (z)`,
            font: { size: 11.5, weight: "bold" },
          },
          grid: { color: "#f1f5f9" },
        },
        y: {
          title: {
            display: true,
            text: "Spatial Lag (Wz)",
            font: { size: 11.5, weight: "bold" },
          },
          grid: { color: "#f1f5f9" },
        },
      },
    },
  });
}

// --- Summary Cards, Interpretation & Table ---

function renderStatsAndInterpretation(data) {
  const m = data.moran;
  const unit = data.parameter_meta.unit;

  document.getElementById("kpi-moran-i").textContent = formatNum(m.I, 4);
  document.getElementById("kpi-expected-i").textContent = formatNum(m.EI, 4);
  document.getElementById("kpi-z-score").textContent = formatNum(m.z_score, 4);
  document.getElementById("kpi-p-value").textContent = formatPValue(m.p_value);
  document.getElementById("kpi-p-sim").textContent = `p-sim (999 perm): ${formatNum(m.p_sim, 4)}`;

  document.getElementById("scatter-slope-val").textContent = formatNum(data.regression.slope, 4);
  document.getElementById("q-hh").textContent = data.quadrant_counts.HH;
  document.getElementById("q-ll").textContent = data.quadrant_counts.LL;
  document.getElementById("q-hl").textContent = data.quadrant_counts.HL;
  document.getElementById("q-lh").textContent = data.quadrant_counts.LH;

  document.getElementById("stat-n-points").textContent = `${data.dataset.filtered_rows} / ${data.dataset.total_rows} titik`;
  document.getElementById("stat-mean-median").textContent = `${formatPollutantVal(data.stats.mean)} / ${formatPollutantVal(data.stats.median)} ${unit}`;
  document.getElementById("stat-min-max").textContent = `${formatPollutantVal(data.stats.min)} – ${formatPollutantVal(data.stats.max)} ${unit}`;
  document.getElementById("stat-mean-neighbors").textContent = `${data.weights.mean_neighbors.toFixed(1)} titik`;

  const card = document.getElementById("interpretation-card");
  const badge = document.getElementById("pattern-badge");

  card.className = "rounded-2xl border p-4 shadow-sm transition-colors";
  badge.className = "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold";

  if (m.pattern_code === "clustered") {
    card.classList.add("bg-teal-50/70", "border-teal-200");
    badge.classList.add("bg-teal-600", "text-white");
  } else if (m.pattern_code === "dispersed") {
    card.classList.add("bg-amber-50/70", "border-amber-200");
    badge.classList.add("bg-amber-600", "text-white");
  } else {
    card.classList.add("bg-slate-50", "border-slate-200");
    badge.classList.add("bg-slate-600", "text-white");
  }

  badge.textContent = m.pattern;
  document.getElementById("interpretation-text").textContent = m.interpretation;

  const islandNote =
    data.weights.n_islands > 0
      ? ` • ⚠ ${data.weights.n_islands} titik terisolasi (tanpa tetangga)`
      : "";
  const stdNote = data.weights.row_standardize ? "Row-standardized" : "Non-standardized";
  document.getElementById("weight-summary-chip").textContent =
    `${data.weights.label} • ${stdNote}${islandNote}`;
}

function renderSummaryTable(data) {
  const tbody = document.getElementById("summary-table-body");
  tbody.innerHTML = data.summary_all
    .map((row) => {
      const isActive = row.parameter === data.parameter;
      let badgeClass = "bg-slate-100 text-slate-700";
      if (row.pattern_code === "clustered") badgeClass = "bg-teal-100 text-teal-800";
      else if (row.pattern_code === "dispersed") badgeClass = "bg-amber-100 text-amber-800";

      return `
        <tr
          data-param="${escapeHtml(row.parameter)}"
          class="cursor-pointer transition ${
            isActive ? "bg-teal-50/80 font-semibold" : "hover:bg-slate-50"
          }"
        >
          <td class="py-2.5 px-3 text-slate-900">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full ${isActive ? "bg-teal-600" : "bg-slate-300"}"></span>
              <span>${escapeHtml(row.parameter)}</span>
            </div>
          </td>
          <td class="py-2.5 px-3 text-right font-mono-num text-slate-900">${formatNum(row.I, 4)}</td>
          <td class="py-2.5 px-3 text-right font-mono-num text-slate-600">${formatNum(row.EI, 4)}</td>
          <td class="py-2.5 px-3 text-right font-mono-num text-sky-700">${formatNum(row.z_score, 4)}</td>
          <td class="py-2.5 px-3 text-right font-mono-num text-teal-700">${formatPValue(row.p_value)}</td>
          <td class="py-2.5 px-3 text-right font-mono-num text-slate-700">
            ${formatPollutantVal(row.mean)} ± ${formatPollutantVal(row.std)}
          </td>
          <td class="py-2.5 px-3">
            <span class="inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold ${badgeClass}">
              ${escapeHtml(row.pattern)}
            </span>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("tr[data-param]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const nextParam = tr.getAttribute("data-param");
      if (nextParam && nextParam !== state.parameter) {
        state.parameter = nextParam;
        document.getElementById("select-parameter").value = nextParam;
        updateParameterDescription();
        fetchAnalysis(false);
      }
    });
  });
}

// --- API & State Synchronization ---

function updateParameterDescription() {
  const info = state.meta?.pollutants?.find((p) => p.key === state.parameter);
  document.getElementById("parameter-desc").textContent = info
    ? `${info.name} (satuan: ${info.unit})`
    : "";
}

function populateControlsFromMeta(meta) {
  state.meta = meta;
  document.getElementById("dataset-badge").textContent =
    `${meta.filename} (${meta.total_rows} titik)`;
  document.getElementById("btn-reset-dataset").classList.toggle("hidden", meta.is_default);

  const paramSelect = document.getElementById("select-parameter");
  paramSelect.innerHTML = meta.pollutants
    .map((p) => `<option value="${escapeHtml(p.key)}">${escapeHtml(p.key)}</option>`)
    .join("");
  if (!meta.pollutants.some((p) => p.key === state.parameter)) {
    state.parameter = meta.pollutants[0].key;
  }
  paramSelect.value = state.parameter;
  updateParameterDescription();

  const intSelect = document.getElementById("select-intensitas");
  intSelect.innerHTML =
    `<option value="Semua">Semua Intensitas</option>` +
    meta.intensitas
      .map((i) => `<option value="${escapeHtml(i)}">${escapeHtml(i)}</option>`)
      .join("");
  intSelect.value = state.intensitas;

  const kelSelect = document.getElementById("select-kelurahan");
  kelSelect.innerHTML =
    `<option value="Semua">Semua Desa/Kelurahan (${meta.kelurahan.length})</option>` +
    meta.kelurahan
      .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)}</option>`)
      .join("");
  if (!meta.kelurahan.includes(state.kelurahan)) {
    state.kelurahan = "Semua";
  }
  kelSelect.value = state.kelurahan;
}

async function fetchMeta() {
  const res = await fetch("/api/dataset/meta");
  if (!res.ok) throw new Error("Gagal memuat metadata dataset.");
  const meta = await res.json();
  populateControlsFromMeta(meta);
  return meta;
}

async function fetchAnalysis(shouldFitBounds = false) {
  if (analyzeAbortController) {
    analyzeAbortController.abort();
  }
  analyzeAbortController = new AbortController();

  const loadingPill = document.getElementById("loading-pill");
  loadingPill.classList.remove("hidden");

  const effectiveDistance =
    state.weightType === "idw" && state.idwGlobal ? 0 : state.distanceKm;

  const params = new URLSearchParams({
    parameter: state.parameter,
    weight_type: state.weightType,
    k: String(state.k),
    distance_km: String(effectiveDistance),
    idw_power: String(state.idwPower),
    row_standardize: String(state.rowStandardize),
    intensitas: state.intensitas,
    kelurahan: state.kelurahan,
  });

  try {
    const res = await fetch(`/api/analyze?${params.toString()}`, {
      signal: analyzeAbortController.signal,
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.detail || "Terjadi kesalahan saat menghitung Global Moran's I.");
    }

    hideAlert();
    state.analysis = payload;
    renderStatsAndInterpretation(payload);
    renderMapMarkers(payload, shouldFitBounds);
    renderScatterPlot(payload);
    renderSummaryTable(payload);
  } catch (err) {
    if (err.name === "AbortError") return;
    showAlert(err.message, "error");
  } finally {
    loadingPill.classList.add("hidden");
  }
}

function scheduleAnalysis(shouldFitBounds = false) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => fetchAnalysis(shouldFitBounds), 120);
}

function updateWeightUI() {
  document.querySelectorAll(".weight-tab").forEach((btn) => {
    const active = btn.getAttribute("data-weight") === state.weightType;
    btn.className = active
      ? "weight-tab py-1.5 px-2 rounded-lg text-xs font-bold transition bg-white text-teal-700 shadow-sm"
      : "weight-tab py-1.5 px-2 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition";
  });

  const isKnn = state.weightType === "knn";
  const isIdw = state.weightType === "idw";

  document.getElementById("ctrl-knn").classList.toggle("hidden", !isKnn);
  document.getElementById("ctrl-distance").classList.toggle("hidden", isKnn);
  document.getElementById("ctrl-idw-power").classList.toggle("hidden", !isIdw);
  document.getElementById("idw-global-wrap").classList.toggle("hidden", !isIdw);

  document.getElementById("distance-title").textContent = isIdw
    ? "Cutoff Jarak IDW (Haversine)"
    : "Radius Fixed Distance Band";

  const rangeDist = document.getElementById("range-distance");
  const disabledDist = isIdw && state.idwGlobal;
  rangeDist.disabled = disabledDist;
  rangeDist.classList.toggle("opacity-40", disabledDist);

  if (disabledDist) {
    document.getElementById("label-distance").textContent = "Semua Titik";
    document.getElementById("label-distance-meters").textContent = "Tanpa batas radius";
  } else {
    document.getElementById("label-distance").textContent = `${state.distanceKm.toFixed(2)} km`;
    document.getElementById("label-distance-meters").textContent =
      `Setara ${Math.round(state.distanceKm * 1000).toLocaleString("id-ID")} m`;
  }
}

function bindEvents() {
  document.getElementById("alert-close").addEventListener("click", hideAlert);

  document.getElementById("select-parameter").addEventListener("change", (e) => {
    state.parameter = e.target.value;
    updateParameterDescription();
    fetchAnalysis(false);
  });

  document.querySelectorAll(".weight-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.weightType = btn.getAttribute("data-weight");
      updateWeightUI();
      fetchAnalysis(false);
    });
  });

  const rangeK = document.getElementById("range-k");
  const inputK = document.getElementById("input-k");
  const syncK = (raw) => {
    const val = Math.max(1, Math.min(100, parseInt(raw, 10) || 5));
    state.k = val;
    rangeK.value = String(Math.min(30, val));
    inputK.value = String(val);
    document.getElementById("label-k").textContent = `k = ${val}`;
    scheduleAnalysis(false);
  };
  rangeK.addEventListener("input", (e) => syncK(e.target.value));
  inputK.addEventListener("change", (e) => syncK(e.target.value));

  document.getElementById("range-distance").addEventListener("input", (e) => {
    state.distanceKm = parseFloat(e.target.value);
    updateWeightUI();
    scheduleAnalysis(false);
  });

  document.getElementById("check-idw-global").addEventListener("change", (e) => {
    state.idwGlobal = e.target.checked;
    updateWeightUI();
    fetchAnalysis(false);
  });

  document.getElementById("select-idw-power").addEventListener("change", (e) => {
    state.idwPower = parseFloat(e.target.value);
    fetchAnalysis(false);
  });

  document.getElementById("check-row-std").addEventListener("change", (e) => {
    state.rowStandardize = e.target.checked;
    fetchAnalysis(false);
  });

  document.getElementById("select-intensitas").addEventListener("change", (e) => {
    state.intensitas = e.target.value;
    fetchAnalysis(true);
  });

  document.getElementById("select-kelurahan").addEventListener("change", (e) => {
    state.kelurahan = e.target.value;
    fetchAnalysis(true);
  });

  document.querySelectorAll(".color-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.colorMode = btn.getAttribute("data-colormode");
      document.querySelectorAll(".color-mode-btn").forEach((b) => {
        const active = b.getAttribute("data-colormode") === state.colorMode;
        b.className = active
          ? "color-mode-btn py-1.5 px-2 rounded-lg text-xs font-bold bg-white text-teal-700 shadow-sm transition"
          : "color-mode-btn py-1.5 px-2 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition";
      });
      if (state.analysis) {
        renderMapMarkers(state.analysis, false);
      }
    });
  });

  document.getElementById("btn-fit-bounds").addEventListener("click", () => {
    if (state.analysis) {
      renderMapMarkers(state.analysis, true);
    }
  });

  document.getElementById("csv-upload-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append("file", file);
    try {
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.detail || "Gagal mengunggah CSV.");
      state.intensitas = "Semua";
      state.kelurahan = "Semua";
      populateControlsFromMeta(payload.meta);
      showAlert(payload.message, "success");
      await fetchAnalysis(true);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("btn-reset-dataset").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/reset", { method: "POST" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.detail || "Gagal mereset dataset.");
      state.intensitas = "Semua";
      state.kelurahan = "Semua";
      populateControlsFromMeta(payload.meta);
      showAlert(payload.message, "success");
      await fetchAnalysis(true);
    } catch (err) {
      showAlert(err.message, "error");
    }
  });
}

async function initApp() {
  try {
    const meta = await fetchMeta();
    initMap(meta.center.lat, meta.center.lng);
    updateWeightUI();
    bindEvents();
    await fetchAnalysis(true);
  } catch (err) {
    showAlert(err.message || "Gagal menginisialisasi aplikasi WebGIS.", "error");
  }
}

document.addEventListener("DOMContentLoaded", initApp);
