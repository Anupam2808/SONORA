"""Automated integration tests covering Modules 1-13 (Spatial Audio & Live Environment Acceptance Criteria)."""

from __future__ import annotations

import json
import numpy as np
from fastapi.testclient import TestClient

from app.acoustics.modes import compute_room_modes
from app.acoustics.propagation import compute_reflection_analysis
from app.acoustics.rir import generate_room_impulse_response
from app.main import app
from app.models.presets import build_preset_project, generate_room_polygon_and_walls
from app.models.schemas import MicrophoneDevice, Point3D, SpeakerDevice, WallOpening


def test_1_no_speakers_produces_silence():
    proj = build_preset_project("recording_studio")
    proj.speakers = []
    rir = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir["speaker_count"] == 0
    assert rir["silent"] is True
    assert float(np.max(np.abs(rir["rir_array"]))) == 0.0
    assert float(np.max(np.abs(rir["rir_stereo"]))) == 0.0


def test_2_and_3_single_speaker_spatial_left_to_right_movement():
    proj = build_preset_project("recording_studio")
    proj.microphones = [
        MicrophoneDevice(
            id="listener",
            name="Listener",
            position=Point3D(x=0.0, y=1.25, z=1.0),
            azimuth_deg=180.0,  # facing -Z
            receiver_mode="human_listener",
        )
    ]
    # Speaker on listener's LEFT (negative X when facing -Z)
    proj.speakers = [
        SpeakerDevice(
            id="spk_move",
            name="Movable Speaker",
            position=Point3D(x=-2.2, y=1.25, z=-1.0),
            azimuth_deg=0.0,
        )
    ]
    rir_left = generate_room_impulse_response(proj, return_waveform_array=True)
    stereo_l = rir_left["rir_stereo"]
    assert rir_left["speaker_count"] == 1
    assert np.sum(stereo_l[0] ** 2) > np.sum(stereo_l[1] ** 2)  # Left ear louder

    # Move speaker to listener's RIGHT (positive X)
    proj.speakers[0].position.x = 2.2
    rir_right = generate_room_impulse_response(proj, return_waveform_array=True)
    stereo_r = rir_right["rir_stereo"]
    assert np.sum(stereo_r[1] ** 2) > np.sum(stereo_r[0] ** 2)  # Right ear louder


def test_4_speaker_removal_and_mute_silences_output():
    proj = build_preset_project("podcast_studio")
    assert len(proj.speakers) >= 1
    proj.speakers[0].muted = True
    rir_muted = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_muted["silent"] is True
    assert float(np.max(np.abs(rir_muted["rir_stereo"]))) == 0.0

    proj.speakers.clear()
    rir_deleted = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_deleted["silent"] is True


def test_5_second_speaker_and_polarity_interference():
    proj = build_preset_project("conference_room")
    proj.speakers = [
        SpeakerDevice(id="s1", name="L", position=Point3D(x=-1.5, y=1.5, z=-1.5)),
        SpeakerDevice(id="s2", name="R", position=Point3D(x=1.5, y=1.5, z=-1.5)),
    ]
    proj.microphones = [
        MicrophoneDevice(id="m_center", name="Center", position=Point3D(x=0.0, y=1.5, z=1.0), azimuth_deg=180.0)
    ]
    rir_in_phase = generate_room_impulse_response(proj, return_waveform_array=True)

    # Invert polarity on s2 -> destructive interference on center axis
    proj.speakers[1].polarity_invert = True
    rir_out_phase = generate_room_impulse_response(proj, return_waveform_array=True)
    assert not np.allclose(rir_in_phase["rir_array"], rir_out_phase["rir_array"])
    # Symmetric equidistant speakers with inverted polarity cancel direct peak energy
    e_in = float(np.sum(rir_in_phase["rir_array"][:1000] ** 2))
    e_out = float(np.sum(rir_out_phase["rir_array"][:1000] ** 2))
    assert e_out < e_in


def test_6_listener_movement_changes_arrival_time_and_level():
    proj = build_preset_project("open_hall")
    proj.speakers = [SpeakerDevice(id="s1", name="PA", position=Point3D(x=0.0, y=2.0, z=-5.0))]
    proj.microphones = [MicrophoneDevice(id="m1", name="Far", position=Point3D(x=0.0, y=2.0, z=5.0), azimuth_deg=180.0)]
    refl_far = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1")

    proj.microphones[0].position.z = -2.0  # closer (3m vs 10m)
    refl_near = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1")
    assert refl_near["direct_delay_ms"] < refl_far["direct_delay_ms"]
    assert refl_near["direct_spl_db"] > refl_far["direct_spl_db"]


