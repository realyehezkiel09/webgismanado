from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import esda
import libpysal
import numpy as np
import pandas as pd
from libpysal.weights import W, lag_spatial
from sklearn.metrics.pairwise import haversine_distances

EARTH_RADIUS_KM = 6371.0088

POLLUTANTS: list[str] = [
    "HCHO (ppm)",
    "TVOC (mg/m³)",
    "PM2.5 (µg/m³)",
    "PM10 (µg/m³)",
    "CO (mg/m³)",
    "CO2 (ppm)",
]

POLLUTANT_META: dict[str, dict[str, str]] = {
    "HCHO (ppm)": {
        "short": "HCHO",
        "name": "Formaldehida (HCHO)",
        "unit": "ppm",
    },
    "TVOC (mg/m³)": {
        "short": "TVOC",
        "name": "Total Volatile Organic Compounds (TVOC)",
        "unit": "mg/m³",
    },
    "PM2.5 (µg/m³)": {
        "short": "PM2.5",
        "name": "Partikulat Halus (PM2.5)",
        "unit": "µg/m³",
    },
    "PM10 (µg/m³)": {
        "short": "PM10",
        "name": "Partikulat Kasar (PM10)",
        "unit": "µg/m³",
    },
    "CO (mg/m³)": {
        "short": "CO",
        "name": "Karbon Monoksida (CO)",
        "unit": "mg/m³",
    },
    "CO2 (ppm)": {
        "short": "CO2",
        "name": "Karbon Dioksida (CO2)",
        "unit": "ppm",
    },
}

REQUIRED_COLUMNS: list[str] = [
    "No",
    "Desa/Kelurahan",
    "Kode Titik",
    "Intensitas",
    "Latitude",
    "Longitude",
    *POLLUTANTS,
    "Tanggal Record",
]


@dataclass
class DatasetStore:
    df: pd.DataFrame
    filename: str


def _parse_dataframe(df: pd.DataFrame, filename: str) -> DatasetStore:
    df.columns = [str(col).strip() for col in df.columns]
    missing_cols = [col for col in REQUIRED_COLUMNS if col not in df.columns]
    if missing_cols:
        raise ValueError(
            "Format kolom CSV tidak sesuai. Kolom yang hilang: "
            + ", ".join(missing_cols)
        )

    cleaned = df.copy()
    for text_col in ["Desa/Kelurahan", "Kode Titik", "Intensitas", "Tanggal Record"]:
        cleaned[text_col] = cleaned[text_col].astype(str).str.strip()

    numeric_cols = ["No", "Latitude", "Longitude", *POLLUTANTS]
    for num_col in numeric_cols:
        cleaned[num_col] = pd.to_numeric(cleaned[num_col], errors="coerce")

    if cleaned[numeric_cols].isnull().any().any():
        bad_cols = [c for c in numeric_cols if cleaned[c].isnull().any()]
        raise ValueError(
            "Terdapat nilai kosong atau non-numerik pada kolom: "
            + ", ".join(bad_cols)
        )

    cleaned["No"] = cleaned["No"].astype(int)
    return DatasetStore(df=cleaned, filename=filename)


def load_dataset_from_path(csv_path: Path) -> DatasetStore:
    df = pd.read_csv(csv_path, encoding="utf-8-sig")
    return _parse_dataframe(df, csv_path.name)


def load_dataset_from_bytes(raw_bytes: bytes, filename: str) -> DatasetStore:
    last_err: Exception | None = None
    for enc in ("utf-8-sig", "utf-8"):
        try:
            text = raw_bytes.decode(enc)
            df = pd.read_csv(io.StringIO(text))
            return _parse_dataframe(df, filename)
        except UnicodeDecodeError as exc:
            last_err = exc
    raise ValueError(f"File CSV harus menggunakan encoding UTF-8: {last_err}")


