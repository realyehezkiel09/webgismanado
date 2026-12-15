// Pure client-side spatial autocorrelation engine (Global Moran's I)
// Mirrors libpysal.weights + esda.Moran calculations using Haversine distances.

export const EARTH_RADIUS_KM = 6371.0088;

export const POLLUTANTS = [
  "HCHO (ppm)",
  "TVOC (mg/m³)",
  "PM2.5 (µg/m³)",
  "PM10 (µg/m³)",
  "CO (mg/m³)",
  "CO2 (ppm)",
];

export const POLLUTANT_META = {
  "HCHO (ppm)": {
    short: "HCHO",
    name: "Formaldehida (HCHO)",
    unit: "ppm",
  },
  "TVOC (mg/m³)": {
    short: "TVOC",
    name: "Total Volatile Organic Compounds (TVOC)",
    unit: "mg/m³",
  },
  "PM2.5 (µg/m³)": {
    short: "PM2.5",
    name: "Partikulat Halus (PM2.5)",
    unit: "µg/m³",
  },
  "PM10 (µg/m³)": {
    short: "PM10",
    name: "Partikulat Kasar (PM10)",
    unit: "µg/m³",
  },
  "CO (mg/m³)": {
    short: "CO",
    name: "Karbon Monoksida (CO)",
    unit: "mg/m³",
  },
  "CO2 (ppm)": {
    short: "CO2",
    name: "Karbon Dioksida (CO2)",
    unit: "ppm",
  },
};

export const REQUIRED_COLUMNS = [
  "No",
  "Desa/Kelurahan",
  "Kode Titik",
  "Intensitas",
  "Latitude",
  "Longitude",
  ...POLLUTANTS,
  "Tanggal Record",
];

// --- High-precision Complementary Error Function (Cody's Chebyshev Rational Approximation) ---
// Ensures accurate two-tailed p-values even in deep tails (|Z| > 8, p < 1e-15).
function erfcCody(x) {
  if (x < 0) return 2.0 - erfcCody(-x);
  if (x === 0) return 1.0;

  const y = x;
  if (y <= 0.46875) {
    const a = [
      3.1611237438705656, 1.13864154151050156e2, 3.77485237685302021e2,
      3.20937758913846947e3, 1.85777706184603153e-1,
    ];
    const b = [
      2.36012909523441209e1, 2.44024637934444173e2, 1.28261652607737228e3,
      2.84423683343917062e3,
    ];
    const ysq = y * y;
    let xnum = a[4] * ysq;
    let xden = ysq;
    for (let i = 0; i < 3; i++) {
      xnum = (xnum + a[i]) * ysq;
      xden = (xden + b[i]) * ysq;
    }
    const erfVal = (y * (xnum + a[3])) / (xden + b[3]);
    return 1.0 - erfVal;
  }

  if (y <= 4.0) {
    const c = [
      5.64188496988670089e-1, 8.88314979438837594, 6.61191906371416295e1,
      2.98635138197400131e2, 8.8195222124176909e2, 1.71204761263407058e3,
      2.05107837782607147e3, 1.23033935479799725e3, 2.15311535474403846e-8,
    ];
    const d = [
      1.57449261107098347e1, 1.17693950891312499e2, 5.37181101862009858e2,
      1.62138957456669019e3, 3.29079923573345963e3, 4.36261909014324716e3,
      3.43936767414372164e3, 1.23033935480374942e3,
    ];
    let xnum = c[8] * y;
    let xden = y;
    for (let i = 0; i < 7; i++) {
      xnum = (xnum + c[i]) * y;
      xden = (xden + d[i]) * y;
    }
    const res = (xnum + c[7]) / (xden + d[7]);
    const ysq = Math.trunc(y * 16.0) / 16.0;
    const del = (y - ysq) * (y + ysq);
    return Math.exp(-ysq * ysq) * Math.exp(-del) * res;
  }

  if (y > 26.5) return 0.0;

  const p = [
    3.05326634961232344e-1, 3.60344899949804439e-1, 1.25781726111229246e-1,
    1.60837851487422766e-2, 6.58749161529837803e-4, 1.63153871373020978e-2,
  ];
  const q = [
    2.56852019228982232, 1.87295284992346047, 5.27905102951428412e-1,
    6.05183413124413195e-2, 2.33520497626869185e-3,
  ];
  const ysq = 1.0 / (y * y);
  let xnum = p[5] * ysq;
  let xden = ysq;
  for (let i = 0; i < 4; i++) {
    xnum = (xnum + p[i]) * ysq;
    xden = (xden + q[i]) * ysq;
  }
  const res = (ysq * (xnum + p[4])) / (xden + q[4]);
  const res2 = (1.0 / Math.sqrt(Math.PI) - res) / y;
  const ysqTrunc = Math.trunc(y * 16.0) / 16.0;
  const del = (y - ysqTrunc) * (y + ysqTrunc);
  return Math.exp(-ysqTrunc * ysqTrunc) * Math.exp(-del) * res2;
}

