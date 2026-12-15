from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from spatial_analysis import (
    POLLUTANT_META,
    POLLUTANTS,
    DatasetStore,
    analyze_air_quality,
    load_dataset_from_bytes,
    load_dataset_from_path,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

CANDIDATE_CSV_PATHS = [
    BASE_DIR / "Data_Kualitas_Udara_Manado_2026-12-07.csv",
    BASE_DIR.parent / "Data_Kualitas_Udara_Manado_2026-12-07.csv",
    BASE_DIR.parent / "screenshoot dari hp dan emulator" / "Data_Kualitas_Udara_Manado_2026-12-07.csv",
]


def _resolve_default_csv() -> Path:
    for path in CANDIDATE_CSV_PATHS:
        if path.exists():
            return path
    raise FileNotFoundError(
        "Dataset Data_Kualitas_Udara_Manado_2026-12-07.csv tidak ditemukan."
    )


DEFAULT_CSV_PATH = _resolve_default_csv()

app = FastAPI(
    title="WebGIS Analisis Autokorelasi Spasial Kualitas Udara Kota Manado",
    description="Analisis Global Moran's I menggunakan libpysal & esda.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class AppState:
    store: DatasetStore = load_dataset_from_path(DEFAULT_CSV_PATH)


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/dataset/meta")
def get_dataset_meta() -> dict:
    df = AppState.store.df
    kelurahan_list = sorted(df["Desa/Kelurahan"].unique().tolist())
    intensitas_list = sorted(df["Intensitas"].unique().tolist())
    tanggal_list = sorted(df["Tanggal Record"].unique().tolist())

    return {
        "filename": AppState.store.filename,
        "is_default": AppState.store.filename == DEFAULT_CSV_PATH.name,
        "total_rows": int(len(df)),
        "pollutants": [
            {"key": p, **POLLUTANT_META[p]} for p in POLLUTANTS
        ],
        "intensitas": intensitas_list,
        "kelurahan": kelurahan_list,
        "date_range": {
            "start": tanggal_list[0] if tanggal_list else "",
            "end": tanggal_list[-1] if tanggal_list else "",
        },
        "center": {
            "lat": float(df["Latitude"].mean()),
            "lng": float(df["Longitude"].mean()),
        },
    }


@app.get("/api/analyze")
def run_spatial_analysis(
    parameter: str = Query(default="PM2.5 (µg/m³)"),
    weight_type: str = Query(default="knn", pattern="^(knn|idw|distance_band)$"),
    k: int = Query(default=5, ge=1, le=100),
    distance_km: float = Query(default=2.5, ge=0.0, le=50.0),
    idw_power: float = Query(default=1.0, ge=0.5, le=4.0),
    row_standardize: bool = Query(default=True),
    intensitas: str = Query(default="Semua"),
    kelurahan: str = Query(default="Semua"),
) -> dict:
    try:
        return analyze_air_quality(
            store=AppState.store,
            parameter=parameter,
            weight_type=weight_type,
            k=k,
            distance_km=distance_km,
            idw_power=idw_power,
            row_standardize=row_standardize,
            intensitas=intensitas,
            kelurahan=kelurahan,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/upload")
async def upload_csv(file: UploadFile = File(...)) -> dict:
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=400, detail="File harus berformat .csv")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File CSV kosong.")

    try:
        new_store = load_dataset_from_bytes(raw_bytes, file.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    AppState.store = new_store
    return {
        "message": f"Dataset '{new_store.filename}' berhasil dimuat ({len(new_store.df)} baris).",
        "meta": get_dataset_meta(),
    }


@app.post("/api/reset")
def reset_dataset() -> dict:
    AppState.store = load_dataset_from_path(DEFAULT_CSV_PATH)
    return {
        "message": f"Dataset dikembalikan ke '{AppState.store.filename}'.",
        "meta": get_dataset_meta(),
    }


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("app:app", host=host, port=port, reload=False)