def compute_haversine_matrix_km(df: pd.DataFrame) -> np.ndarray:
    coords_rad = np.radians(df[["Latitude", "Longitude"]].to_numpy(dtype=float))
    return haversine_distances(coords_rad) * EARTH_RADIUS_KM


def build_spatial_weights(
    dist_km: np.ndarray,
    weight_type: str,
    k: int = 5,
    distance_km: float = 2.5,
    idw_power: float = 1.0,
    row_standardize: bool = True,
) -> tuple[W, dict[str, Any]]:
    n = dist_km.shape[0]
    if n < 3:
        raise ValueError(
            f"Minimal diperlukan 3 titik untuk menghitung Global Moran's I (saat ini: {n} titik)."
        )

    neighbors: dict[int, list[int]] = {}
    weights: dict[int, list[float]] = {}

    if weight_type == "knn":
        effective_k = max(1, min(int(k), n - 1))
        for i in range(n):
            dists = dist_km[i].copy()
            dists[i] = np.inf
            nearest = np.argsort(dists, kind="mergesort")[:effective_k]
            neighbors[i] = [int(j) for j in nearest]
            weights[i] = [1.0] * len(nearest)
        weight_label = f"K-Nearest Neighbors (k={effective_k}, jarak Haversine)"

    elif weight_type == "idw":
        power = max(0.5, min(float(idw_power), 4.0))
        cutoff = float(distance_km)
        for i in range(n):
            dists = dist_km[i]
            if cutoff > 0:
                idx = [
                    int(j)
                    for j in range(n)
                    if j != i and dists[j] <= cutoff
                ]
            else:
                idx = [int(j) for j in range(n) if j != i]
            neighbors[i] = idx
            # Clamp near-zero distance (co-located points) to 1 meter (0.001 km) to avoid 1/0
            weights[i] = [1.0 / (max(float(dists[j]), 0.001) ** power) for j in idx]
        cutoff_desc = f"radius ≤ {cutoff:.2f} km" if cutoff > 0 else "tanpa batas radius"
        weight_label = f"Inverse Distance Weighting (p={power:g}, {cutoff_desc})"

    elif weight_type == "distance_band":
        cutoff = float(distance_km)
        if cutoff <= 0:
            raise ValueError("Radius jarak untuk Fixed Distance Band harus lebih besar dari 0 km.")
        for i in range(n):
            dists = dist_km[i]
            idx = [int(j) for j in range(n) if j != i and dists[j] <= cutoff]
            neighbors[i] = idx
            weights[i] = [1.0] * len(idx)
        weight_label = f"Fixed Distance Band (radius ≤ {cutoff:.2f} km, Haversine)"

    else:
        raise ValueError(f"Tipe Spatial Weights Matrix tidak dikenal: {weight_type}")

    w = W(neighbors, weights, silence_warnings=True)
    n_islands = len(w.islands)

    if w.s0 == 0:
        d_copy = dist_km.copy()
        np.fill_diagonal(d_copy, np.inf)
        min_nn = float(np.min(d_copy))
        raise ValueError(
            f"Semua titik tidak memiliki tetangga dalam radius yang dipilih. "
            f"Perbesar radius jarak (minimal > {min_nn:.2f} km)."
        )

    w.transform = "r" if row_standardize else "o"

    meta = {
        "weight_type": weight_type,
        "label": weight_label,
        "row_standardize": row_standardize,
        "n_islands": n_islands,
        "mean_neighbors": float(np.mean([len(v) for v in neighbors.values()])),
    }
    return w, meta


