"""Atmospheric acoustics: speed of sound and ISO 9613-1 air absorption."""

from __future__ import annotations

import math
from typing import Dict


def saturation_vapor_pressure_kpa(temp_c: float) -> float:
    """Magnus-Tetens approximation for water saturation vapor pressure (kPa)."""
    return 0.61078 * math.exp((17.27 * temp_c) / (temp_c + 237.3))


def speed_of_sound(
    temperature_c: float = 20.0,
    humidity_pct: float = 50.0,
    pressure_kpa: float = 101.325,
) -> float:
    """Calculate speed of sound in moist air (m/s).

    Uses dry-air thermodynamic formula adjusted for water vapor mole fraction
    (approximation consistent with Cramer 1993 to within ~0.05% for normal rooms).
    """
    t_k = max(200.0, temperature_c + 273.15)
    c_dry = 331.3 * math.sqrt(t_k / 273.15)
    rh = max(0.0, min(100.0, humidity_pct)) / 100.0
    p_sat = saturation_vapor_pressure_kpa(temperature_c)
    p_vapor = rh * p_sat
    x_v = p_vapor / max(10.0, pressure_kpa)
    # Humid air has slightly lower molar mass and slightly lower gamma; net ~ +0.16 * x_v
    return c_dry * (1.0 + 0.16 * x_v)


def air_absorption_db_per_m(
    freq_hz: float,
    temperature_c: float = 20.0,
    humidity_pct: float = 50.0,
    pressure_kpa: float = 101.325,
) -> float:
    """ISO 9613-1 analytical atmospheric attenuation coefficient alpha in dB/m."""
    t_k = max(200.0, temperature_c + 273.15)
    t_0 = 293.15  # 20 C reference
    t_01 = 273.16  # triple point of water
    p_r = 101.325
    p_a = max(10.0, pressure_kpa)

    # Molar concentration of water vapor h (%)
    p_sat_ratio = 10.0 ** (-6.8346 * ((t_01 / t_k) ** 1.261) + 4.6151)
    h = max(0.01, humidity_pct) * p_sat_ratio * (p_r / p_a)

    # Oxygen and nitrogen relaxation frequencies
    f_rO = (p_a / p_r) * (24.0 + 4.04e4 * h * ((0.02 + h) / (0.391 + h)))
    f_rN = (p_a / p_r) * ((t_k / t_0) ** -0.5) * (
        9.0 + 280.0 * h * math.exp(-4.170 * (((t_k / t_0) ** (-1.0 / 3.0)) - 1.0))
    )

    f = max(1.0, freq_hz)
    f2 = f * f
    term_classical = 1.84e-11 * (p_r / p_a) * math.sqrt(t_k / t_0)
    term_o2 = 0.01275 * math.exp(-2239.1 / t_k) / (f_rO + (f2 / f_rO))
    term_n2 = 0.1068 * math.exp(-3352.0 / t_k) / (f_rN + (f2 / f_rN))

    alpha_db_per_m = 8.686 * f2 * (term_classical + ((t_k / t_0) ** -2.5) * (term_o2 + term_n2))
    return max(0.0, alpha_db_per_m)


def air_absorption_energy_coeff_per_m(
    freq_hz: float,
    temperature_c: float = 20.0,
    humidity_pct: float = 50.0,
    pressure_kpa: float = 101.325,
) -> float:
    """Energy attenuation constant m (1/m) for Sabine/Eyring 4*m*V air absorption term.

    Relationship: dB/m = 10 * log10(e) * m = 4.34294 * m -> m = alpha_db_per_m / 4.34294.
    """
    alpha_db = air_absorption_db_per_m(freq_hz, temperature_c, humidity_pct, pressure_kpa)
    return alpha_db / 4.342944819


def octave_air_absorption(
    bands_hz: list[int],
    temperature_c: float,
    humidity_pct: float,
    pressure_kpa: float,
) -> Dict[int, float]:
    return {
        f: air_absorption_db_per_m(float(f), temperature_c, humidity_pct, pressure_kpa)
        for f in bands_hz
    }
