"""Room Impulse Response (RIR) generation, Schroeder decay analysis, WAV export, and audio convolution."""

from __future__ import annotations

import io
import math
import wave
from typing import Dict, List, Optional, Tuple

import numpy as np
import pyroomacoustics as pra
from scipy import signal

from ..config import DEFAULT_SAMPLE_RATE, OCTAVE_BANDS_HZ
from ..models.schemas import AcousticMaterial, ProjectDocument
from .atmosphere import speed_of_sound
from .geometry import RoomMetrics, analyze_room_geometry, resolve_material
from .propagation import mic_polar_gain_linear, speaker_directivity_attenuation_db
from .reverberation import compute_reverberation


def _octave_bandpass_filter(x: np.ndarray, fs: int, fc: float) -> np.ndarray:
    nyq = 0.5 * fs
    low = max(20.0, fc / math.sqrt(2.0))
    high = min(nyq * 0.94, fc * math.sqrt(2.0))
    if low >= high:
        return np.zeros_like(x)
    sos = signal.butter(2, [low / nyq, high / nyq], btype="bandpass", output="sos")
    return signal.sosfilt(sos, x)


def _schroeder_edc_and_rt(rir: np.ndarray, fs: int) -> Tuple[np.ndarray, Optional[float], Optional[float], Optional[float]]:
    """Compute Schroeder backward-integrated Energy Decay Curve (dB) and EDT, T20, T30."""
    energy = rir.astype(np.float64) ** 2
    total_e = np.sum(energy)
    if total_e <= 1e-18:
        return np.full(len(rir), -80.0), None, None, None

    edc_lin = np.cumsum(energy[::-1])[::-1] / total_e
    edc_db = 10.0 * np.log10(np.maximum(edc_lin, 1e-10))

    def fit_decay(db_start: float, db_end: float, scale_to_60: float) -> Optional[float]:
        idx = np.where((edc_db <= db_start) & (edc_db >= db_end))[0]
        if len(idx) < max(8, int(0.01 * fs)):
            return None
        t = idx / float(fs)
        y = edc_db[idx]
        slope, _ = np.polyfit(t, y, 1)
        if slope >= -0.1:
            return None
        return round(float(-60.0 / slope), 3)

    edt = fit_decay(-0.5, -10.0, 6.0)
    t20 = fit_decay(-5.0, -25.0, 3.0)
    t30 = fit_decay(-5.0, -35.0, 2.0)
    return edc_db, edt, t20, t30


def _apply_speaker_mic_eq(
    sig: np.ndarray,
    fs: int,
    spk_resp: Dict[str, float],
    mic_resp: Dict[str, float],
) -> np.ndarray:
    """Apply octave-band frequency response shaping from speaker and microphone transducers."""
    if len(sig) < 32:
        return sig
    n_fft = 1 << (len(sig) - 1).bit_length()
    n_fft = max(512, min(65536, n_fft))
    spec = np.fft.rfft(sig, n=n_fft)
    freqs = np.fft.rfftfreq(n_fft, 1.0 / fs)

    band_freqs = np.array(OCTAVE_BANDS_HZ, dtype=np.float64)
    band_gains_db = np.array(
        [float(spk_resp.get(str(f), 0.0)) + float(mic_resp.get(str(f), 0.0)) for f in OCTAVE_BANDS_HZ],
        dtype=np.float64,
    )
    if np.allclose(band_gains_db, 0.0):
        return sig

    # Log-frequency interpolation across audible range
    safe_freqs = np.maximum(20.0, freqs)
    interp_db = np.interp(np.log2(safe_freqs), np.log2(band_freqs), band_gains_db)
    interp_lin = 10.0 ** (interp_db / 20.0)
    shaped = np.fft.irfft(spec * interp_lin, n=n_fft)[: len(sig)]
    return shaped


