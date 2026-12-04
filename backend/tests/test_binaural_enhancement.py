"""Acceptance tests A-J for Real-Time Binaural Spatial Audio & Dynamic Acoustic Response."""

from __future__ import annotations

import numpy as np

from app.acoustics.modes import compute_room_modes
from app.acoustics.propagation import compute_reflection_analysis
from app.acoustics.rir import generate_room_impulse_response
from app.models.presets import build_preset_project, generate_room_polygon_and_walls
from app.models.schemas import MicrophoneDevice, Point3D, SpeakerDevice, WallOpening


def test_a_left_speaker_binaural_cues():
    proj = build_preset_project("recording_studio")
    proj.microphones = [
        MicrophoneDevice(
            id="listener",
            name="Human Listener",
            position=Point3D(x=0.0, y=1.25, z=1.0),
            azimuth_deg=180.0,  # facing -Z
            receiver_mode="human_listener",
        )
    ]
    proj.speakers = [
        SpeakerDevice(id="spk_l", name="Left", position=Point3D(x=-2.2, y=1.25, z=-0.5))
    ]
    rir = generate_room_impulse_response(proj, return_waveform_array=True)
    sl, sr = rir["rir_stereo"][0], rir["rir_stereo"][1]
    assert np.sum(sl ** 2) > np.sum(sr ** 2)
    assert np.sum(sr ** 2) > 0.0  # Both ears receive sound
    assert rir["binaural_telemetry"]["ild_db"] > 0.0


def test_b_listener_movement_changes_direct_level_and_ear_balance():
    proj = build_preset_project("open_hall")
    proj.speakers = [SpeakerDevice(id="spk_l", name="Left", position=Point3D(x=-3.0, y=1.5, z=-1.0))]
    proj.microphones = [
        MicrophoneDevice(
            id="listener",
            name="Listener",
            position=Point3D(x=2.0, y=1.5, z=2.0),
            azimuth_deg=180.0,
            receiver_mode="human_listener",
        )
    ]
    refl_far = compute_reflection_analysis(proj, speaker_id="spk_l", mic_id="listener")
    rir_far = generate_room_impulse_response(proj, return_waveform_array=True)

    # Move listener closer to left speaker
    proj.microphones[0].position = Point3D(x=-2.0, y=1.5, z=0.2)
    refl_near = compute_reflection_analysis(proj, speaker_id="spk_l", mic_id="listener")
    rir_near = generate_room_impulse_response(proj, return_waveform_array=True)

    assert refl_near["direct_spl_db"] > refl_far["direct_spl_db"]
    assert refl_near["direct_delay_ms"] < refl_far["direct_delay_ms"]
    assert rir_near["binaural_telemetry"]["ild_db"] != rir_far["binaural_telemetry"]["ild_db"]


def test_c_listener_rotation_180_flips_binaural_ears():
    proj = build_preset_project("recording_studio")
    proj.speakers = [SpeakerDevice(id="s1", name="Side", position=Point3D(x=-2.0, y=1.25, z=0.0))]
    proj.microphones = [
        MicrophoneDevice(
            id="listener",
            name="Listener",
            position=Point3D(x=0.0, y=1.25, z=0.0),
            azimuth_deg=180.0,  # -X is Left ear
            receiver_mode="human_listener",
        )
    ]
    rir_180 = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_180["binaural_telemetry"]["ild_db"] > 0.0  # Left louder

    # Rotate 180 deg -> facing +Z, now -X is Right ear
    proj.microphones[0].azimuth_deg = 0.0
    rir_0 = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_0["binaural_telemetry"]["ild_db"] < 0.0  # Right louder


def test_d_to_j_dynamic_room_material_window_mute_and_multi_speaker():
    proj = build_preset_project("conference_room")
    # TEST J: Mute all speakers -> silence
    for s in proj.speakers:
        s.muted = True
    rir_muted = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_muted["silent"] is True
    assert float(np.max(np.abs(rir_muted["rir_stereo"]))) == 0.0

    # Unmute & add 2nd speaker (TEST H)
    for s in proj.speakers:
        s.muted = False
    proj.speakers.append(SpeakerDevice(id="s2", name="Spk2", position=Point3D(x=1.5, y=1.5, z=-1.5), delay_ms=5.0))
    rir_two = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_two["speaker_count"] == 2

    # TEST E: Material change
    for w in proj.room.walls:
        w.material_id = "rockwool_panel_100mm"
    rir_abs = generate_room_impulse_response(proj, return_waveform_array=True)
    assert rir_abs["midband_eyring_rt60_s"] < rir_two["midband_eyring_rt60_s"]

    # TEST F: Room resizing
    modes_before = compute_room_modes(proj)["modes"][0]["frequency_hz"]
    poly, walls = generate_room_polygon_and_walls("rectangular", 12.0, 14.0, 4.5)
    proj.room.width, proj.room.length, proj.room.height = 12.0, 14.0, 4.5
    proj.room.polygon, proj.room.walls = poly, walls
    modes_after = compute_room_modes(proj)["modes"][0]["frequency_hz"]
    assert modes_after < modes_before

    # TEST G: Open window insertion
    rt_before = generate_room_impulse_response(proj)["midband_eyring_rt60_s"]
    proj.room.openings.append(
        WallOpening(id="w1", kind="window", wall_id=proj.room.walls[0].id, width=4.0, height=2.0, is_open=True)
    )
    rt_after = generate_room_impulse_response(proj)["midband_eyring_rt60_s"]
    assert rt_after < rt_before