function normalSf(z) {
  return 0.5 * erfcCody(z / Math.SQRT2);
}

// --- RFC-4180 CSV Parser (UTF-8 BOM safe) ---

function parseCsvRows(text) {
  const cleanText = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];

    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleanText[i + 1] === "\n") {
        i++;
      }
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }
  }

  return rows;
}

export function parseCsvDataset(csvText, filename) {
  const matrix = parseCsvRows(csvText);
  if (matrix.length < 2) {
    throw new Error("File CSV kosong atau tidak memiliki baris data.");
  }

  const headers = matrix[0].map((h) => h.trim());
  const colIndex = new Map();
  headers.forEach((h, idx) => colIndex.set(h, idx));

  const missingCols = REQUIRED_COLUMNS.filter((col) => !colIndex.has(col));
  if (missingCols.length > 0) {
    throw new Error(
      "Format kolom CSV tidak sesuai. Kolom yang hilang: " + missingCols.join(", ")
    );
  }

  const textCols = ["Desa/Kelurahan", "Kode Titik", "Intensitas", "Tanggal Record"];
  const numericCols = ["No", "Latitude", "Longitude", ...POLLUTANTS];
  const parsedRows = [];

  for (let r = 1; r < matrix.length; r++) {
    const rawRow = matrix[r];
    if (rawRow.length < headers.length) {
      throw new Error(`Baris ke-${r + 1} memiliki jumlah kolom tidak lengkap.`);
    }

    const record = {};
    for (const tc of textCols) {
      record[tc] = String(rawRow[colIndex.get(tc)] ?? "").trim();
    }

    for (const nc of numericCols) {
      const rawVal = String(rawRow[colIndex.get(nc)] ?? "").trim();
      const numVal = rawVal === "" ? Number.NaN : Number(rawVal);
      if (!Number.isFinite(numVal)) {
        throw new Error(
          `Terdapat nilai kosong atau non-numerik pada kolom '${nc}' (baris ${r + 1}).`
        );
      }
      record[nc] = nc === "No" ? Math.trunc(numVal) : numVal;
    }

    parsedRows.push(record);
  }

  return { filename, rows: parsedRows };
}

export function getDatasetMeta(store, defaultFilename) {
  const rows = store.rows;
  const kelSet = new Set();
  const intSet = new Set();
  const tglSet = new Set();
  let sumLat = 0;
  let sumLng = 0;

  for (const r of rows) {
    kelSet.add(r["Desa/Kelurahan"]);
    intSet.add(r["Intensitas"]);
    tglSet.add(r["Tanggal Record"]);
    sumLat += r.Latitude;
    sumLng += r.Longitude;
  }

  const tanggalList = Array.from(tglSet).sort();

  return {
    filename: store.filename,
    is_default: store.filename === defaultFilename,
    total_rows: rows.length,
    pollutants: POLLUTANTS.map((key) => ({ key, ...POLLUTANT_META[key] })),
    intensitas: Array.from(intSet).sort(),
    kelurahan: Array.from(kelSet).sort(),
    date_range: {
      start: tanggalList[0] ?? "",
      end: tanggalList[tanggalList.length - 1] ?? "",
    },
    center: {
      lat: rows.length ? sumLat / rows.length : 1.485,
      lng: rows.length ? sumLng / rows.length : 124.845,
    },
  };
}