def _effective_surface_materials_with_objects(
    project: ProjectDocument,
    metrics: RoomMetrics,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
) -> tuple[List[dict], dict, dict]:
    """Build Pyroomacoustics octave-band material dicts for walls, floor, ceiling,
    incorporating area-weighted absorption from participating SceneObjects (panels, bass traps, curtains, seating).
    """
    def to_coeffs(mat: AcousticMaterial) -> List[float]:
        d = mat.absorption.as_dict()
        return [max(0.01, min(0.99, float(d[f]))) for f in OCTAVE_BANDS_HZ]

    wall_coeffs = [to_coeffs(resolve_material(w.material_id, custom_materials)) for w in metrics.walls]
    floor_coeffs = to_coeffs(resolve_material(project.room.floor_material_id, custom_materials))
    ceil_coeffs = to_coeffs(resolve_material(project.room.ceiling_material_id, custom_materials))

    # Compute additional absorption area from participating objects (acoustic panels, curtains, bass traps, seating)
    obj_abs_by_band = [0.0] * len(OCTAVE_BANDS_HZ)
    for obj in project.objects:
        if not obj.participates_in_acoustics:
            continue
        mat = resolve_material(obj.material_id, custom_materials)
        surf_el = next((s for s in metrics.surfaces if s.id == obj.id), None)
        area = surf_el.area_m2 if surf_el else max(0.2, obj.dimensions.x * obj.dimensions.y)
        d = mat.absorption.as_dict()
        for bi, f in enumerate(OCTAVE_BANDS_HZ):
            obj_abs_by_band[bi] += area * float(d[f])

    # Blend opening surfaces (doors/windows/open portals) onto their parent wall
    openings_by_wall: Dict[str, List] = {}
    for op in project.room.openings:
        openings_by_wall.setdefault(op.wall_id, []).append(op)

    # Distribute object absorption across wall & floor boundary coefficients proportionally (area-weighted augmentation)
    total_wall_area = max(1.0, metrics.net_wall_area_m2)
    wall_mats = []
    for wi, w in enumerate(metrics.walls):
        base = wall_coeffs[wi]
        mat_obj = resolve_material(w.material_id, custom_materials)
        w_len = math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
        gross_area = max(0.1, w_len * w.height)

        # Account for openings on this wall (open windows/doors act as ~0.95 energy sink)
        wall_ops = openings_by_wall.get(w.id, [])
        if wall_ops:
            op_area_sum = 0.0
            op_abs_sum = [0.0] * len(OCTAVE_BANDS_HZ)
            for op in wall_ops:
                oa = min(gross_area * 0.85, op.width * op.height)
                op_area_sum += oa
                if op.is_open or op.kind == "opening":
                    leak = 0.78 if op.adjacent_space_rt60_s else 0.95
                    for bi in range(len(OCTAVE_BANDS_HZ)):
                        op_abs_sum[bi] += oa * leak
                else:
                    op_mat = resolve_material(op.material_id, custom_materials)
                    op_d = op_mat.absorption.as_dict()
                    for bi, f in enumerate(OCTAVE_BANDS_HZ):
                        op_abs_sum[bi] += oa * float(op_d[f])
            net_a = max(0.1, gross_area - op_area_sum)
            base = [
                (net_a * base[bi] + op_abs_sum[bi]) / gross_area
                for bi in range(len(OCTAVE_BANDS_HZ))
            ]

        w_area = gross_area
        aug = []
        for bi in range(len(OCTAVE_BANDS_HZ)):
            # Blend 70% of object absorption onto walls and 30% onto floor/ceiling
            delta_alpha = (0.7 * obj_abs_by_band[bi]) / total_wall_area
            aug.append(round(max(0.01, min(0.98, base[bi] + delta_alpha * (w_area / total_wall_area) * len(metrics.walls))), 4))
        wall_mats.append({"description": mat_obj.name, "coeffs": aug, "center_freqs": list(OCTAVE_BANDS_HZ)})

    floor_area = max(1.0, metrics.floor_area_m2)
    floor_aug = [
        round(max(0.01, min(0.98, floor_coeffs[bi] + (0.3 * obj_abs_by_band[bi]) / floor_area)), 4)
        for bi in range(len(OCTAVE_BANDS_HZ))
    ]
    # Blend ceiling & floor slightly for extrude's uniform cap material, preserving physical total absorption
    cap_aug = [
        round(max(0.01, min(0.98, 0.5 * floor_aug[bi] + 0.5 * ceil_coeffs[bi])), 4)
        for bi in range(len(OCTAVE_BANDS_HZ))
    ]
    floor_mat = {"description": "Floor/Ceiling Composite", "coeffs": cap_aug, "center_freqs": list(OCTAVE_BANDS_HZ)}
    ceil_mat = {"description": "Ceiling", "coeffs": ceil_coeffs, "center_freqs": list(OCTAVE_BANDS_HZ)}
    return wall_mats, floor_mat, ceil_mat


