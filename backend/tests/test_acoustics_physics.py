"""Automated physics validation tests for SONORA acoustic engine."""

from __future__ import annotations

import math

import pytest

from app.acoustics.atmosphere import air_absorption_db_per_m, speed_of_sound
from app.acoustics.geometry import analyze_room_geometry
from app.acoustics.modes import compute_room_modes
from app.acoustics.propagation import compute_feedback_risk, compute_reflection_analysis, compute_spl_map
from app.acoustics.reverberation import compute_reverberation
from app.models.presets import DEFAULT_MATERIALS, build_preset_project
from app.models.schemas import Point3D, SpeakerDevice, MicrophoneDevice


def test_speed_of_sound_varies_with_temperature_and_humidity():
    c_cold = speed_of_sound(temperature_c=0.0, humidity_pct=30.0)
    c_room = speed_of_sound(temperature_c=20.0, humidity_pct=50.0)
    c_hot = speed_of_sound(temperature_c=35.0, humidity_pct=80.0)
    assert 330.0 < c_cold < 333.0
    assert 342.5 < c_room < 345.0
    assert c_cold < c_room < c_hot


def test_air_absorption_increases_with_frequency():
    a_125 = air_absorption_db_per_m(125.0, 20.0, 50.0)
    a_1k = air_absorption_db_per_m(1000.0, 20.0, 50.0)
    a_8k = air_absorption_db_per_m(8000.0, 20.0, 50.0)
    assert a_125 < a_1k < a_8k


def test_materials_absorption_and_scattering_bounds():
    for mat in DEFAULT_MATERIALS:
        assert 0.0 <= mat.scattering < 1.0
        for band, val in mat.absorption.as_dict().items():
            assert 0.0 <= val <= 1.0, f"{mat.id} @ {band} Hz out of bounds: {val}"


def test_sabine_and_eyring_against_analytical_reference():
    """Validate Sabine & Eyring equations against manual calculation for a 10m x 8m x 4m room."""
    proj = build_preset_project("recording_studio")
    proj.objects = []
    proj.room.openings = []
    proj.room.width = 10.0
    proj.room.length = 8.0
    proj.room.height = 4.0
    proj.room.floor_material_id = "concrete"
    proj.room.ceiling_material_id = "concrete"
    from app.models.presets import generate_room_polygon_and_walls

    poly, walls = generate_room_polygon_and_walls("rectangular", 10.0, 8.0, 4.0, wall_material_id="concrete")
    proj.room.polygon = poly
    proj.room.walls = walls
    proj.acoustic_settings.air_absorption_enabled = False
    proj.acoustic_settings.temperature_c = 20.0
    proj.acoustic_settings.humidity_pct = 0.0

    metrics = analyze_room_geometry(proj)
    assert math.isclose(metrics.volume_m3, 320.0, rel_tol=1e-4)
    # Surface area = 2*(10*8 + 10*4 + 8*4) = 304 m^2
    assert math.isclose(metrics.total_surface_area_m2, 304.0, rel_tol=1e-4)

    rev = compute_reverberation(proj, metrics)
    # At 1000 Hz, concrete alpha = 0.02 -> A = 304 * 0.02 = 6.08 m^2 sabin
    # c(20C, 0% RH) = 343.21 m/s -> 24*ln(10)/c = 0.16102
    c = speed_of_sound(20.0, 0.0)
    k = 24.0 * math.log(10.0) / c
    expected_sabine = k * 320.0 / (304.0 * 0.02)
    expected_eyring = k * 320.0 / (-304.0 * math.log(1.0 - 0.02))

    band_1k = next(b for b in rev["bands"] if b["frequency_hz"] == 1000)
    assert math.isclose(band_1k["sabine_rt60_s"], expected_sabine, rel_tol=1e-3)
    assert math.isclose(band_1k["eyring_rt60_s"], expected_eyring, rel_tol=1e-3)


def test_room_modes_analytical_rectangular_frequencies():
    proj = build_preset_project("recording_studio")
    proj.objects = []
    from app.models.presets import generate_room_polygon_and_walls

    poly, walls = generate_room_polygon_and_walls("rectangular", 6.0, 5.0, 3.0)
    proj.room.width, proj.room.length, proj.room.height = 6.0, 5.0, 3.0
    proj.room.polygon, proj.room.walls = poly, walls

    res = compute_room_modes(proj)
    c = res["speed_of_sound_mps"]
    # Lowest axial mode along length (6m? Wait: Lx=6m, Lz=5m, Ly=3m -> lowest is (1,0,0) = c / (2*6.0))
    expected_f100 = round(c / (2.0 * 6.0), 2)
    expected_f001 = round(c / (2.0 * 5.0), 2)
    expected_f010 = round(c / (2.0 * 3.0), 2)

    freqs = {(m["nx"], m["ny"], m["nz"]): m["frequency_hz"] for m in res["modes"]}
    assert math.isclose(freqs[(1, 0, 0)], expected_f100, abs_tol=0.1)
    assert math.isclose(freqs[(0, 0, 1)], expected_f001, abs_tol=0.1)
    assert math.isclose(freqs[(0, 1, 0)], expected_f010, abs_tol=0.1)


def test_inverse_square_free_field_and_reflection_arrival_times():
    proj = build_preset_project("open_hall")
    proj.acoustic_settings.air_absorption_enabled = False
    proj.speakers = [
        SpeakerDevice(
            id="s1",
            name="Omni Ref",
            speaker_type="point_source",
            position=Point3D(x=0.0, y=2.0, z=-2.0),
            sensitivity_db_1w1m=100.0,
            directivity_model="omnidirectional",
        )
    ]
    proj.microphones = [
        MicrophoneDevice(
            id="m1",
            name="Mic 4m",
            position=Point3D(x=0.0, y=2.0, z=2.0),
            polar_pattern="omni",
        )
    ]
    refl = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1", freq_hz=1000.0)
    direct = refl["paths"][0]
    assert direct["id"] == "direct"
    assert math.isclose(direct["distance_m"], 4.0, abs_tol=0.01)
    # 100 dB @ 1m -> 100 - 20*log10(4) = 100 - 12.041 = 87.96 dB
    assert math.isclose(direct["spl_db"], 87.96, abs_tol=0.1)
    expected_delay_ms = (4.0 / refl["speed_of_sound_mps"]) * 1000.0
    assert math.isclose(direct["arrival_ms"], expected_delay_ms, abs_tol=0.1)

    # Moving mic further increases delay and reduces direct SPL
    proj.microphones[0].position.z = 6.0  # distance 8m -> -6.02 dB
    refl2 = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1", freq_hz=1000.0)
    direct2 = refl2["paths"][0]
    assert math.isclose(direct2["spl_db"] - direct["spl_db"], -6.02, abs_tol=0.1)
    assert direct2["arrival_ms"] > direct["arrival_ms"]


def test_feedback_and_spl_update_when_equipment_moves():
    proj = build_preset_project("church")
    spl1 = compute_spl_map(proj)
    fb1 = compute_feedback_risk(proj)

    # Move pulpit mic right in front of left PA speaker and turn mic toward speaker
    proj.microphones[0].position = Point3D(x=-4.0, y=3.2, z=-6.0)
    proj.microphones[0].azimuth_deg = 180.0
    fb2 = compute_feedback_risk(proj)
    peak1 = max(p["peak_relative_loop_db"] for p in fb1["pairs"])
    peak2 = max(p["peak_relative_loop_db"] for p in fb2["pairs"])
    assert peak2 > peak1
    assert spl1["max_spl_db"] > spl1["min_spl_db"]