// --- Haversine Distance Matrix (km) ---

export function computeHaversineMatrixKm(rows) {
  const n = rows.length;
  const distKm = new Float64Array(n * n);
  const toRad = Math.PI / 180;
  const latRad = new Float64Array(n);
  const lngRad = new Float64Array(n);
  const cosLat = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    latRad[i] = rows[i].Latitude * toRad;
    lngRad[i] = rows[i].Longitude * toRad;
    cosLat[i] = Math.cos(latRad[i]);
  }

  for (let i = 0; i < n; i++) {
    const lat1 = latRad[i];
    const lng1 = lngRad[i];
    const cos1 = cosLat[i];
    const rowOffset = i * n;

    for (let j = i + 1; j < n; j++) {
      const dLat = latRad[j] - lat1;
      const dLng = lngRad[j] - lng1;
      const sinDLat = Math.sin(dLat * 0.5);
      const sinDLng = Math.sin(dLng * 0.5);
      const a = sinDLat * sinDLat + cos1 * cosLat[j] * sinDLng * sinDLng;
      const c = 2.0 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0.0, 1.0 - a)));
      const d = EARTH_RADIUS_KM * c;
      distKm[rowOffset + j] = d;
      distKm[j * n + i] = d;
    }
  }

  return distKm;
}

// --- Spatial Weights Matrix (W) ---

