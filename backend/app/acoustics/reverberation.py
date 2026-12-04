"""Sabine & Eyring reverberation time predictions across octave bands."""

from __future__ import annotations

import math
from typing import Dict, List, Optional

from ..config import OCTAVE_BANDS_HZ
from ..models.schemas import AcousticMaterial, ProjectDocument
from .atmosphere import air_absorption_energy_coeff_per_m, speed_of_sound
from .geometry import RoomMetrics, analyze_room_geometry


def compute_reverberation(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
) -> dict:
    """Calculate frequency-dependent Sabine and Eyring RT60 estimates.

    Explicitly marks all outputs as analytical diffuse-field predictions,
    NOT measured values, and notes non-diffuse room limitations.
    """
    m = metrics or analyze_room_geometry(project, custom_materials)
    settings = project.acoustic_settings
    V = m.volume_m3
    S = max(0.1, m.total_surface_area_m2)
    c = speed_of_sound(settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)

    bands_out: List[dict] = []
    sabine_mid = []
    eyring_mid = []

    for f in OCTAVE_BANDS_HZ:
        surface_absorption = 0.0
        weighted_scattering = 0.0
        for surf in m.surfaces:
            alpha = surf.material.absorption.as_dict()[f]
            surface_absorption += surf.area_m2 * alpha
            weighted_scattering += surf.area_m2 * surf.scattering

        avg_alpha = min(0.995, max(0.005, surface_absorption / S))
        avg_scattering = min(0.99, max(0.0, weighted_scattering / S))

        air_m = (
            air_absorption_energy_coeff_per_m(
                float(f),
                settings.temperature_c,
                settings.humidity_pct,
                settings.pressure_kpa,
            )
            if settings.air_absorption_enabled
            else 0.0
        )
        air_term = 4.0 * air_m * V

        # Sabine: RT60 = (24 * ln(10) / c) * V / A  (approx 0.161 * V / A at 20C)
        sabine_const = (24.0 * math.log(10.0)) / c
        total_A_sabine = max(0.05, surface_absorption + air_term)
        rt60_sabine = sabine_const * V / total_A_sabine

        # Eyring: RT60 = sabine_const * V / (-S * ln(1 - avg_alpha) + air_term)
        eyring_denom = max(0.05, -S * math.log(1.0 - avg_alpha) + air_term)
        rt60_eyring = sabine_const * V / eyring_denom

        bands_out.append(
            {
                "frequency_hz": f,
                "sabine_rt60_s": round(rt60_sabine, 4),
                "eyring_rt60_s": round(rt60_eyring, 4),
                "equivalent_absorption_m2": round(total_A_sabine, 3),
                "avg_absorption_coeff": round(avg_alpha, 4),
                "avg_scattering_coeff": round(avg_scattering, 4),
                "air_absorption_term_m2": round(air_term, 4),
            }
        )
        if f in (500, 1000):
            sabine_mid.append(rt60_sabine)
            eyring_mid.append(rt60_eyring)

    rt60_500_1k_sabine = sum(sabine_mid) / max(1, len(sabine_mid))
    rt60_500_1k_eyring = sum(eyring_mid) / max(1, len(eyring_mid))

    # Schroeder frequency: fc = 2000 * sqrt(RT60 / V)
    schroeder_hz = 2000.0 * math.sqrt(max(0.05, rt60_500_1k_eyring) / max(1.0, V))

    # Room constant R = S * alpha_bar / (1 - alpha_bar) at 1 kHz
    alpha_1k = next((b["avg_absorption_coeff"] for b in bands_out if b["frequency_hz"] == 1000), 0.2)
    room_constant = S * alpha_1k / max(0.01, 1.0 - alpha_1k)
    critical_distance_omni = 0.141 * math.sqrt(room_constant)

    target = settings.target_rt60_s
    warnings: List[str] = []
    if alpha_1k > 0.35:
        warnings.append(
            "Average absorption exceeds 0.35; Sabine over-predicts RT60 in absorbent rooms — Eyring is more appropriate."
        )
    if project.room.shape in {"l_shaped", "circular", "irregular"}:
        warnings.append(
            "Non-rectangular geometry may violate diffuse-field assumptions (localized echoes or focusing in curved rooms)."
        )
    if target is not None:
        diff = rt60_500_1k_eyring - target
        if abs(diff) > 0.2:
            direction = "above" if diff > 0 else "below"
            warnings.append(
                f"Mid-band Eyring RT60 ({rt60_500_1k_eyring:.2f} s) is {abs(diff):.2f} s {direction} target ({target:.2f} s)."
            )

    return {
        "classification": "analytical_prediction",
        "disclaimer": (
            "Sabine and Eyring equations assume a spatially uniform diffuse sound field. "
            "They do not capture localized flutter echoes, focusing, or strongly non-uniform absorption placement."
        ),
        "speed_of_sound_mps": round(c, 2),
        "volume_m3": round(V, 2),
        "total_surface_area_m2": round(S, 2),
        "mean_free_path_m": round(m.mean_free_path_m, 2),
        "midband_sabine_rt60_s": round(rt60_500_1k_sabine, 3),
        "midband_eyring_rt60_s": round(rt60_500_1k_eyring, 3),
        "target_rt60_s": target,
        "schroeder_frequency_hz": round(schroeder_hz, 1),
        "critical_distance_omni_m": round(critical_distance_omni, 2),
        "bands": bands_out,
        "warnings": warnings,
    }