def test_7_material_change_updates_rir_and_decay():
    proj = build_preset_project("open_hall")
    rir_hard = generate_room_impulse_response(proj, return_waveform_array=True)

    for w in proj.room.walls:
        w.material_id = "rockwool_panel_100mm"
    proj.room.ceiling_material_id = "mineral_wool_50mm"
    rir_abs = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_abs["midband_eyring_rt60_s"] < rir_hard["midband_eyring_rt60_s"] * 0.4
    assert not np.allclose(rir_hard["rir_array"][:2000], rir_abs["rir_array"][:2000])


def test_8_window_insertion_and_open_state_changes_acoustics():
    proj = build_preset_project("conference_room")
    proj.room.openings = []
    rir_solid = generate_room_impulse_response(proj, return_waveform_array=True)

    # Insert large open window on wall_1 (acts as energy leakage opening)
    proj.room.openings.append(
        WallOpening(
            id="win_test",
            kind="window",
            wall_id=proj.room.walls[0].id,
            width=4.0,
            height=2.0,
            sill_height=0.5,
            material_id="double_glass",
            is_open=True,
        )
    )
    rir_open_win = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_open_win["midband_eyring_rt60_s"] < rir_solid["midband_eyring_rt60_s"]


def test_9_room_resizing_updates_modes_and_rir():
    proj = build_preset_project("recording_studio")
    modes_small = compute_room_modes(proj)
    f100_small = modes_small["modes"][0]["frequency_hz"]

    poly, walls = generate_room_polygon_and_walls("rectangular", 12.0, 10.0, 5.0)
    proj.room.width, proj.room.length, proj.room.height = 12.0, 10.0, 5.0
    proj.room.polygon, proj.room.walls = poly, walls
    modes_large = compute_room_modes(proj)
    f100_large = modes_large["modes"][0]["frequency_hz"]
    assert f100_large < f100_small


def test_10_and_12_live_api_continuity_and_multi_position_comparison():
    with TestClient(app) as client:
        proj = client.post("/api/presets/conference_room").json()
        proj["microphones"].append(
            MicrophoneDevice(
                id="mic_rear",
                name="Rear Seat",
                position=Point3D(x=1.5, y=1.2, z=2.0),
                azimuth_deg=180.0,
                receiver_mode="microphone",
                polar_pattern="cardioid",
            ).model_dump()
        )
        # Sequential live updates
        for x_pos in [-1.5, 0.0, 1.5]:
            proj["speakers"][0]["position"]["x"] = x_pos
            r = client.post("/api/simulate/rir/live", json={"project": proj})
            assert r.status_code == 200
            meta = json.loads(r.headers["x-sonora-rir-meta"])
            assert meta["channels"] == 2
            assert len(r.content) == meta["num_samples"] * 2 * 4

        sim = client.post("/api/simulate/full", json={"project": proj}).json()
        assert len(sim["listener_positions"]) == 2


def test_11_receiver_polar_pattern_omni_vs_cardioid():
    proj = build_preset_project("rehearsal_room")
    proj.speakers = [SpeakerDevice(id="s1", name="PA", position=Point3D(x=0.0, y=1.5, z=-2.0))]
    # Point mic AWAY from speaker (facing +Z while speaker is at -Z)
    proj.microphones = [
        MicrophoneDevice(
            id="m1",
            name="Mic",
            position=Point3D(x=0.0, y=1.5, z=1.0),
            azimuth_deg=0.0,  # facing +Z (speaker is behind mic!)
            polar_pattern="omni",
            receiver_mode="microphone",
        )
    ]
    refl_omni = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1")
    proj.microphones[0].polar_pattern = "cardioid"
    refl_card = compute_reflection_analysis(proj, speaker_id="s1", mic_id="m1")

    direct_omni = refl_omni["paths"][0]["received_db"]
    direct_card = refl_card["paths"][0]["received_db"]
    # Rear-facing cardioid rejects direct sound from behind by > 10 dB compared to omni
    assert direct_card < direct_omni - 10.0