export function buildSpatialWeights(
  distKm,
  n,
  { weightType = "knn", k = 5, distanceKm = 2.5, idwPower = 1.0, rowStandardize = true }
) {
  if (n < 3) {
    throw new Error(
      `Minimal diperlukan 3 titik untuk menghitung Global Moran's I (saat ini: ${n} titik).`
    );
  }

  const neighbors = new Array(n);
  const weights = new Array(n);
  let weightLabel = "";

  if (weightType === "knn") {
    const effectiveK = Math.max(1, Math.min(Math.trunc(k), n - 1));
    const pairs = new Array(n - 1);

    for (let i = 0; i < n; i++) {
      const rowOffset = i * n;
      let pIdx = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        pairs[pIdx++] = { idx: j, dist: distKm[rowOffset + j] };
      }
      // Deterministic sort (dist ascending, then original index ascending)
      pairs.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.idx - b.idx));

      const nbrs = new Int32Array(effectiveK);
      const wts = new Float64Array(effectiveK);
      for (let m = 0; m < effectiveK; m++) {
        nbrs[m] = pairs[m].idx;
        wts[m] = 1.0;
      }
      neighbors[i] = nbrs;
      weights[i] = wts;
    }
    weightLabel = `K-Nearest Neighbors (k=${effectiveK}, jarak Haversine)`;
  } else if (weightType === "idw") {
    const power = Math.max(0.5, Math.min(Number(idwPower), 4.0));
    const cutoff = Number(distanceKm);

    for (let i = 0; i < n; i++) {
      const rowOffset = i * n;
      const nbrList = [];
      const wtList = [];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const d = distKm[rowOffset + j];
        if (cutoff <= 0 || d <= cutoff) {
          nbrList.push(j);
          // Clamp co-located points to 1 meter (0.001 km) to avoid division by zero
          wtList.push(1.0 / Math.pow(Math.max(d, 0.001), power));
        }
      }
      neighbors[i] = Int32Array.from(nbrList);
      weights[i] = Float64Array.from(wtList);
    }
    const cutoffDesc = cutoff > 0 ? `radius ≤ ${cutoff.toFixed(2)} km` : "tanpa batas radius";
    weightLabel = `Inverse Distance Weighting (p=${power}, ${cutoffDesc})`;
  } else if (weightType === "distance_band") {
    const cutoff = Number(distanceKm);
    if (cutoff <= 0) {
      throw new Error("Radius jarak untuk Fixed Distance Band harus lebih besar dari 0 km.");
    }

    for (let i = 0; i < n; i++) {
      const rowOffset = i * n;
      const nbrList = [];
      const wtList = [];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        if (distKm[rowOffset + j] <= cutoff) {
          nbrList.push(j);
          wtList.push(1.0);
        }
      }
      neighbors[i] = Int32Array.from(nbrList);
      weights[i] = Float64Array.from(wtList);
    }
    weightLabel = `Fixed Distance Band (radius ≤ ${cutoff.toFixed(2)} km, Haversine)`;
  } else {
    throw new Error(`Tipe Spatial Weights Matrix tidak dikenal: ${weightType}`);
  }

  let totalWeightBefore = 0;
  let nIslands = 0;
  let totalNeighbors = 0;

  for (let i = 0; i < n; i++) {
    const wts = weights[i];
    totalNeighbors += wts.length;
    if (wts.length === 0) {
      nIslands++;
    } else {
      for (let m = 0; m < wts.length; m++) {
        totalWeightBefore += wts[m];
      }
    }
  }

  if (totalWeightBefore === 0) {
    let minNn = Infinity;
    for (let i = 0; i < n; i++) {
      const rowOffset = i * n;
      for (let j = i + 1; j < n; j++) {
        const d = distKm[rowOffset + j];
        if (d < minNn) minNn = d;
      }
    }
    throw new Error(
      `Semua titik tidak memiliki tetangga dalam radius yang dipilih. Perbesar radius jarak (minimal > ${minNn.toFixed(2)} km).`
    );
  }

  if (rowStandardize) {
    for (let i = 0; i < n; i++) {
      const wts = weights[i];
      if (wts.length === 0) continue;
      let rSum = 0;
      for (let m = 0; m < wts.length; m++) rSum += wts[m];
      if (rSum > 0) {
        for (let m = 0; m < wts.length; m++) wts[m] /= rSum;
      }
    }
  }

  // Compute S0, S1, S2 matching libpysal.weights.W
  const rowSum = new Float64Array(n);
  const colSum = new Float64Array(n);
  const edgeMaps = new Array(n);
  let s0 = 0;
  let sumW2 = 0;

  for (let i = 0; i < n; i++) {
    const nbrs = neighbors[i];
    const wts = weights[i];
    const map = new Map();
    let rSum = 0;
    for (let m = 0; m < nbrs.length; m++) {
      const j = nbrs[m];
      const w = wts[m];
      rSum += w;
      colSum[j] += w;
      sumW2 += w * w;
      map.set(j, w);
    }
    rowSum[i] = rSum;
    s0 += rSum;
    edgeMaps[i] = map;
  }

  let sumWijWji = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const sumRc = rowSum[i] + colSum[i];
    s2 += sumRc * sumRc;

    const nbrs = neighbors[i];
    const wts = weights[i];
    for (let m = 0; m < nbrs.length; m++) {
      const j = nbrs[m];
      const wji = edgeMaps[j].get(i);
      if (wji !== undefined) {
        sumWijWji += wts[m] * wji;
      }
    }
  }

  const s1 = sumW2 + sumWijWji;

  return {
    n,
    neighbors,
    weights,
    s0,
    s1,
    s2,
    meta: {
      weight_type: weightType,
      label: weightLabel,
      row_standardize: rowStandardize,
      n_islands: nIslands,
      mean_neighbors: totalNeighbors / n,
    },
  };
}

function lagSpatial(wObj, vec) {
  const { n, neighbors, weights } = wObj;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const nbrs = neighbors[i];
    const wts = weights[i];
    let acc = 0;
    for (let m = 0; m < nbrs.length; m++) {
      acc += wts[m] * vec[nbrs[m]];
    }
    out[i] = acc;
  }
  return out;
}