def interpret_moran(
    moran_i: float,
    expected_i: float,
    z_score: float,
    p_value: float,
    alpha: float = 0.05,
) -> dict[str, Any]:
    significant = bool(p_value < alpha)

    if significant and moran_i > expected_i:
        pattern = "Mengelompok (Clustered)"
        pattern_code = "clustered"
        summary = (
            f"Terdapat autokorelasi spasial positif yang signifikan secara statistik "
            f"(I = {moran_i:.4f} > E[I] = {expected_i:.4f}, Z = {z_score:.4f}, p = {p_value:.4g} < {alpha}). "
            f"Titik dengan konsentrasi polutan tinggi cenderung berdekatan dengan titik tinggi lainnya (High-High), "
            f"dan titik bernilai rendah cenderung berdekatan dengan nilai rendah (Low-Low)."
        )
    elif significant and moran_i < expected_i:
        pattern = "Menyebar (Dispersed)"
        pattern_code = "dispersed"
        summary = (
            f"Terdapat autokorelasi spasial negatif yang signifikan secara statistik "
            f"(I = {moran_i:.4f} < E[I] = {expected_i:.4f}, Z = {z_score:.4f}, p = {p_value:.4g} < {alpha}). "
            f"Titik bernilai tinggi cenderung dikelilingi oleh titik bernilai rendah atau sebaliknya "
            f"(pola menyebar / kontras spasial)."
        )
    else:
        pattern = "Acak (Random)"
        pattern_code = "random"
        summary = (
            f"Tidak ditemukan autokorelasi spasial yang signifikan secara statistik "
            f"(I = {moran_i:.4f}, Z = {z_score:.4f}, p = {p_value:.4g} ≥ {alpha}). "
            f"Sebaran nilai polutan tidak membentuk pola pengelompokan maupun penyebaran yang nyata (bersifat acak secara spasial)."
        )

    return {
        "significant": significant,
        "pattern": pattern,
        "pattern_code": pattern_code,
        "interpretation": summary,
    }


def _safe_float(val: Any, default: float = 0.0) -> float:
    f = float(val)
    if np.isnan(f) or np.isinf(f):
        return default
    return f


def _classify_quadrant(z_val: float, wz_val: float) -> str:
    if z_val >= 0 and wz_val >= 0:
        return "HH"
    if z_val < 0 and wz_val < 0:
        return "LL"
    if z_val >= 0 and wz_val < 0:
        return "HL"
    return "LH"


def compute_single_moran_summary(
    y: np.ndarray,
    w: W,
    parameter: str,
    permutations: int = 299,
) -> dict[str, Any]:
    std_val = float(np.std(y, ddof=0))
    if std_val == 0.0:
        return {
            "parameter": parameter,
            "short": POLLUTANT_META[parameter]["short"],
            "unit": POLLUTANT_META[parameter]["unit"],
            "I": None,
            "EI": None,
            "z_score": None,
            "p_value": None,
            "p_sim": None,
            "significant": False,
            "pattern": "Varians Nol",
            "pattern_code": "constant",
            "mean": float(np.mean(y)),
            "min": float(np.min(y)),
            "max": float(np.max(y)),
            "std": 0.0,
        }

    mi = esda.Moran(y, w, permutations=permutations)
    interp = interpret_moran(mi.I, mi.EI, mi.z_norm, mi.p_norm)
    return {
        "parameter": parameter,
        "short": POLLUTANT_META[parameter]["short"],
        "unit": POLLUTANT_META[parameter]["unit"],
        "I": _safe_float(mi.I),
        "EI": _safe_float(mi.EI),
        "z_score": _safe_float(mi.z_norm),
        "p_value": _safe_float(mi.p_norm),
        "p_sim": _safe_float(mi.p_sim),
        "significant": interp["significant"],
        "pattern": interp["pattern"],
        "pattern_code": interp["pattern_code"],
        "mean": float(np.mean(y)),
        "min": float(np.min(y)),
        "max": float(np.max(y)),
        "std": std_val,
    }