def generate_room_impulse_response(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
    speaker_id: Optional[str] = None,
    mic_id: Optional[str] = None,
    return_waveform_array: bool = False,
) -> dict:
    """Generate physically grounded RIR using Pyroomacoustics ISM/RayTracing + frequency-dependent material absorption.

    Supports multi-speaker superposition (when speaker_id is None or 'all'),
    speaker directivity, mic polar pattern, transducer EQ shaping, and 4 quality tiers.
    """
    m = metrics or analyze_room_geometry(project, custom_materials)
    settings = project.acoustic_settings
    fs = settings.sample_rate or DEFAULT_SAMPLE_RATE
    c = speed_of_sound(settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)

    enabled_speakers = [s for s in project.speakers if s.enabled and not s.muted]
    if speaker_id and speaker_id != "all":
        chosen = next((s for s in enabled_speakers if s.id == speaker_id), None)
        active_speakers = [chosen] if chosen else enabled_speakers
    else:
        active_speakers = enabled_speakers

    mic = next((mc for mc in project.microphones if mc.id == mic_id and mc.enabled and not mc.muted), None)
    if mic is None:
        mic = next((mc for mc in project.microphones if mc.enabled and not mc.muted), None)

    reverb_info = compute_reverberation(project, m, custom_materials)
    rt60_mid = max(0.15, float(reverb_info["midband_eyring_rt60_s"]))

    # Critical physical rule: zero active/unmuted speakers -> true silence
    if not active_speakers:
        silent_len = 128
        silent_mono = np.zeros(silent_len, dtype=np.float64)
        silent_stereo = np.zeros((2, silent_len), dtype=np.float64)
        res = {
            "classification": "silent_no_active_speakers",
            "quality": settings.quality,
            "sample_rate": fs,
            "num_samples": silent_len,
            "duration_s": round(silent_len / float(fs), 3),
            "speaker_count": 0,
            "silent": True,
            "rir_rms": 0.0,
            "rir_energy_norm": 0.0,
            "midband_eyring_rt60_s": reverb_info["midband_eyring_rt60_s"],
            "edt_s": None,
            "t20_s": None,
            "t30_s": None,
            "waveform": [{"time_ms": 0.0, "amplitude": 0.0}],
            "edc": [{"time_ms": 0.0, "db": -80.0}],
            "waterfall": [],
        }
        if return_waveform_array:
            res["rir_array"] = silent_mono
            res["rir_stereo"] = silent_stereo
        return res

    # Map coordinates: SONORA uses (X, Y=height, Z=length); Pyroomacoustics uses (X, Y=length, Z=height)
    xs = [p.x for p in m.polygon_xy]
    zs = [p.y for p in m.polygon_xy]
    x_min, x_max = min(xs), max(xs)
    z_min, z_max = min(zs), max(zs)
    y_floor = project.room.floor_elevation
    h = project.room.height

    def clamp_pra_pt(pt: List[float]) -> List[float]:
        px = max(x_min + 0.15, min(x_max - 0.15, pt[0]))
        py_height = max(y_floor + 0.15, min(y_floor + h - 0.15, pt[1]))
        pz = max(z_min + 0.15, min(z_max - 0.15, pt[2]))
        return [px - x_min, pz - z_min, py_height - y_floor]

    if mic is None:
        lx, ly, lz = m.bounding_box_m
        mic_pos = [0.0, min(1.5, ly * 0.5), min(1.5, lz * 0.25)]
    else:
        mic_pos = [mic.position.x, mic.position.y, mic.position.z]
    pra_mic = clamp_pra_pt(mic_pos)

    poly_2d = np.array([[p.x - x_min, p.y - z_min] for p in m.polygon_xy], dtype=np.float64).T

    # 4 Quality levels (+ backward-compatible aliases)
    quality_map = {
        "fast": {"max_order": 1, "ray_tracing": False, "hybrid_tail": False, "rays": 0, "max_len_s": 0.9},
        "preview": {"max_order": 1, "ray_tracing": False, "hybrid_tail": False, "rays": 0, "max_len_s": 1.0},
        "balanced": {"max_order": min(2, max(1, settings.max_reflection_order)), "ray_tracing": False, "hybrid_tail": True, "rays": 0, "max_len_s": 2.4},
        "accurate": {"max_order": min(3, max(2, settings.max_reflection_order)), "ray_tracing": True, "hybrid_tail": False, "rays": min(180, settings.ray_count), "max_len_s": 3.5},
        "high_quality": {"max_order": min(4, max(3, settings.max_reflection_order)), "ray_tracing": True, "hybrid_tail": False, "rays": min(550, max(350, settings.ray_count)), "max_len_s": 4.5},
        "high_accuracy": {"max_order": min(4, max(3, settings.max_reflection_order)), "ray_tracing": True, "hybrid_tail": False, "rays": min(550, max(350, settings.ray_count)), "max_len_s": 4.5},
    }
    quality_cfg = quality_map.get(settings.quality, quality_map["balanced"])

    wall_mats, floor_mat, _ceil_mat = _effective_surface_materials_with_objects(project, m, custom_materials)

    # Active speakers are guaranteed non-empty here
    nominal_sources = [(s, [s.position.x, s.position.y, s.position.z]) for s in active_speakers]

    used_fallback = False
    combined_rir: Optional[np.ndarray] = None
    combined_l: Optional[np.ndarray] = None
    combined_r: Optional[np.ndarray] = None

    # Listener right-ear unit vector in XZ plane: az=0 (+Z) -> (-1, 0, 0), az=180 (-Z) -> (+1, 0, 0)
    mic_az_rad = math.radians(mic.azimuth_deg if mic else 180.0)
    mic_el_rad = math.radians(mic.elevation_deg if mic else 0.0)
    right_vec = (-math.cos(mic_az_rad), 0.0, math.sin(mic_az_rad))
    fwd_vec = (
        math.cos(mic_el_rad) * math.sin(mic_az_rad),
        math.sin(mic_el_rad),
        math.cos(mic_el_rad) * math.cos(mic_az_rad),
    )
    is_binaural_listener = (mic.receiver_mode == "human_listener") if mic else True
    head_radius_m = 0.0875  # 17.5 cm interaural spacing
    left_ear_pos = [
        mic_pos[0] - head_radius_m * right_vec[0],
        mic_pos[1],
        mic_pos[2] - head_radius_m * right_vec[2],
    ]
    right_ear_pos = [
        mic_pos[0] + head_radius_m * right_vec[0],
        mic_pos[1],
        mic_pos[2] + head_radius_m * right_vec[2],
    ]
    pra_left_ear = clamp_pra_pt(left_ear_pos)
    pra_right_ear = clamp_pra_pt(right_ear_pos)
    speaker_telemetry: List[dict] = []

    try:
        avg_scat = sum(
            (w.scattering_override if w.scattering_override is not None else resolve_material(w.material_id, custom_materials).scattering)
            for w in m.walls
        ) / max(1, len(m.walls))

        room_pra = pra.Room.from_corners(
            poly_2d,
            fs=fs,
            max_order=quality_cfg["max_order"],
            materials=pra.Material(wall_mats[0]["coeffs"][2], avg_scat)
            if len(wall_mats) == 0
            else [pra.Material(wm, avg_scat) for wm in wall_mats],
            air_absorption=settings.air_absorption_enabled,
            ray_tracing=quality_cfg["ray_tracing"],
            temperature=settings.temperature_c,
            humidity=settings.humidity_pct,
        )
        room_pra.extrude(h, materials=pra.Material(floor_mat, avg_scat))
        if quality_cfg["ray_tracing"]:
            room_pra.set_ray_tracing(
                n_rays=quality_cfg["rays"],
                receiver_radius=0.5,
                energy_thres=1e-6,
            )

        for _spk, src_pt in nominal_sources:
            room_pra.add_source(clamp_pra_pt(src_pt))
        if is_binaural_listener:
            room_pra.add_microphone(pra_left_ear)
            room_pra.add_microphone(pra_right_ear)
        else:
            room_pra.add_microphone(pra_mic)
        room_pra.compute_rir()

        # Superpose all speaker RIRs (interference + directivity + transducer EQ + gain)
        for idx, (spk, src_pt) in enumerate(nominal_sources):
            if is_binaural_listener:
                rir_l_i = np.array(room_pra.rir[0][idx], dtype=np.float64)
                rir_r_i = np.array(room_pra.rir[1][idx], dtype=np.float64)
                rir_i = 0.5 * (
                    np.pad(rir_l_i, (0, max(0, len(rir_r_i) - len(rir_l_i))))
                    + np.pad(rir_r_i, (0, max(0, len(rir_l_i) - len(rir_r_i))))
                )
            else:
                rir_i = np.array(room_pra.rir[0][idx], dtype=np.float64)
                rir_l_i = rir_i.copy()
                rir_r_i = rir_i.copy()

            if spk is not None:
                vec = (mic_pos[0] - src_pt[0], mic_pos[1] - src_pt[1], mic_pos[2] - src_pt[2])
                dist = max(0.1, math.sqrt(vec[0] ** 2 + vec[1] ** 2 + vec[2] ** 2))
                dir_db = speaker_directivity_attenuation_db(spk, vec, 1000.0)
                # Do NOT force microphone polar-pattern behaviour onto the binaural human listener
                mic_g = (
                    1.0
                    if is_binaural_listener or mic is None
                    else mic_polar_gain_linear(mic, (vec[0] / dist, vec[1] / dist, vec[2] / dist), dist, 1000.0)
                )
                # Relative speaker level weighting (normalized around 96 dB nominal sensitivity)
                level_lin = 10.0 ** ((spk.sensitivity_db_1w1m - 96.0 + spk.gain_db) / 20.0)
                if spk.polarity_invert:
                    level_lin = -level_lin
                direct_scale = (10.0 ** (dir_db / 20.0)) * mic_g
                direct_sample = min(len(rir_i) - 1, int((dist / c) * fs))
                win_lo = max(0, direct_sample - int(0.002 * fs))
                win_hi = min(len(rir_i), direct_sample + int(0.004 * fs))
                rir_i[win_lo:win_hi] *= max(0.08, direct_scale)
                rir_i *= level_lin
                if spk.delay_ms > 0.0:
                    d_samp = int((spk.delay_ms / 1000.0) * fs)
                    if d_samp > 0:
                        rir_i = np.pad(rir_i, (d_samp, 0))
                        rir_l_i = np.pad(rir_l_i, (d_samp, 0))
                        rir_r_i = np.pad(rir_r_i, (d_samp, 0))
                if settings.quality != "fast":
                    mic_resp = {} if is_binaural_listener else (mic.freq_response_db if mic is not None else {})
                    rir_i = _apply_speaker_mic_eq(rir_i, fs, spk.freq_response_db, mic_resp)
                    rir_l_i = _apply_speaker_mic_eq(rir_l_i, fs, spk.freq_response_db, mic_resp)
                    rir_r_i = _apply_speaker_mic_eq(rir_r_i, fs, spk.freq_response_db, mic_resp)

                u_to_spk = (-vec[0] / dist, -vec[1] / dist, -vec[2] / dist)
                lat = max(-1.0, min(1.0, u_to_spk[0] * right_vec[0] + u_to_spk[2] * right_vec[2]))
                fwd_dot = max(-1.0, min(1.0, u_to_spk[0] * fwd_vec[0] + u_to_spk[1] * fwd_vec[1] + u_to_spk[2] * fwd_vec[2]))
                rel_az_deg = round(math.degrees(math.atan2(lat, fwd_dot)), 1)
                dist_l = math.dist(src_pt, left_ear_pos)
                dist_r = math.dist(src_pt, right_ear_pos)

                speaker_telemetry.append(
                    {
                        "id": spk.id,
                        "name": spk.name,
                        "distance_m": round(dist, 2),
                        "distance_l_m": round(dist_l, 3),
                        "distance_r_m": round(dist_r, 3),
                        "arrival_ms": round((dist / c) * 1000.0 + spk.delay_ms, 2),
                        "itd_ms": round(((dist_l - dist_r) / c) * 1000.0, 3),
                        "rel_azimuth_deg": rel_az_deg,
                    }
                )

                if is_binaural_listener:
                    # Head-shadowing ILD on contralateral ear (direct/early path)
                    ild_contra = 10.0 ** ((-7.5 * abs(lat)) / 20.0)
                    ild_ipsi = 10.0 ** ((1.5 * abs(lat)) / 20.0)
                    rir_l_i = rir_l_i * level_lin
                    rir_r_i = rir_r_i * level_lin
                    rir_l_i[win_lo : min(len(rir_l_i), win_hi)] *= max(0.08, direct_scale) * (ild_contra if lat >= 0 else ild_ipsi)
                    rir_r_i[win_lo : min(len(rir_r_i), win_hi)] *= max(0.08, direct_scale) * (ild_ipsi if lat >= 0 else ild_contra)
                else:
                    rir_l_i = rir_i
                    rir_r_i = rir_i
            else:
                rir_l_i = rir_i
                rir_r_i = rir_i

            if combined_rir is None:
                combined_rir = rir_i
                combined_l = rir_l_i
                combined_r = rir_r_i
            else:
                max_n = max(len(combined_rir), len(rir_i))
                combined_rir = np.pad(combined_rir, (0, max_n - len(combined_rir))) + np.pad(rir_i, (0, max_n - len(rir_i)))
                max_lr = max(len(combined_l), len(rir_l_i), len(rir_r_i))
                combined_l = np.pad(combined_l, (0, max_lr - len(combined_l))) + np.pad(rir_l_i, (0, max_lr - len(rir_l_i)))
                combined_r = np.pad(combined_r, (0, max_lr - len(combined_r))) + np.pad(rir_r_i, (0, max_lr - len(rir_r_i)))

        rir = combined_rir if combined_rir is not None else np.array([1.0], dtype=np.float64)

        # In balanced mode, augment exact ISM early reflections with octave-band Eyring diffuse tail
        if quality_cfg.get("hybrid_tail"):
            target_dur = min(quality_cfg["max_len_s"], max(0.5, rt60_mid * 1.15))
            n_target = int(target_dur * fs)
            if len(rir) < n_target:
                rir = np.pad(rir, (0, n_target - len(rir)))
            direct_d = min(
                (math.dist(sp_pt, mic_pos) for _s, sp_pt in nominal_sources),
                default=2.0,
            )
            tail_start = min(n_target - 1, int(((direct_d + 4.0) / c) * fs))
            t_tail = np.arange(n_target - tail_start, dtype=np.float64) / float(fs)
            rng = np.random.default_rng(101)
            noise = rng.standard_normal(len(t_tail))
            peak_ism = float(np.max(np.abs(rir))) if len(rir) else 1.0
            tail = np.zeros(len(t_tail), dtype=np.float64)
            for band_info in reverb_info["bands"]:
                fc = band_info["frequency_hz"]
                rt_b = max(0.12, band_info["eyring_rt60_s"])
                tau = rt_b / (3.0 * math.log(10.0))
                env = np.exp(-t_tail / tau)
                tail += _octave_bandpass_filter(noise * env, fs, float(fc)) * 0.09
            # Smooth 15ms fade-in at tail junction
            fade_n = min(len(tail), int(0.015 * fs))
            if fade_n > 2:
                tail[:fade_n] *= np.linspace(0.0, 1.0, fade_n)
            rir[tail_start:n_target] += tail * peak_ism
            if combined_l is not None and combined_r is not None:
                if len(combined_l) < n_target:
                    combined_l = np.pad(combined_l, (0, n_target - len(combined_l)))
                if len(combined_r) < n_target:
                    combined_r = np.pad(combined_r, (0, n_target - len(combined_r)))
                combined_l[tail_start:n_target] += tail * peak_ism
                # Decorrelated diffuse tail with identical RMS energy for R ear in binaural listener mode
                if is_binaural_listener:
                    alt = np.where((np.arange(len(tail)) & 1) == 0, 1.0, -1.0)
                    tail_r = tail * (0.85 + 0.15 * alt)
                    rms_l = float(np.sqrt(np.mean(tail ** 2))) + 1e-12
                    rms_r = float(np.sqrt(np.mean(tail_r ** 2))) + 1e-12
                    tail_r = tail_r * (rms_l / rms_r)
                else:
                    tail_r = tail
                combined_r[tail_start:n_target] += tail_r * peak_ism
    except Exception:
        used_fallback = True
        dur = min(quality_cfg["max_len_s"], max(0.4, rt60_mid * 1.4))
        n_samples = int(dur * fs)
        t = np.arange(n_samples) / float(fs)
        rng = np.random.default_rng(42)
        noise = rng.standard_normal(n_samples)
        rir = np.zeros(n_samples, dtype=np.float64)
        for spk, src_pt in nominal_sources:
            direct_dist = max(0.2, math.dist(src_pt, mic_pos))
            direct_idx = min(n_samples - 1, int((direct_dist / c) * fs))
            spk_gain = 10.0 ** (((spk.gain_db if spk else 0.0) + ((spk.sensitivity_db_1w1m - 96.0) if spk else 0.0)) / 20.0)
            if spk and spk.polarity_invert:
                spk_gain = -spk_gain
            for band_info in reverb_info["bands"]:
                fc = band_info["frequency_hz"]
                rt_b = max(0.1, band_info["eyring_rt60_s"])
                tau = rt_b / (3.0 * math.log(10.0))
                env = np.exp(-np.maximum(0.0, t - direct_dist / c) / tau)
                env[:direct_idx] = 0.0
                band_tail = _octave_bandpass_filter(noise * env, fs, float(fc))
                rir += band_tail * 0.10 * spk_gain
            rir[direct_idx] += (1.0 / max(0.5, direct_dist)) * spk_gain
        combined_l = rir.copy()
        combined_r = rir.copy()

    # Trim to quality tier max length while keeping at least 0.35s
    max_len = min(len(rir), int(quality_cfg["max_len_s"] * fs))
    rir = rir[:max_len]
    if combined_l is None or combined_r is None:
        combined_l = rir.copy()
        combined_r = rir.copy()
    combined_l = combined_l[:max_len]
    combined_r = combined_r[:max_len]
    if len(combined_l) < len(rir):
        combined_l = np.pad(combined_l, (0, len(rir) - len(combined_l)))
    if len(combined_r) < len(rir):
        combined_r = np.pad(combined_r, (0, len(rir) - len(combined_r)))

    peak_l = float(np.max(np.abs(combined_l))) if len(combined_l) else 0.0
    peak_r = float(np.max(np.abs(combined_r))) if len(combined_r) else 0.0
    peak = max(float(np.max(np.abs(rir))) if len(rir) else 0.0, peak_l, peak_r, 1e-9)
    rir_norm = rir / peak
    rir_stereo = np.stack([combined_l / peak, combined_r / peak], axis=0)

    edc_db, edt, t20, t30 = _schroeder_edc_and_rt(rir_norm, fs)
    rir_rms = float(np.sqrt(np.mean(rir_norm ** 2))) if len(rir_norm) else 0.1
    rir_energy_sum = float(np.sqrt(np.sum(rir_norm ** 2))) if len(rir_norm) else 1.0

    # Downsample waveform and EDC for clean frontend charting (~500 points)
    n_pts = 450
    if len(rir_norm) > n_pts:
        step = len(rir_norm) // n_pts
        # Peak-preserving envelope bins for waveform
        bins = (len(rir_norm) // step) * step
        reshaped = rir_norm[:bins].reshape(-1, step)
        idx_max = np.argmax(np.abs(reshaped), axis=1)
        wf_vals = reshaped[np.arange(reshaped.shape[0]), idx_max]
        wf_times_ms = ((np.arange(len(wf_vals)) * step + idx_max) / float(fs)) * 1000.0
        edc_vals = edc_db[:bins:step]
    else:
        wf_vals = rir_norm
        wf_times_ms = (np.arange(len(rir_norm)) / float(fs)) * 1000.0
        edc_vals = edc_db

    # Waterfall / Spectral Decay (slice STFT over time)
    waterfall = []
    if len(rir_norm) >= 512:
        f_stft, t_stft, Zxx = signal.stft(rir_norm, fs=fs, nperseg=512, noverlap=384)
        mag_db = 20.0 * np.log10(np.maximum(np.abs(Zxx), 1e-6))
        freq_targets = [125, 250, 500, 1000, 2000, 4000, 8000]
        time_indices = np.linspace(0, len(t_stft) - 1, min(16, len(t_stft)), dtype=int)
        for ti in time_indices:
            row = {"time_ms": round(float(t_stft[ti]) * 1000.0, 1)}
            for ft in freq_targets:
                fi = int(np.argmin(np.abs(f_stft - ft)))
                row[f"hz_{ft}"] = round(float(mag_db[fi, ti]), 1)
            waterfall.append(row)

    result = {
        "classification": "fallback_filtered_noise_rir" if used_fallback else "pyroomacoustics_ism_raytracing_rir",
        "quality": settings.quality,
        "sample_rate": fs,
        "num_samples": len(rir_norm),
        "duration_s": round(len(rir_norm) / float(fs), 3),
        "speaker_count": len(nominal_sources),
        "silent": False,
        "receiver_mode": mic.receiver_mode if mic else "human_listener",
        "binaural_telemetry": {
            "left_ear_energy": round(float(np.sum(rir_stereo[0][: min(len(rir_stereo[0]), int(0.05 * fs))] ** 2)), 4),
            "right_ear_energy": round(float(np.sum(rir_stereo[1][: min(len(rir_stereo[1]), int(0.05 * fs))] ** 2)), 4),
            "ild_db": round(
                10.0
                * math.log10(
                    max(1e-9, float(np.sum(rir_stereo[0][: min(len(rir_stereo[0]), int(0.05 * fs))] ** 2)))
                    / max(1e-9, float(np.sum(rir_stereo[1][: min(len(rir_stereo[1]), int(0.05 * fs))] ** 2)))
                ),
                2,
            ),
            "speakers": speaker_telemetry,
        },
        "rir_rms": round(rir_rms, 6),
        "rir_energy_norm": round(rir_energy_sum, 4),
        "midband_eyring_rt60_s": reverb_info["midband_eyring_rt60_s"],
        "edt_s": edt,
        "t20_s": t20,
        "t30_s": t30,
        "waveform": [
            {"time_ms": round(float(t_ms), 2), "amplitude": round(float(v), 5)}
            for t_ms, v in zip(wf_times_ms, wf_vals)
        ],
        "edc": [
            {"time_ms": round(float(t_ms), 2), "db": round(float(d), 2)}
            for t_ms, d in zip(wf_times_ms[: len(edc_vals)], edc_vals)
        ],
        "waterfall": waterfall,
    }
    if return_waveform_array:
        result["rir_array"] = rir_norm
        result["rir_stereo"] = rir_stereo
    return result


def encode_wav_bytes(samples: np.ndarray, sample_rate: int = DEFAULT_SAMPLE_RATE) -> bytes:
    """Encode float32/float64 mono or stereo array (-1..1) as 16-bit PCM WAV bytes."""
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        n_channels = 1 if pcm.ndim == 1 else pcm.shape[1]
        wf.setnchannels(n_channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def decode_wav_bytes(raw_bytes: bytes) -> Tuple[np.ndarray, int]:
    """Decode PCM WAV bytes to normalized float64 mono signal and sample rate."""
    buf = io.BytesIO(raw_bytes)
    with wave.open(buf, "rb") as wf:
        sr = wf.getframerate()
        sw = wf.getsampwidth()
        n_ch = wf.getnchannels()
        frames = wf.readframes(wf.getnframes())

    if sw == 1:
        data = (np.frombuffer(frames, dtype=np.uint8).astype(np.float64) - 128.0) / 128.0
    elif sw == 2:
        data = np.frombuffer(frames, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 4:
        data = np.frombuffer(frames, dtype=np.int32).astype(np.float64) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sw} bytes")

    if n_ch > 1:
        data = data.reshape(-1, n_ch).mean(axis=1)
    return data, sr


def convolve_audio_with_rir(audio: np.ndarray, audio_sr: int, rir: np.ndarray, rir_sr: int, wet_mix: float = 1.0) -> Tuple[np.ndarray, int]:
    """FFT-convolve dry audio with simulated Room Impulse Response."""
    if audio_sr != rir_sr:
        num = int(len(audio) * (rir_sr / float(audio_sr)))
        audio = signal.resample(audio, max(1, num))

    convolved = signal.fftconvolve(audio, rir, mode="full")
    # Energy-preserving normalization relative to dry peak
    dry_rms = float(np.sqrt(np.mean(audio ** 2))) if len(audio) else 1.0
    wet_rms = float(np.sqrt(np.mean(convolved[: len(audio)] ** 2))) if len(convolved) else 1.0
    if wet_rms > 1e-9 and dry_rms > 1e-9:
        convolved = convolved * (dry_rms / wet_rms)

    if wet_mix < 0.999:
        dry_padded = np.pad(audio, (0, max(0, len(convolved) - len(audio))))
        out = (1.0 - wet_mix) * dry_padded[: len(convolved)] + wet_mix * convolved
    else:
        out = convolved

    peak = float(np.max(np.abs(out))) if len(out) else 1.0
    if peak > 0.95:
        out = out * (0.95 / peak)
    return out, rir_sr