function calcMoranI(wObj, z) {
  const { n, neighbors, weights, s0 } = wObj;
  let inum = 0;
  let z2ss = 0;
  for (let i = 0; i < n; i++) {
    const zi = z[i];
    z2ss += zi * zi;
    const nbrs = neighbors[i];
    const wts = weights[i];
    let lag = 0;
    for (let m = 0; m < nbrs.length; m++) {
      lag += wts[m] * z[nbrs[m]];
    }
    inum += zi * lag;
  }
  return (n / s0) * (inum / z2ss);
}

// --- Global Moran's I Statistics & Interpretation ---

export function interpretMoran(moranI, expectedI, zScore, pValue, alpha = 0.05) {
  const significant = pValue < alpha;

  if (significant && moranI > expectedI) {
    return {
      significant: true,
      pattern: "Mengelompok (Clustered)",
      pattern_code: "clustered",
      interpretation:
        `Terdapat autokorelasi spasial positif yang signifikan secara statistik ` +
        `(I = ${moranI.toFixed(4)} > E[I] = ${expectedI.toFixed(4)}, Z = ${zScore.toFixed(4)}, p = ${formatP(pValue)} < ${alpha}). ` +
        `Titik dengan konsentrasi polutan tinggi cenderung berdekatan dengan titik tinggi lainnya (High-High), ` +
        `dan titik bernilai rendah cenderung berdekatan dengan nilai rendah (Low-Low).`,
    };
  }

  if (significant && moranI < expectedI) {
    return {
      significant: true,
      pattern: "Menyebar (Dispersed)",
      pattern_code: "dispersed",
      interpretation:
        `Terdapat autokorelasi spasial negatif yang signifikan secara statistik ` +
        `(I = ${moranI.toFixed(4)} < E[I] = ${expectedI.toFixed(4)}, Z = ${zScore.toFixed(4)}, p = ${formatP(pValue)} < ${alpha}). ` +
        `Titik bernilai tinggi cenderung dikelilingi oleh titik bernilai rendah atau sebaliknya ` +
        `(pola menyebar / kontras spasial).`,
    };
  }

  return {
    significant: false,
    pattern: "Acak (Random)",
    pattern_code: "random",
    interpretation:
      `Tidak ditemukan autokorelasi spasial yang signifikan secara statistik ` +
      `(I = ${moranI.toFixed(4)}, Z = ${zScore.toFixed(4)}, p = ${formatP(pValue)} ≥ ${alpha}). ` +
      `Sebaran nilai polutan tidak membentuk pola pengelompokan maupun penyebaran yang nyata (bersifat acak secara spasial).`,
  };
}

function formatP(p) {
  if (p < 0.0001) return p.toExponential(3);
  return p.toFixed(4);
}