def analyze_air_quality(
    store: DatasetStore,
    parameter: str = "PM2.5 (µg/m³)",
    weight_type: str = "knn",
    k: int = 5,
    distance_km: float = 2.5,
    idw_power: float = 1.0,
    row_standardize: bool = True,
    intensitas: str = "Semua",
    kelurahan: str = "Semua",
) -> dict[str, Any]:
    if parameter not in POLLUTANTS:
        raise ValueError(f"Parameter polutan tidak valid: {parameter}")

    filtered = store.df
    if intensitas and intensitas != "Semua":
        filtered = filtered[filtered["Intensitas"] == intensitas]
    if kelurahan and kelurahan != "Semua":
        filtered = filtered[filtered["Desa/Kelurahan"] == kelurahan]

    filtered = filtered.reset_index(drop=True)
    n_points = len(filtered)
    if n_points < 3:
        raise ValueError(
            f"Jumlah titik setelah filter hanya {n_points}. Minimal diperlukan 3 titik untuk analisis Global Moran's I."
        )

    dist_km = compute_haversine_matrix_km(filtered)
    w, weight_meta = build_spatial_weights(
        dist_km=dist_km,
        weight_type=weight_type,
        k=k,
        distance_km=distance_km,
        idw_power=idw_power,
        row_standardize=row_standardize,
    )

    y = filtered[parameter].to_numpy(dtype=float)
    std_val = float(np.std(y, ddof=0))
    if std_val == 0.0:
        raise ValueError(
            f"Seluruh titik pada filter saat ini memiliki nilai '{parameter}' yang sama ({y[0]}), "
            f"sehingga varians bernilai 0 dan Global Moran's I tidak dapat dihitung."
        )

    mi = esda.Moran(y, w, permutations=999)
    interp = interpret_moran(mi.I, mi.EI, mi.z_norm, mi.p_norm)

    z_std = (y - float(np.mean(y))) / std_val
    wz = lag_spatial(w, z_std)
    slope, intercept = np.polyfit(z_std, wz, 1)

    quadrant_counts = {"HH": 0, "LL": 0, "HL": 0, "LH": 0}
    points: list[dict[str, Any]] = []

    for idx, row in filtered.iterrows():
        z_i = float(z_std[idx])
        wz_i = float(wz[idx])
        quad = _classify_quadrant(z_i, wz_i)
        quadrant_counts[quad] += 1

        points.append(
            {
                "no": int(row["No"]),
                "kelurahan": str(row["Desa/Kelurahan"]),
                "kode_titik": str(row["Kode Titik"]),
                "intensitas": str(row["Intensitas"]),
                "lat": float(row["Latitude"]),
                "lng": float(row["Longitude"]),
                "tanggal": str(row["Tanggal Record"]),
                "value": float(row[parameter]),
                "z": z_i,
                "wz": wz_i,
                "quadrant": quad,
                "values": {p: float(row[p]) for p in POLLUTANTS},
            }
        )

    summary_all = [
        compute_single_moran_summary(
            filtered[p].to_numpy(dtype=float),
            w,
            p,
            permutations=299,
        )
        for p in POLLUTANTS
    ]

    return {
        "dataset": {
            "filename": store.filename,
            "total_rows": int(len(store.df)),
            "filtered_rows": n_points,
        },
        "parameter": parameter,
        "parameter_meta": POLLUTANT_META[parameter],
        "weights": weight_meta,
        "moran": {
            "I": _safe_float(mi.I),
            "EI": _safe_float(mi.EI),
            "variance": _safe_float(mi.VI_norm),
            "z_score": _safe_float(mi.z_norm),
            "p_value": _safe_float(mi.p_norm),
            "z_rand": _safe_float(mi.z_rand),
            "p_rand": _safe_float(mi.p_rand),
            "p_sim": _safe_float(mi.p_sim),
            "alpha": 0.05,
            **interp,
        },
        "stats": {
            "mean": float(np.mean(y)),
            "median": float(np.median(y)),
            "min": float(np.min(y)),
            "max": float(np.max(y)),
            "std": std_val,
        },
        "regression": {
            "slope": _safe_float(slope),
            "intercept": _safe_float(intercept),
            "min_z": float(np.min(z_std)),
            "max_z": float(np.max(z_std)),
        },
        "quadrant_counts": quadrant_counts,
        "points": points,
        "summary_all": summary_all,
    }
