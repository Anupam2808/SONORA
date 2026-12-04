"""Sound propagation, directivity, reflections (ISM + rays), diffraction, SPL map, and feedback risk."""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

from ..config import OCTAVE_BANDS_HZ
from ..models.schemas import (
    AcousticMaterial,
    MicrophoneDevice,
    Point3D,
    ProjectDocument,
    SpeakerDevice,
)
from .atmosphere import air_absorption_db_per_m, speed_of_sound
from .geometry import RoomMetrics, analyze_room_geometry, resolve_material, wall_normal_inward


def _vec_sub(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _vec_dot(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _vec_norm(a: Tuple[float, float, float]) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def _vec_unit(a: Tuple[float, float, float]) -> Tuple[float, float, float]:
    n = _vec_norm(a)
    if n < 1e-9:
        return (0.0, 0.0, 1.0)
    return (a[0] / n, a[1] / n, a[2] / n)


def speaker_forward_vector(spk: SpeakerDevice) -> Tuple[float, float, float]:
    """Convert azimuth_deg (0=+Z, 90=+X) and elevation_deg to unit 3D vector."""
    az = math.radians(spk.azimuth_deg)
    el = math.radians(spk.elevation_deg)
    return (
        math.cos(el) * math.sin(az),
        math.sin(el),
        math.cos(el) * math.cos(az),
    )


def mic_forward_vector(mic: MicrophoneDevice) -> Tuple[float, float, float]:
    az = math.radians(mic.azimuth_deg)
    el = math.radians(mic.elevation_deg)
    return (
        math.cos(el) * math.sin(az),
        math.sin(el),
        math.cos(el) * math.cos(az),
    )


def speaker_directivity_attenuation_db(
    spk: SpeakerDevice,
    direction_to_target: Tuple[float, float, float],
    freq_hz: float,
) -> float:
    """Simplified frequency-dependent directivity cone model (dB <= 0)."""
    if spk.directivity_model == "omnidirectional" or spk.speaker_type == "subwoofer":
        return 0.0

    fwd = speaker_forward_vector(spk)
    u_dir = _vec_unit(direction_to_target)
    cos_theta = max(-1.0, min(1.0, _vec_dot(fwd, u_dir)))
    angle_deg = math.degrees(math.acos(cos_theta))

    # Project off-axis into horizontal and vertical components approximately
    az_fwd = math.atan2(fwd[0], fwd[2])
    az_tgt = math.atan2(u_dir[0], u_dir[2])
    d_az = abs(math.degrees(math.atan2(math.sin(az_tgt - az_fwd), math.cos(az_tgt - az_fwd))))
    d_el = abs(math.degrees(math.asin(max(-1.0, min(1.0, u_dir[1]))) - math.asin(max(-1.0, min(1.0, fwd[1])))))

    half_h = max(10.0, spk.coverage_h_deg * 0.5)
    half_v = max(10.0, spk.coverage_v_deg * 0.5)

    # Directivity increases with frequency (low frequencies are more omnidirectional)
    freq_factor = min(1.0, max(0.15, math.log10(max(60.0, freq_hz) / 50.0) / 1.5))

    norm_off = math.sqrt((d_az / half_h) ** 2 + (d_el / half_v) ** 2)
    if norm_off <= 1.0:
        # Smooth -6 dB edge of coverage cone
        atten = -6.0 * (norm_off ** 2) * freq_factor
    else:
        # Beyond nominal coverage: smooth roll-off down to -24 dB rear rejection
        atten = -(6.0 + min(18.0, 12.0 * (norm_off - 1.0))) * freq_factor
    if angle_deg > 110.0:
        atten = min(atten, -12.0 * freq_factor)
    return round(atten, 3)


def mic_polar_gain_linear(
    mic: MicrophoneDevice,
    arrival_from_source_unit: Tuple[float, float, float],
    distance_m: float,
    freq_hz: float,
) -> float:
    """First-order gradient microphone polar pickup pattern + optional proximity effect."""
    fwd = mic_forward_vector(mic)
    # Sound arriving AT mic from source means incoming vector toward source = -arrival
    to_source = (-arrival_from_source_unit[0], -arrival_from_source_unit[1], -arrival_from_source_unit[2])
    cos_theta = max(-1.0, min(1.0, _vec_dot(fwd, _vec_unit(to_source))))

    pattern_b = {
        "omni": 0.0,
        "cardioid": 0.5,
        "supercardioid": 0.63,
        "hypercardioid": 0.75,
        "figure8": 1.0,
    }.get(mic.polar_pattern, 0.5)

    gain = abs((1.0 - pattern_b) + pattern_b * cos_theta)
    gain = max(0.04, gain)

    # Simplified proximity effect for directional mics close (< 0.5m) at low frequencies
    if mic.proximity_effect_enabled and pattern_b > 0.0 and distance_m < 0.6 and freq_hz <= 250.0:
        prox_db = min(8.0, (0.6 - distance_m) * 10.0 * pattern_b * (250.0 / max(40.0, freq_hz)) * 0.4)
        gain *= 10.0 ** (prox_db / 20.0)
    return gain


def _point_in_segment_2d(px: float, pz: float, ax: float, az: float, bx: float, bz: float, tol: float = 0.05) -> bool:
    abx, abz = bx - ax, bz - az
    apx, apz = px - ax, pz - az
    ab_len2 = abx * abx + abz * abz
    if ab_len2 < 1e-8:
        return False
    t = (apx * abx + apz * abz) / ab_len2
    if t < -tol or t > 1.0 + tol:
        return False
    proj_x = ax + t * abx
    proj_z = az + t * abz
    return math.hypot(px - proj_x, pz - proj_z) <= 0.15


def _line_plane_intersection_vertical_wall(
    src_img: Tuple[float, float, float],
    dst: Tuple[float, float, float],
    ax: float,
    az: float,
    bx: float,
    bz: float,
    nx: float,
    nz: float,
) -> Optional[Tuple[float, float, float]]:
    d = _vec_sub(dst, src_img)
    denom = d[0] * nx + d[2] * nz
    if abs(denom) < 1e-8:
        return None
    t = ((ax - src_img[0]) * nx + (az - src_img[2]) * nz) / denom
    if t <= 0.001 or t >= 0.999:
        return None
    hit = (src_img[0] + t * d[0], src_img[1] + t * d[1], src_img[2] + t * d[2])
    if _point_in_segment_2d(hit[0], hit[2], ax, az, bx, bz):
        return hit
    return None


def _check_obstacle_diffraction(
    src: Tuple[float, float, float],
    dst: Tuple[float, float, float],
    project: ProjectDocument,
) -> Optional[dict]:
    """Check if an architectural pillar/stage/balcony blocks direct line-of-sight and approximate diffraction loss."""
    dx = dst[0] - src[0]
    dy = dst[1] - src[1]
    dz = dst[2] - src[2]
    total_d = math.sqrt(dx * dx + dy * dy + dz * dz)
    if total_d < 0.2:
        return None

    for obj in project.objects:
        if obj.kind not in {"pillar", "beam", "balcony", "stage"}:
            continue
        ox, oy, oz = obj.position.x, obj.position.y, obj.position.z
        hx, hy, hz = obj.dimensions.x * 0.5, obj.dimensions.y * 0.5, obj.dimensions.z * 0.5
        # Sample 12 points along direct ray
        for k in range(1, 12):
            t = k / 12.0
            px = src[0] + t * dx
            py = src[1] + t * dy
            pz = src[2] + t * dz
            if (ox - hx <= px <= ox + hx) and (oy - hy <= py <= oy + hy) and (oz - hz <= pz <= oz + hz):
                # Maekawa-style simplified Fresnel diffraction path difference
                bypass_y = oy + hy + 0.15
                d1 = math.dist(src, (ox, bypass_y, oz))
                d2 = math.dist((ox, bypass_y, oz), dst)
                delta = max(0.01, (d1 + d2) - total_d)
                # At 1 kHz (lambda=0.343m), Fresnel N = 2*delta/lambda -> attenuation ~ 5 + 20*log10(sqrt(2*pi*N)/tanh(...))
                fresnel_n = 2.0 * delta / 0.343
                loss_db = min(22.0, 5.0 + 10.0 * math.log10(max(1.0, 3.0 + 20.0 * fresnel_n)))
                return {
                    "object_id": obj.id,
                    "object_name": obj.name,
                    "path_difference_m": round(delta, 3),
                    "estimated_1khz_diffraction_loss_db": round(loss_db, 2),
                    "model": "Simplified Maekawa single-edge Fresnel approximation",
                }
    return None


def compute_reflection_analysis(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
    speaker_id: Optional[str] = None,
    mic_id: Optional[str] = None,
    freq_hz: float = 1000.0,
) -> dict:
    """Compute direct sound, 1st & 2nd order ISM reflections, arrival times, levels, and flutter echo risk."""
    m = metrics or analyze_room_geometry(project, custom_materials)
    settings = project.acoustic_settings
    c = speed_of_sound(settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)

    spk = next((s for s in project.speakers if s.id == speaker_id), None)
    if spk is None:
        spk = next((s for s in project.speakers if s.enabled), None)
    mic = next((mc for mc in project.microphones if mc.id == mic_id), None)
    if mic is None:
        mic = next((mc for mc in project.microphones if mc.enabled), None)

    if spk is None or mic is None:
        return {
            "classification": "geometric_ism_simulation",
            "paths": [],
            "direct_delay_ms": None,
            "flutter_echo_risks": [],
            "early_reflection_count": 0,
            "discrete_echo_candidates": [],
            "note": "Place at least one speaker and one microphone to trace reflection paths.",
        }

    src = (spk.position.x, spk.position.y, spk.position.z)
    dst = (mic.position.x, mic.position.y, mic.position.z)

    # Nearest octave band for absorption lookup
    nearest_band = min(OCTAVE_BANDS_HZ, key=lambda b: abs(b - freq_hz))
    air_db_m = (
        air_absorption_db_per_m(freq_hz, settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)
        if settings.air_absorption_enabled
        else 0.0
    )

    # Reference SPL at 1m given nominal electrical input (1W + gain_db)
    base_spl_1m = spk.sensitivity_db_1w1m + spk.gain_db

    paths: List[dict] = []

    # 0th order: Direct sound
    d_vec = _vec_sub(dst, src)
    d_dist = max(0.05, _vec_norm(d_vec))
    dir_atten_db = speaker_directivity_attenuation_db(spk, d_vec, freq_hz)
    mic_gain = mic_polar_gain_linear(mic, _vec_unit(d_vec), d_dist, freq_hz)
    mic_gain_db = 20.0 * math.log10(mic_gain)
    diffraction = _check_obstacle_diffraction(src, dst, project)
    diff_loss = diffraction["estimated_1khz_diffraction_loss_db"] if diffraction else 0.0

    direct_spl = base_spl_1m + dir_atten_db - 20.0 * math.log10(d_dist) - air_db_m * d_dist - diff_loss
    direct_received_spl = direct_spl + mic_gain_db
    direct_delay_ms = (d_dist / c) * 1000.0

    paths.append(
        {
            "id": "direct",
            "order": 0,
            "category": "direct_sound",
            "surface_names": ["Direct Air Path"],
            "points": [list(src), list(dst)],
            "distance_m": round(d_dist, 3),
            "arrival_ms": round(direct_delay_ms, 2),
            "relative_delay_ms": 0.0,
            "spl_db": round(direct_spl, 2),
            "received_db": round(direct_received_spl, 2),
            "relative_db": 0.0,
            "diffraction": diffraction,
        }
    )

    # Build planar reflectors: walls + floor + ceiling
    reflectors = []
    for w in m.walls:
        nx, nz = wall_normal_inward(w, m.polygon_xy)
        mat = resolve_material(w.material_id, custom_materials)
        alpha = mat.absorption.as_dict()[nearest_band]
        scat = w.scattering_override if w.scattering_override is not None else mat.scattering
        reflectors.append(
            {
                "kind": "wall",
                "id": w.id,
                "name": w.name,
                "ax": w.start.x,
                "az": w.start.y,
                "bx": w.end.x,
                "bz": w.end.y,
                "nx": nx,
                "ny": 0.0,
                "nz": nz,
                "y_min": project.room.floor_elevation,
                "y_max": project.room.floor_elevation + w.height,
                "alpha": alpha,
                "scattering": scat,
            }
        )

    floor_mat = resolve_material(project.room.floor_material_id, custom_materials)
    ceil_mat = resolve_material(project.room.ceiling_material_id, custom_materials)
    y_floor = project.room.floor_elevation
    y_ceil = project.room.floor_elevation + project.room.height

    # Helper to mirror a point across a reflector
    def mirror_point(pt: Tuple[float, float, float], ref: dict) -> Tuple[float, float, float]:
        if ref["kind"] == "floor":
            return (pt[0], 2.0 * y_floor - pt[1], pt[2])
        if ref["kind"] == "ceiling":
            return (pt[0], 2.0 * y_ceil - pt[1], pt[2])
        # Wall plane passing through (ax, *, az) with normal (nx, nz)
        dist = (pt[0] - ref["ax"]) * ref["nx"] + (pt[2] - ref["az"]) * ref["nz"]
        return (pt[0] - 2.0 * dist * ref["nx"], pt[1], pt[2] - 2.0 * dist * ref["nz"])

    def intersect_ray(p1: Tuple[float, float, float], p2: Tuple[float, float, float], ref: dict) -> Optional[Tuple[float, float, float]]:
        if ref["kind"] in ("floor", "ceiling"):
            y_plane = y_floor if ref["kind"] == "floor" else y_ceil
            dy = p2[1] - p1[1]
            if abs(dy) < 1e-8:
                return None
            t = (y_plane - p1[1]) / dy
            if t <= 0.001 or t >= 0.999:
                return None
            return (p1[0] + t * (p2[0] - p1[0]), y_plane, p1[2] + t * (p2[2] - p1[2]))
        hit = _line_plane_intersection_vertical_wall(
            p1, p2, ref["ax"], ref["az"], ref["bx"], ref["bz"], ref["nx"], ref["nz"]
        )
        if hit and ref["y_min"] - 0.05 <= hit[1] <= ref["y_max"] + 0.05:
            return hit
        return None

    all_reflectors = reflectors + [
        {
            "kind": "floor",
            "id": "floor",
            "name": "Floor",
            "alpha": floor_mat.absorption.as_dict()[nearest_band],
            "scattering": floor_mat.scattering,
        },
        {
            "kind": "ceiling",
            "id": "ceiling",
            "name": "Ceiling",
            "alpha": ceil_mat.absorption.as_dict()[nearest_band],
            "scattering": ceil_mat.scattering,
        },
    ]

    # 1st-order ISM reflections
    first_order_images = []
    for ref in all_reflectors:
        img1 = mirror_point(src, ref)
        hit1 = intersect_ray(img1, dst, ref)
        if not hit1:
            continue
        total_d = math.dist(src, hit1) + math.dist(hit1, dst)
        arrival_ms = (total_d / c) * 1000.0
        rel_delay = arrival_ms - direct_delay_ms

        dep_vec = _vec_sub(hit1, src)
        arr_vec = _vec_sub(dst, hit1)
        spk_dir_db = speaker_directivity_attenuation_db(spk, dep_vec, freq_hz)
        mic_g = mic_polar_gain_linear(mic, _vec_unit(arr_vec), total_d, freq_hz)

        # Energy remaining after specular reflection = (1 - alpha) * (1 - 0.5*scattering)
        refl_energy = max(0.01, (1.0 - ref["alpha"]) * (1.0 - 0.4 * ref["scattering"]))
        refl_loss_db = 10.0 * math.log10(refl_energy)
        spl = base_spl_1m + spk_dir_db + refl_loss_db - 20.0 * math.log10(max(0.1, total_d)) - air_db_m * total_d
        rec_spl = spl + 20.0 * math.log10(mic_g)
        rel_db = rec_spl - direct_received_spl

        category = "early_reflection" if rel_delay <= 50.0 else ("discrete_echo" if rel_db > -12.0 else "late_reflection")
        paths.append(
            {
                "id": f"r1_{ref['id']}",
                "order": 1,
                "category": category,
                "surface_names": [ref["name"]],
                "points": [list(src), [round(hit1[0], 3), round(hit1[1], 3), round(hit1[2], 3)], list(dst)],
                "distance_m": round(total_d, 3),
                "arrival_ms": round(arrival_ms, 2),
                "relative_delay_ms": round(rel_delay, 2),
                "spl_db": round(spl, 2),
                "received_db": round(rec_spl, 2),
                "relative_db": round(rel_db, 2),
            }
        )
        first_order_images.append((ref, img1))

    # 2nd-order ISM reflections (if max_reflection_order >= 2)
    if settings.max_reflection_order >= 2:
        for ref1, img1 in first_order_images:
            for ref2 in all_reflectors:
                if ref2["id"] == ref1["id"]:
                    continue
                img2 = mirror_point(img1, ref2)
                hit2 = intersect_ray(img2, dst, ref2)
                if not hit2:
                    continue
                hit1 = intersect_ray(img1, hit2, ref1)
                if not hit1:
                    continue
                total_d = math.dist(src, hit1) + math.dist(hit1, hit2) + math.dist(hit2, dst)
                arrival_ms = (total_d / c) * 1000.0
                rel_delay = arrival_ms - direct_delay_ms

                dep_vec = _vec_sub(hit1, src)
                arr_vec = _vec_sub(dst, hit2)
                spk_dir_db = speaker_directivity_attenuation_db(spk, dep_vec, freq_hz)
                mic_g = mic_polar_gain_linear(mic, _vec_unit(arr_vec), total_d, freq_hz)
                e1 = max(0.01, (1.0 - ref1["alpha"]) * (1.0 - 0.4 * ref1["scattering"]))
                e2 = max(0.01, (1.0 - ref2["alpha"]) * (1.0 - 0.4 * ref2["scattering"]))
                refl_loss_db = 10.0 * math.log10(e1 * e2)
                spl = base_spl_1m + spk_dir_db + refl_loss_db - 20.0 * math.log10(max(0.1, total_d)) - air_db_m * total_d
                rec_spl = spl + 20.0 * math.log10(mic_g)
                rel_db = rec_spl - direct_received_spl
                category = "early_reflection" if rel_delay <= 50.0 else ("discrete_echo" if rel_db > -12.0 else "late_reflection")
                paths.append(
                    {
                        "id": f"r2_{ref1['id']}_{ref2['id']}",
                        "order": 2,
                        "category": category,
                        "surface_names": [ref1["name"], ref2["name"]],
                        "points": [
                            list(src),
                            [round(hit1[0], 3), round(hit1[1], 3), round(hit1[2], 3)],
                            [round(hit2[0], 3), round(hit2[1], 3), round(hit2[2], 3)],
                            list(dst),
                        ],
                        "distance_m": round(total_d, 3),
                        "arrival_ms": round(arrival_ms, 2),
                        "relative_delay_ms": round(rel_delay, 2),
                        "spl_db": round(spl, 2),
                        "received_db": round(rec_spl, 2),
                        "relative_db": round(rel_db, 2),
                    }
                )

    paths.sort(key=lambda p: p["arrival_ms"])

    # Detect parallel reflective wall pairs (potential flutter echo)
    flutter_risks = []
    for i in range(len(reflectors)):
        for j in range(i + 1, len(reflectors)):
            r1, r2 = reflectors[i], reflectors[j]
            dot_n = r1["nx"] * r2["nx"] + r1["nz"] * r2["nz"]
            if dot_n < -0.97:  # opposing parallel walls
                if r1["alpha"] < 0.20 and r2["alpha"] < 0.20 and r1["scattering"] < 0.25 and r2["scattering"] < 0.25:
                    # Distance between parallel walls
                    dist_m = abs((r2["ax"] - r1["ax"]) * r1["nx"] + (r2["az"] - r1["az"]) * r1["nz"])
                    rep_rate_hz = c / max(0.5, 2.0 * dist_m)
                    flutter_risks.append(
                        {
                            "pair": [r1["name"], r2["name"]],
                            "spacing_m": round(dist_m, 2),
                            "repetition_hz": round(rep_rate_hz, 1),
                            "severity": "high" if max(r1["alpha"], r2["alpha"]) < 0.08 else "moderate",
                            "recommendation": f"Add broadband absorption or QRD diffusion to {r1['name']} or {r2['name']}.",
                        }
                    )

    # Floor-ceiling vertical flutter risk
    if floor_mat.absorption.as_dict()[nearest_band] < 0.15 and ceil_mat.absorption.as_dict()[nearest_band] < 0.15:
        flutter_risks.append(
            {
                "pair": ["Floor", "Ceiling"],
                "spacing_m": round(project.room.height, 2),
                "repetition_hz": round(c / max(0.5, 2.0 * project.room.height), 1),
                "severity": "moderate",
                "recommendation": "Consider ceiling acoustic cloud panels or floor carpet.",
            }
        )

    early = [p for p in paths if p["order"] > 0 and p["relative_delay_ms"] <= 50.0]
    echoes = [p for p in paths if p["category"] == "discrete_echo"]
    strong_early = [p for p in early if p["relative_db"] >= -10.0]

    return {
        "classification": "geometric_ism_simulation",
        "speaker_id": spk.id,
        "microphone_id": mic.id,
        "frequency_hz": freq_hz,
        "speed_of_sound_mps": round(c, 2),
        "direct_delay_ms": round(direct_delay_ms, 2),
        "direct_spl_db": round(direct_spl, 2),
        "early_reflection_count": len(early),
        "strong_early_reflections": strong_early[:8],
        "discrete_echo_candidates": echoes[:8],
        "flutter_echo_risks": flutter_risks,
        "paths": paths[:48],
    }


def compute_spl_map(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
    freq_hz: float = 1000.0,
    grid_nx: int = 28,
    grid_nz: int = 28,
) -> dict:
    """Compute horizontal SPL heatmap across the room (distinguishing direct vs enclosed reverberant SPL)."""
    m = metrics or analyze_room_geometry(project, custom_materials)
    settings = project.acoustic_settings
    nearest_band = min(OCTAVE_BANDS_HZ, key=lambda b: abs(b - freq_hz))

    S = max(0.1, m.total_surface_area_m2)
    abs_area = sum(s.area_m2 * s.material.absorption.as_dict()[nearest_band] for s in m.surfaces)
    avg_alpha = min(0.99, max(0.01, abs_area / S))
    room_constant = S * avg_alpha / max(0.01, 1.0 - avg_alpha)

    air_db_m = (
        air_absorption_db_per_m(freq_hz, settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)
        if settings.air_absorption_enabled
        else 0.0
    )

    xs = [p.x for p in m.polygon_xy] or [-project.room.width / 2, project.room.width / 2]
    zs = [p.y for p in m.polygon_xy] or [-project.room.length / 2, project.room.length / 2]
    x_min, x_max = min(xs), max(xs)
    z_min, z_max = min(zs), max(zs)
    y_plane = settings.receiver_plane_height_m

    active_speakers = [s for s in project.speakers if s.enabled]
    total_grid: List[List[float]] = []
    direct_grid: List[List[float]] = []

    min_spl = 999.0
    max_spl = -999.0

    # Diffuse reverberant sound power sum across speakers (assuming Lw ~ SPL_1m + 11 dB for spherical ref)
    rev_energy_sum = 0.0
    for spk in active_speakers:
        # Check frequency range attenuation
        band_offset = float(spk.freq_response_db.get(str(nearest_band), 0.0))
        lw_approx = spk.sensitivity_db_1w1m + spk.gain_db + band_offset + 11.0
        rev_energy_sum += (10.0 ** (lw_approx / 10.0)) * (4.0 / max(0.1, room_constant))

    for iz in range(grid_nz):
        pz = z_min + (iz / max(1, grid_nz - 1)) * (z_max - z_min)
        row_tot: List[float] = []
        row_dir: List[float] = []
        for ix in range(grid_nx):
            px = x_min + (ix / max(1, grid_nx - 1)) * (x_max - x_min)
            dir_energy = 0.0
            for spk in active_speakers:
                vec = (px - spk.position.x, y_plane - spk.position.y, pz - spk.position.z)
                dist = max(0.25, _vec_norm(vec))
                dir_db = speaker_directivity_attenuation_db(spk, vec, freq_hz)
                band_offset = float(spk.freq_response_db.get(str(nearest_band), 0.0))
                spl_dir = (
                    spk.sensitivity_db_1w1m
                    + spk.gain_db
                    + band_offset
                    + dir_db
                    - 20.0 * math.log10(dist)
                    - air_db_m * dist
                )
                dir_energy += 10.0 ** (spl_dir / 10.0)

            spl_direct_val = 10.0 * math.log10(max(1e-12, dir_energy)) if active_speakers else 0.0
            spl_total_val = 10.0 * math.log10(max(1e-12, dir_energy + rev_energy_sum)) if active_speakers else 0.0
            if active_speakers:
                min_spl = min(min_spl, spl_total_val)
                max_spl = max(max_spl, spl_total_val)
            row_dir.append(round(spl_direct_val, 2))
            row_tot.append(round(spl_total_val, 2))
        direct_grid.append(row_dir)
        total_grid.append(row_tot)

    if not active_speakers:
        min_spl, max_spl = 0.0, 0.0

    return {
        "classification": "analytical_direct_plus_diffuse_field",
        "frequency_hz": freq_hz,
        "plane_height_m": y_plane,
        "x_min": round(x_min, 3),
        "x_max": round(x_max, 3),
        "z_min": round(z_min, 3),
        "z_max": round(z_max, 3),
        "min_spl_db": round(min_spl, 2),
        "max_spl_db": round(max_spl, 2),
        "uniformity_span_db": round(max_spl - min_spl, 2),
        "room_constant_m2": round(room_constant, 2),
        "total_spl_grid": total_grid,
        "direct_only_spl_grid": direct_grid,
    }


def compute_feedback_risk(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
) -> dict:
    """Estimate acoustic feedback-risk coupling between enabled speakers and microphones."""
    m = metrics or analyze_room_geometry(project, custom_materials)
    settings = project.acoustic_settings
    S = max(0.1, m.total_surface_area_m2)

    pairs: List[dict] = []
    for spk in project.speakers:
        if not spk.enabled:
            continue
        for mic in project.microphones:
            if not mic.enabled:
                continue
            vec = (mic.position.x - spk.position.x, mic.position.y - spk.position.y, mic.position.z - spk.position.z)
            dist = max(0.15, _vec_norm(vec))
            u_vec = _vec_unit(vec)

            band_risks = []
            worst_loop_db = -999.0
            worst_freq = 1000
            for f in OCTAVE_BANDS_HZ:
                abs_area = sum(s.area_m2 * s.material.absorption.as_dict()[f] for s in m.surfaces)
                avg_alpha = min(0.99, max(0.01, abs_area / S))
                room_const = S * avg_alpha / max(0.01, 1.0 - avg_alpha)

                spk_dir = speaker_directivity_attenuation_db(spk, vec, float(f))
                mic_pol = 20.0 * math.log10(mic_polar_gain_linear(mic, u_vec, dist, float(f)))
                direct_coupling_db = spk_dir + mic_pol - 20.0 * math.log10(dist)
                # Diffuse reverberant coupling adds energy regardless of directivity
                diffuse_coupling_db = 10.0 * math.log10(4.0 / max(0.2, room_const))
                combined_acoustic_coupling = 10.0 * math.log10(
                    10.0 ** (direct_coupling_db / 10.0) + 10.0 ** (diffuse_coupling_db / 10.0)
                )
                spk_eq = float(spk.freq_response_db.get(str(f), 0.0))
                mic_eq = float(mic.freq_response_db.get(str(f), 0.0))
                loop_relative = combined_acoustic_coupling + spk.gain_db + mic.gain_db + spk_eq + mic_eq
                band_risks.append({"frequency_hz": f, "relative_loop_gain_db": round(loop_relative, 2)})
                if loop_relative > worst_loop_db:
                    worst_loop_db = loop_relative
                    worst_freq = f

            # Normalized risk score 0..100
            risk_score = max(0, min(100, int((worst_loop_db + 35.0) * 2.5)))
            level = "high" if risk_score >= 65 else ("moderate" if risk_score >= 38 else "low")
            pairs.append(
                {
                    "speaker_id": spk.id,
                    "speaker_name": spk.name,
                    "microphone_id": mic.id,
                    "microphone_name": mic.name,
                    "distance_m": round(dist, 2),
                    "worst_octave_band_hz": worst_freq,
                    "peak_relative_loop_db": round(worst_loop_db, 2),
                    "risk_score": risk_score,
                    "risk_level": level,
                    "band_risks": band_risks,
                }
            )

    return {
        "classification": "estimated_acoustic_coupling_model",
        "disclaimer": (
            "Feedback risk estimates acoustic coupling from distance, directivity, room reverberant build-up, and transducer gains. "
            "Exact howling frequencies require full complex phase response of the amplifier, DSP, and room."
        ),
        "pairs": pairs,
    }
