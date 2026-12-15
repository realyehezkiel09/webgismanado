from pathlib import Path
import requests

from spatial_analysis import POLLUTANTS

BASE_URL = "http://127.0.0.1:8000"


def main() -> None:
    meta_res = requests.get(f"{BASE_URL}/api/dataset/meta", timeout=10)
    assert meta_res.status_code == 200, meta_res.text
    meta = meta_res.json()
    assert meta["total_rows"] == 328
    print(f"Meta OK: {meta['filename']} ({meta['total_rows']} baris, {len(meta['kelurahan'])} kelurahan)")

    for param in POLLUTANTS:
        res = requests.get(
            f"{BASE_URL}/api/analyze",
            params={"parameter": param, "weight_type": "knn", "k": 5},
            timeout=15,
        )
        assert res.status_code == 200, (param, res.text)
        data = res.json()
        assert data["dataset"]["filtered_rows"] == 328
        assert len(data["points"]) == 328
        assert len(data["summary_all"]) == 6
        m = data["moran"]
        print(
            f"{param:16s} | I={m['I']:.4f} | E[I]={m['EI']:.4f} | Z={m['z_score']:.4f} | p={m['p_value']:.6g} | {m['pattern']}"
        )

    for k_val in (3, 8, 12):
        res = requests.get(
            f"{BASE_URL}/api/analyze",
            params={"parameter": "PM2.5 (µg/m³)", "weight_type": "knn", "k": k_val},
            timeout=15,
        )
        assert res.status_code == 200, res.text
        m = res.json()["moran"]
        print(f"KNN k={k_val:2d} PM2.5    | I={m['I']:.4f} | Z={m['z_score']:.4f} | p={m['p_value']:.6g}")

    weight_cases = [
        ("idw", {"distance_km": 2.5, "idw_power": 2, "row_standardize": True}),
        ("idw", {"distance_km": 0.0, "idw_power": 1, "row_standardize": False}),
        ("distance_band", {"distance_km": 2.5, "row_standardize": True}),
    ]
    for wt, extra in weight_cases:
        res = requests.get(
            f"{BASE_URL}/api/analyze",
            params={"parameter": "CO (mg/m³)", "weight_type": wt, **extra},
            timeout=15,
        )
        assert res.status_code == 200, (wt, res.text)
        d = res.json()
        print(
            f"{wt:13s}    | I={d['moran']['I']:.4f} | islands={d['weights']['n_islands']} | {d['moran']['pattern']}"
        )

    filt_res = requests.get(
        f"{BASE_URL}/api/analyze",
        params={"parameter": "PM2.5 (µg/m³)", "intensitas": "Tinggi"},
        timeout=15,
    )
    assert filt_res.status_code == 200, filt_res.text
    print("Filter Intensitas=Tinggi rows:", filt_res.json()["dataset"]["filtered_rows"])

    csv_path = Path(__file__).resolve().parent / "Data_Kualitas_Udara_Manado_2026-12-07.csv"
    with csv_path.open("rb") as f:
        up_res = requests.post(
            f"{BASE_URL}/api/upload",
            files={"file": ("test_upload.csv", f, "text/csv")},
            timeout=15,
        )
    assert up_res.status_code == 200, up_res.text
    rst_res = requests.post(f"{BASE_URL}/api/reset", timeout=15)
    assert rst_res.status_code == 200, rst_res.text
    print("Upload & Reset OK")


if __name__ == "__main__":
    main()
