"""Room modes and standing-wave pressure distribution engine."""

from __future__ import annotations

import math
from typing import Dict, List, Optional

from ..models.schemas import ProjectDocument
from .atmosphere import speed_of_sound
from .geometry import RoomMetrics, analyze_room_geometry


def compute_room_modes(
    project: ProjectDocument,
    metrics: Optional[RoomMetrics] = None,
    max_freq_hz: float = 300.0,
    selected_mode_index: int = 0,
) -> dict:
    """Calculate axial, tangential, and oblique room modes and standing-wave pressure maps."""
    m = metrics or analyze_room_geometry(project)
    settings = project.acoustic_settings
    c = speed_of_sound(settings.temperature_c, settings.humidity_pct, settings.pressure_kpa)

    lx, ly, lz = m.bounding_box_m  # width_x, height_y, length_z
    lx = max(0.5, lx)
    ly = max(0.5, ly)
    lz = max(0.5, lz)

    nx_max = min(12, int(2.0 * max_freq_hz * lx / c) + 1)
    ny_max = min(10, int(2.0 * max_freq_hz * ly / c) + 1)
    nz_max = min(12, int(2.0 * max_freq_hz * lz / c) + 1)

    modes: List[dict] = []
    for nx in range(nx_max + 1):
        for ny in range(ny_max + 1):
            for nz in range(nz_max + 1):
                if nx == 0 and ny == 0 and nz == 0:
                    continue
                freq = 0.5 * c * math.sqrt((nx / lx) ** 2 + (ny / ly) ** 2 + (nz / lz) ** 2)
                if freq > max_freq_hz:
                    continue
                nonzero = int(nx > 0) + int(ny > 0) + int(nz > 0)
                kind = "axial" if nonzero == 1 else ("tangential" if nonzero == 2 else "oblique")
                weight = 1.0 if nonzero == 1 else (0.5 if nonzero == 2 else 0.25)
                modes.append(
                    {
                        "nx": nx,
                        "ny": ny,
                        "nz": nz,
                        "frequency_hz": round(freq, 2),
                        "kind": kind,
                        "relative_energy": weight,
                    }
                )

    modes.sort(key=lambda item: item["frequency_hz"])

    # Detect modal clusters (adjacent modes separated by <= 4 Hz or < 4%)
    clusters: List[dict] = []
    i = 0
    while i < len(modes):
        j = i + 1
        while j < len(modes) and (
            modes[j]["frequency_hz"] - modes[j - 1]["frequency_hz"] <= max(3.5, 0.035 * modes[j - 1]["frequency_hz"])
        ):
            j += 1
        if j - i >= 2:
            group = modes[i:j]
            clusters.append(
                {
                    "center_hz": round(sum(x["frequency_hz"] for x in group) / len(group), 1),
                    "span_hz": [group[0]["frequency_hz"], group[-1]["frequency_hz"]],
                    "mode_count": len(group),
                    "severity": "high" if len(group) >= 4 else "moderate",
                }
            )
        i = j

    # Evaluate modal excitation at speakers/subwoofers & listener microphones
    xs = [p.x for p in m.polygon_xy] or [-lx / 2, lx / 2]
    zs = [p.y for p in m.polygon_xy] or [-lz / 2, lz / 2]
    x_min, x_max = min(xs), max(xs)
    z_min, z_max = min(zs), max(zs)

    def norm_coords(px: float, py: float, pz: float) -> tuple[float, float, float]:
        ux = max(0.0, min(1.0, (px - x_min) / max(0.1, x_max - x_min)))
        uy = max(0.0, min(1.0, (py - project.room.floor_elevation) / ly))
        uz = max(0.0, min(1.0, (pz - z_min) / max(0.1, z_max - z_min)))
        return ux, uy, uz

    # Receiver & primary low-frequency source coupling
    mic = project.microphones[0] if project.microphones else None
    sub_or_spk = next((s for s in project.speakers if s.speaker_type == "subwoofer" and s.enabled), None)
    if sub_or_spk is None and project.speakers:
        sub_or_spk = project.speakers[0]

    listener_response = []
    if modes:
        for md in modes[:60]:
            p_rec = 1.0
            p_src = 1.0
            if mic:
                ux, uy, uz = norm_coords(mic.position.x, mic.position.y, mic.position.z)
                p_rec = abs(
                    math.cos(md["nx"] * math.pi * ux)
                    * math.cos(md["ny"] * math.pi * uy)
                    * math.cos(md["nz"] * math.pi * uz)
                )
            if sub_or_spk:
                ux, uy, uz = norm_coords(sub_or_spk.position.x, sub_or_spk.position.y, sub_or_spk.position.z)
                p_src = abs(
                    math.cos(md["nx"] * math.pi * ux)
                    * math.cos(md["ny"] * math.pi * uy)
                    * math.cos(md["nz"] * math.pi * uz)
                )
            coupling = p_rec * p_src * md["relative_energy"]
            listener_response.append(
                {
                    "frequency_hz": md["frequency_hz"],
                    "label": f"({md['nx']},{md['ny']},{md['nz']})",
                    "kind": md["kind"],
                    "source_pressure": round(p_src, 3),
                    "listener_pressure": round(p_rec, 3),
                    "coupled_excitation": round(coupling, 3),
                }
            )

    # Generate 2D pressure grid at receiver height for the selected dominant mode (or lowest axial mode)
    target_mode = modes[min(selected_mode_index, len(modes) - 1)] if modes else {"nx": 1, "ny": 0, "nz": 0, "frequency_hz": 0.0, "kind": "axial"}
    grid_nx, grid_nz = 24, 24
    y_slice = settings.receiver_plane_height_m
    uy_slice = max(0.0, min(1.0, (y_slice - project.room.floor_elevation) / ly))
    pressure_slice: List[List[float]] = []
    for iz in range(grid_nz):
        uz = iz / (grid_nz - 1)
        row: List[float] = []
        for ix in range(grid_nx):
            ux = ix / (grid_nx - 1)
            val = (
                math.cos(target_mode["nx"] * math.pi * ux)
                * math.cos(target_mode["ny"] * math.pi * uy_slice)
                * math.cos(target_mode["nz"] * math.pi * uz)
            )
            row.append(round(val, 4))
        pressure_slice.append(row)

    # Sparse 3D pressure lattice for 3D standing-wave visualization (6x4x6)
    lattice_3d: List[dict] = []
    for ix in range(6):
        ux = ix / 5.0
        px = x_min + ux * (x_max - x_min)
        for iy in range(4):
            uy = iy / 3.0
            py = project.room.floor_elevation + uy * ly
            for iz in range(6):
                uz = iz / 5.0
                pz = z_min + uz * (z_max - z_min)
                val = (
                    math.cos(target_mode["nx"] * math.pi * ux)
                    * math.cos(target_mode["ny"] * math.pi * uy)
                    * math.cos(target_mode["nz"] * math.pi * uz)
                )
                lattice_3d.append(
                    {
                        "x": round(px, 3),
                        "y": round(py, 3),
                        "z": round(pz, 3),
                        "pressure": round(val, 3),
                    }
                )

    is_rect = project.room.shape in {"rectangular", "square"}
    return {
        "classification": "analytical_rectangular_modal_solution" if is_rect else "bounding_box_modal_approximation",
        "disclaimer": (
            "Exact analytical modal frequencies for rigid-walled rectangular enclosure."
            if is_rect
            else "Non-rectangular room: modes shown use the equivalent bounding-box approximation; true modes require FEM/BEM."
        ),
        "dimensions_m": {"lx": round(lx, 3), "ly": round(ly, 3), "lz": round(lz, 3)},
        "speed_of_sound_mps": round(c, 2),
        "total_modes_under_300hz": len(modes),
        "modes": modes[:120],
        "clusters": clusters,
        "listener_coupling": listener_response,
        "visualized_mode": target_mode,
        "pressure_slice": {
            "x_min": round(x_min, 3),
            "x_max": round(x_max, 3),
            "z_min": round(z_min, 3),
            "z_max": round(z_max, 3),
            "y_height": y_slice,
            "grid": pressure_slice,
        },
        "lattice_3d": lattice_3d,
    }