export function computeMoranStats(y, wObj, permutations = 499) {
  const n = y.length;
  let sum = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let i = 0; i < n; i++) {
    const val = y[i];
    sum += val;
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }
  const mean = sum / n;

  const z = new Float64Array(n);
  let z2ss = 0;
  let z4ss = 0;
  for (let i = 0; i < n; i++) {
    const zi = y[i] - mean;
    z[i] = zi;
    const z2 = zi * zi;
    z2ss += z2;
    z4ss += z2 * z2;
  }

  const std = Math.sqrt(z2ss / n);
  if (std === 0) {
    return {
      constant: true,
      mean,
      min: minVal,
      max: maxVal,
      std: 0,
    };
  }

  const { s0, s1, s2 } = wObj;
  const s02 = s0 * s0;
  const n2 = n * n;
  const EI = -1.0 / (n - 1);

  // Normal assumption variance (matching esda.Moran._Moran__moments)
  const vNum = n2 * s1 - n * s2 + 3.0 * s02;
  const vDen = (n - 1) * (n + 1) * s02;
  const VI_norm = vNum / vDen - (1.0 / (n - 1)) ** 2;
  const seI_norm = Math.sqrt(Math.max(0, VI_norm));

  // Randomization assumption variance
  let VI_rand = VI_norm;
  if (n > 3) {
    const kNum = z4ss / n;
    const kDen = (z2ss / n) ** 2;
    const kKurt = kNum / kDen;
    const A = n * ((n2 - 3 * n + 3) * s1 - n * s2 + 3 * s02);
    const B = kKurt * ((n2 - n) * s1 - 2 * n * s2 + 6 * s02);
    VI_rand = (A - B) / ((n - 1) * (n - 2) * (n - 3) * s02) - EI * EI;
  }
  const seI_rand = Math.sqrt(Math.max(0, VI_rand));

  const I = calcMoranI(wObj, z);
  const z_norm = (I - EI) / seI_norm;
  const z_rand = (I - EI) / seI_rand;

  const p_norm = 2.0 * normalSf(Math.abs(z_norm));
  const p_rand = 2.0 * normalSf(Math.abs(z_rand));

  // Monte Carlo permutation pseudo p-value
  let p_sim = p_norm;
  if (permutations > 0) {
    const zPerm = new Float64Array(z);
    let above = 0;
    for (let iter = 0; iter < permutations; iter++) {
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = zPerm[i];
        zPerm[i] = zPerm[j];
        zPerm[j] = tmp;
      }
      const iSim = calcMoranI(wObj, zPerm);
      if (iSim >= I) above++;
    }
    const larger = Math.min(above, permutations - above);
    p_sim = (larger + 1.0) / (permutations + 1.0);
  }

  return {
    constant: false,
    I,
    EI,
    variance: VI_norm,
    z_norm,
    p_norm,
    z_rand,
    p_rand,
    p_sim,
    mean,
    min: minVal,
    max: maxVal,
    std,
    z,
  };
}

function classifyQuadrant(zVal, wzVal) {
  if (zVal >= 0 && wzVal >= 0) return "HH";
  if (zVal < 0 && wzVal < 0) return "LL";
  if (zVal >= 0 && wzVal < 0) return "HL";
  return "LH";
}

