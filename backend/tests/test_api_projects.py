"""API integration tests for projects, presets, materials, and simulation endpoints."""

from __future__ import annotations

import io
import numpy as np
from fastapi.testclient import TestClient

from app.acoustics.rir import encode_wav_bytes
from app.main import app


def test_health_and_presets_and_materials():
    with TestClient(app) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"

        presets = client.get("/api/presets").json()["presets"]
        assert len(presets) >= 12

        mats = client.get("/api/materials").json()["materials"]
        assert len(mats) >= 25


def test_project_save_load_duplicate_delete_and_full_simulation():
    with TestClient(app) as client:
        proj = client.post("/api/presets/conference_room").json()
        proj["name"] = "Test Conference Lab"

        saved = client.post("/api/projects", json=proj).json()
        assert saved["id"] == proj["id"]

        loaded = client.get(f"/api/projects/{proj['id']}").json()
        assert loaded["name"] == "Test Conference Lab"

        dup = client.post(f"/api/projects/{proj['id']}/duplicate").json()
        assert dup["id"] != proj["id"]
        assert "(Copy)" in dup["name"]

        sim = client.post("/api/simulate/full", json={"project": loaded}).json()
        assert sim["geometry"]["volume_m3"] > 0
        assert sim["reverberation"]["midband_eyring_rt60_s"] > 0
        assert len(sim["modes"]["modes"]) > 0
        assert len(sim["reflections"]["paths"]) >= 1
        assert len(sim["rir"]["waveform"]) > 10

        # Test RIR WAV export
        wav_resp = client.post("/api/simulate/rir/wav", json={"project": loaded})
        assert wav_resp.status_code == 200
        assert wav_resp.headers["content-type"] == "audio/wav"
        assert wav_resp.content[:4] == b"RIFF"

        # Test convolution endpoint with sample_id
        conv_resp = client.post(
            "/api/simulate/convolve",
            data={"project_json": client.get(f"/api/projects/{proj['id']}").text, "sample_id": "clap_burst"},
        )
        assert conv_resp.status_code == 200
        assert conv_resp.content[:4] == b"RIFF"

        # Cleanup
        assert client.delete(f"/api/projects/{proj['id']}").status_code == 200
        assert client.delete(f"/api/projects/{dup['id']}").status_code == 200
