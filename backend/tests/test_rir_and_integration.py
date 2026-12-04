"""Integration tests for RIR generation, convolution, sweep measurement, room generator & optimizer."""

from __future__ import annotations

import numpy as np

from app.acoustics.generator import generate_room_from_prompt, optimize_room_acoustics
from app.acoustics.measurement import analyze_recorded_sweep, generate_exponential_sweep
from app.acoustics.reverberation import compute_reverberation
from app.acoustics.rir import convolve_audio_with_rir, generate_room_impulse_response
from app.models.presets import build_preset_project
from app.models.schemas import OptimizeRequest


def test_different_rooms_produce_measurably_different_rir_and_convolved_audio():
    dry_studio = build_preset_project("podcast_studio")
    wet_church = build_preset_project("church")

    rir_dry = generate_room_impulse_response(dry_studio, return_waveform_array=True)
    rir_wet = generate_room_impulse_response(wet_church, return_waveform_array=True)

    assert len(rir_dry["waveform"]) > 10
    assert len(rir_wet["waveform"]) > 10
    # Church should have noticeably longer EDT/T20/T30 than podcast booth
    rt_dry = rir_dry["t20_s"] or rir_dry["edt_s"] or 0.1
    rt_wet = rir_wet["t20_s"] or rir_wet["edt_s"] or 0.1
    assert rt_wet > rt_dry

    # Convolve identical dry impulse burst through both RIRs and compare tail energy
    fs = 44100
    dry_pulse = np.zeros(fs // 2, dtype=np.float64)
    dry_pulse[1000] = 0.8
    out_dry, _ = convolve_audio_with_rir(dry_pulse, fs, rir_dry["rir_array"], rir_dry["sample_rate"])
    out_wet, _ = convolve_audio_with_rir(dry_pulse, fs, rir_wet["rir_array"], rir_wet["sample_rate"])

    # Tail energy after 120 ms should be substantially higher in the church
    tail_start = int(0.15 * fs)
    e_dry_tail = float(np.sum(out_dry[tail_start:] ** 2))
    e_wet_tail = float(np.sum(out_wet[tail_start : min(len(out_wet), len(out_dry))] ** 2))
    assert e_wet_tail > e_dry_tail * 2.0


def test_changing_material_updates_rt60():
    proj = build_preset_project("open_hall")
    rev_hard = compute_reverberation(proj)
    # Replace concrete walls & metal roof with fiberglass panels
    for w in proj.room.walls:
        w.material_id = "fiberglass_100mm"
    proj.room.ceiling_material_id = "mineral_wool_50mm"
    proj.room.floor_material_id = "carpet_heavy"
    rev_treated = compute_reverberation(proj)
    assert rev_treated["midband_eyring_rt60_s"] < rev_hard["midband_eyring_rt60_s"] * 0.35


def test_sweep_deconvolution_recovers_simulated_room_decay():
    fs = 44100
    dur = 2.0
    sweep = generate_exponential_sweep(fs, dur, 80.0, 8000.0)
    # Create synthetic exponential RIR with known RT60 ~ 0.8s
    t = np.arange(int(1.2 * fs)) / float(fs)
    tau = 0.8 / (3.0 * np.log(10.0))
    rng = np.random.default_rng(123)
    synth_rir = rng.standard_normal(len(t)) * np.exp(-t / tau) * 0.25
    synth_rir[100] += 1.0

    recorded = np.convolve(sweep, synth_rir)
    result = analyze_recorded_sweep(recorded, fs, f1=80.0, f2=8000.0, sweep_duration_s=dur)
    assert result["classification"] == "uncalibrated_browser_measurement"
    assert result["estimated_rt60_s"] is not None
    assert 0.5 < result["estimated_rt60_s"] < 1.2


def test_natural_language_room_generator_and_optimizer():
    gen = generate_room_from_prompt(
        "Generate a 40 ft x 20 ft church hall with a 12 ft ceiling, a stage at the front, "
        "concrete walls, tiled flooring, a metal roof and seating for 100 people."
    )
    proj = gen["project"]
    # 20 ft = 6.10m, 40 ft = 12.19m, 12 ft = 3.66m
    assert 5.9 <= proj.room.width <= 6.3
    assert 12.0 <= proj.room.length <= 12.4
    assert 3.5 <= proj.room.height <= 3.8
    assert proj.room.floor_material_id == "ceramic_tile"
    assert proj.room.ceiling_material_id == "metal_sheet"
    assert any(o.kind == "stage" for o in proj.objects)
    assert any(o.kind == "seating" and o.count == 100 for o in proj.objects)

    opt = optimize_room_acoustics(
        OptimizeRequest(
            project=proj,
            objective="clear_speech",
            target_rt60_s=0.65,
            budget_tier="medium",
            listener_count=100,
        )
    )
    assert len(opt["candidates"]) == 3
    best = opt["candidates"][0]
    assert best["metrics"]["midband_eyring_rt60_s"] < opt["baseline"]["midband_eyring_rt60_s"]


def test_live_rir_endpoint_caching_and_panel_material_sensitivity():
    import json
    from fastapi.testclient import TestClient
    from app.main import app
    from app.models.schemas import Point3D, SceneObject

    with TestClient(app) as client:
        proj = client.post("/api/presets/open_hall").json()
        proj["acoustic_settings"]["quality"] = "balanced"

        r1 = client.post("/api/simulate/rir/live", json={"project": proj})
        assert r1.status_code == 200
        meta1 = json.loads(r1.headers["x-sonora-rir-meta"])
        assert meta1["cache_hit"] is False
        assert meta1["num_samples"] > 1000
        assert len(r1.content) == meta1["num_samples"] * meta1["channels"] * 4

        # Identical request hits LRU cache
        r2 = client.post("/api/simulate/rir/live", json={"project": proj})
        meta2 = json.loads(r2.headers["x-sonora-rir-meta"])
        assert meta2["cache_hit"] is True

        # Adding acoustic panels changes the generated RIR & reduces RT60
        proj["objects"].append(
            SceneObject(
                id="test_panel",
                name="Large Broadband Absorber",
                category="treatment",
                kind="acoustic_panel",
                position=Point3D(x=-7.8, y=2.0, z=0.0),
                dimensions=Point3D(x=0.15, y=3.0, z=10.0),
                material_id="rockwool_panel_100mm",
            ).model_dump()
        )
        r3 = client.post("/api/simulate/rir/live", json={"project": proj})
        meta3 = json.loads(r3.headers["x-sonora-rir-meta"])
        assert meta3["cache_hit"] is False
        assert meta3["midband_eyring_rt60_s"] < meta1["midband_eyring_rt60_s"]
        assert r3.content != r1.content