function computeOlsLine(xArr, yArr) {
  const n = xArr.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xArr[i];
    sumY += yArr[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  for (let i = 0; i < n; i++) {
    const dx = xArr[i] - meanX;
    cov += dx * (yArr[i] - meanY);
    varX += dx * dx;
  }
  const slope = varX > 0 ? cov / varX : 0;
  const intercept = meanY - slope * meanX;
  return { slope, intercept };
}

export function analyzeAirQuality(
  store,
  {
    parameter = "PM2.5 (µg/m³)",
    weightType = "knn",
    k = 5,
    distanceKm = 2.5,
    idwPower = 1.0,
    rowStandardize = true,
    intensitas = "Semua",
    kelurahan = "Semua",
  } = {}
) {
  if (!POLLUTANTS.includes(parameter)) {
    throw new Error(`Parameter polutan tidak valid: ${parameter}`);
  }

  let filtered = store.rows;
  if (intensitas && intensitas !== "Semua") {
    filtered = filtered.filter((r) => r.Intensitas === intensitas);
  }
  if (kelurahan && kelurahan !== "Semua") {
    filtered = filtered.filter((r) => r["Desa/Kelurahan"] === kelurahan);
  }

  const nPoints = filtered.length;
  if (nPoints < 3) {
    throw new Error(
      `Jumlah titik setelah filter hanya ${nPoints}. Minimal diperlukan 3 titik untuk analisis Global Moran's I.`
    );
  }

  const distKm = computeHaversineMatrixKm(filtered);
  const wObj = buildSpatialWeights(distKm, nPoints, {
    weightType,
    k,
    distanceKm,
    idwPower,
    rowStandardize,
  });

  const y = new Float64Array(nPoints);
  for (let i = 0; i < nPoints; i++) {
    y[i] = filtered[i][parameter];
  }

  const activeStats = computeMoranStats(y, wObj, 999);
  if (activeStats.constant) {
    throw new Error(
      `Seluruh titik pada filter saat ini memiliki nilai '${parameter}' yang sama (${y[0]}), ` +
        `sehingga varians bernilai 0 dan Global Moran's I tidak dapat dihitung.`
    );
  }

  const interp = interpretMoran(
    activeStats.I,
    activeStats.EI,
    activeStats.z_norm,
    activeStats.p_norm
  );

  // Standardized values (ddof = 0) & Spatial Lag
  const zStd = new Float64Array(nPoints);
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nPoints; i++) {
    const val = activeStats.z[i] / activeStats.std;
    zStd[i] = val;
    if (val < minZ) minZ = val;
    if (val > maxZ) maxZ = val;
  }
  const wz = lagSpatial(wObj, zStd);
  const { slope, intercept } = computeOlsLine(zStd, wz);

  const sortedY = Array.from(y).sort((a, b) => a - b);
  const mid = Math.floor(nPoints / 2);
  const median =
    nPoints % 2 !== 0 ? sortedY[mid] : (sortedY[mid - 1] + sortedY[mid]) / 2;

  const quadrantCounts = { HH: 0, LL: 0, HL: 0, LH: 0 };
  const points = new Array(nPoints);

  for (let i = 0; i < nPoints; i++) {
    const row = filtered[i];
    const zi = zStd[i];
    const wzi = wz[i];
    const quad = classifyQuadrant(zi, wzi);
    quadrantCounts[quad]++;

    const values = {};
    for (const p of POLLUTANTS) {
      values[p] = row[p];
    }

    points[i] = {
      no: row.No,
      kelurahan: row["Desa/Kelurahan"],
      kode_titik: row["Kode Titik"],
      intensitas: row.Intensitas,
      lat: row.Latitude,
      lng: row.Longitude,
      tanggal: row["Tanggal Record"],
      value: row[parameter],
      z: zi,
      wz: wzi,
      quadrant: quad,
      values,
    };
  }

  // Summary table for all 6 pollutants under identical W & filters
  const summaryAll = POLLUTANTS.map((p) => {
    const yp = new Float64Array(nPoints);
    for (let i = 0; i < nPoints; i++) {
      yp[i] = filtered[i][p];
    }
    const st = computeMoranStats(yp, wObj, 299);
    if (st.constant) {
      return {
        parameter: p,
        short: POLLUTANT_META[p].short,
        unit: POLLUTANT_META[p].unit,
        I: null,
        EI: null,
        z_score: null,
        p_value: null,
        p_sim: null,
        significant: false,
        pattern: "Varians Nol",
        pattern_code: "constant",
        mean: st.mean,
        min: st.min,
        max: st.max,
        std: 0,
      };
    }
    const pInterp = interpretMoran(st.I, st.EI, st.z_norm, st.p_norm);
    return {
      parameter: p,
      short: POLLUTANT_META[p].short,
      unit: POLLUTANT_META[p].unit,
      I: st.I,
      EI: st.EI,
      z_score: st.z_norm,
      p_value: st.p_norm,
      p_sim: st.p_sim,
      significant: pInterp.significant,
      pattern: pInterp.pattern,
      pattern_code: pInterp.pattern_code,
      mean: st.mean,
      min: st.min,
      max: st.max,
      std: st.std,
    };
  });

  return {
    dataset: {
      filename: store.filename,
      total_rows: store.rows.length,
      filtered_rows: nPoints,
    },
    parameter,
    parameter_meta: POLLUTANT_META[parameter],
    weights: wObj.meta,
    moran: {
      I: activeStats.I,
      EI: activeStats.EI,
      variance: activeStats.variance,
      z_score: activeStats.z_norm,
      p_value: activeStats.p_norm,
      z_rand: activeStats.z_rand,
      p_rand: activeStats.p_rand,
      p_sim: activeStats.p_sim,
      alpha: 0.05,
      ...interp,
    },
    stats: {
      mean: activeStats.mean,
      median,
      min: activeStats.min,
      max: activeStats.max,
      std: activeStats.std,
    },
    regression: {
      slope,
      intercept,
      min_z: minZ,
      max_z: maxZ,
    },
    quadrant_counts: quadrantCounts,
    points,
    summary_all: summaryAll,
  };
}
