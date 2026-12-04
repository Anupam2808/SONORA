"""Documented acoustic material library, room geometry builders, and editable room presets.

Note on Material Data:
Absorption and scattering values are illustrative engineering reference values compiled
from standard architectural acoustics literature (e.g., Everest & Pohlmann, Egan, Vorländer,
Cox & D'Antonio). Real-world absorption depends strongly on mounting air-gap, thickness,
and ISO 354 / ASTM C423 test chamber geometry.
"""

from __future__ import annotations

import math
import uuid
from typing import Dict, List, Optional

from .schemas import (
    AcousticMaterial,
    AcousticSettings,
    DSPChainConfig,
    DSPEffectNode,
    MicrophoneDevice,
    OctaveCoefficients,
    Point2D,
    Point3D,
    ProjectDocument,
    RoomGeometry,
    RoomShape,
    SceneObject,
    SpeakerDevice,
    WallOpening,
    WallSegment,
)


def _mat(
    id: str,
    name: str,
    category: str,
    thickness_mm: float,
    coeffs: List[float],
    scattering: float,
    density: Optional[float],
    mounting: str,
    description: str,
    color_hex: str,
    reference: str = "Illustrative reference based on standard architectural acoustics tables",
) -> AcousticMaterial:
    return AcousticMaterial(
        id=id,
        name=name,
        category=category,  # type: ignore[arg-type]
        thickness_mm=thickness_mm,
        absorption=OctaveCoefficients(
            **{
                "125": coeffs[0],
                "250": coeffs[1],
                "500": coeffs[2],
                "1000": coeffs[3],
                "2000": coeffs[4],
                "4000": coeffs[5],
                "8000": coeffs[6],
            }
        ),
        scattering=scattering,
        surface_density_kg_m2=density,
        mounting=mounting,
        description=description,
        reference=reference,
        is_illustrative=True,
        color_hex=color_hex,
    )


DEFAULT_MATERIALS: List[AcousticMaterial] = [
    # Hard surfaces
    _mat("concrete", "Poured Concrete (Unpainted)", "hard", 200.0, [0.01, 0.01, 0.02, 0.02, 0.02, 0.03, 0.03], 0.08, 450.0, "Rigid structural slab", "Dense poured concrete with very low acoustic absorption.", "#525866"),
    _mat("painted_concrete", "Painted Concrete / Masonry", "hard", 200.0, [0.02, 0.02, 0.03, 0.04, 0.05, 0.05, 0.05], 0.08, 420.0, "Rigid sealed wall", "Sealed and painted masonry block wall.", "#64748b"),
    _mat("brick", "Unglazed Brick", "hard", 115.0, [0.03, 0.03, 0.03, 0.04, 0.05, 0.07, 0.07], 0.15, 210.0, "Solid masonry", "Exposed brickwork with slight mortar-joint diffusion.", "#9a4a3a"),
    _mat("glass", "Window Glass (Single Pane)", "hard", 6.0, [0.18, 0.06, 0.04, 0.03, 0.02, 0.02, 0.02], 0.04, 15.0, "Perimeter frame", "Single-pane glass exhibits low-frequency diaphragm resonance.", "#38bdf8"),
    _mat("double_glass", "Double Glazed Window", "hard", 24.0, [0.10, 0.07, 0.05, 0.03, 0.02, 0.02, 0.02], 0.04, 30.0, "Sealed aluminum/wood frame", "Insulated dual-pane architectural glazing.", "#7dd3fc"),
    _mat("marble", "Marble / Polished Stone", "hard", 25.0, [0.01, 0.01, 0.01, 0.01, 0.02, 0.02, 0.02], 0.05, 65.0, "Mortar bed on slab", "Highly reflective stone finish.", "#cbd5e1"),
    _mat("ceramic_tile", "Ceramic Tile on Slab", "hard", 12.0, [0.01, 0.01, 0.01, 0.02, 0.02, 0.02, 0.03], 0.06, 24.0, "Adhesive on concrete", "Glazed floor or wall tile.", "#94a3b8"),
    _mat("metal_sheet", "Corrugated / Sheet Metal Roof", "hard", 2.0, [0.12, 0.08, 0.05, 0.04, 0.03, 0.03, 0.03], 0.14, 8.0, "Purlin-mounted decking", "Light metal decking; flexes slightly at 125 Hz.", "#71717a"),
    _mat("plaster", "Smooth Plaster on Masonry", "hard", 20.0, [0.02, 0.02, 0.03, 0.04, 0.05, 0.05, 0.05], 0.06, 36.0, "Direct skim coat", "Hard lime/gypsum plaster.", "#a1a1aa"),
    _mat("gypsum_board", "Gypsum Drywall (Studs)", "hard", 12.5, [0.29, 0.10, 0.05, 0.04, 0.07, 0.09, 0.09], 0.08, 10.5, "13 mm board on 90 mm cavity studs", "Panel resonance provides noticeable 125 Hz low-end absorption.", "#9ca3af"),
    _mat("hardwood_floor", "Hardwood Floor on Joists", "hard", 22.0, [0.15, 0.11, 0.10, 0.07, 0.06, 0.07, 0.07], 0.10, 16.0, "Timber subfloor with air cavity", "Stage or studio timber flooring.", "#8b5e3c"),
    _mat("plywood", "Plywood Panelling (6 mm on Battens)", "hard", 6.0, [0.28, 0.22, 0.17, 0.09, 0.10, 0.11, 0.11], 0.12, 4.2, "6 mm panel over 50 mm airspace", "Thin timber paneling acting as a low-frequency membrane absorber.", "#9c6b43"),
    _mat("wood_door_solid", "Solid Timber Door / Panel", "hard", 45.0, [0.14, 0.10, 0.06, 0.08, 0.10, 0.10, 0.10], 0.10, 28.0, "Perimeter hinged frame", "Solid core wooden door or stage wall paneling.", "#7c4a2d"),
    # Soft surfaces
    _mat("carpet_thin", "Commercial Loop Carpet", "soft", 8.0, [0.02, 0.06, 0.14, 0.37, 0.60, 0.65, 0.65], 0.15, 2.2, "Glued direct to concrete", "High-frequency absorption only; minimal bass effect.", "#3b4d63"),
    _mat("carpet_heavy", "Heavy Carpet on Foam Underlay", "soft", 18.0, [0.08, 0.24, 0.57, 0.69, 0.71, 0.73, 0.75], 0.20, 4.5, "On 8 mm felt/foam pad", "Substantial mid/high absorption for auditoriums & cinemas.", "#334155"),
    _mat("heavy_curtain", "Heavy Velour Curtain (Pleated)", "soft", 15.0, [0.14, 0.35, 0.55, 0.72, 0.70, 0.65, 0.65], 0.30, 0.6, "Draped 100% fullness, 100 mm off wall", "Stage/acoustic drape effective across mid and high bands.", "#6b2139"),
    _mat("upholstered_seating", "Upholstered Fabric Seating", "soft", 120.0, [0.19, 0.37, 0.56, 0.67, 0.61, 0.59, 0.56], 0.40, 18.0, "Floor-mounted theatre/church seats", "Occupied/unoccupied cloth seating approximation.", "#475569"),
    _mat("fabric_drape", "Medium Cotton Fabric", "soft", 4.0, [0.04, 0.12, 0.30, 0.45, 0.52, 0.55, 0.55], 0.20, 0.35, "Hung 50 mm off wall", "Lightweight drapery or backdrop fabric.", "#6d597a"),
    _mat("acoustic_blanket", "Moving / Acoustic Blanket", "soft", 12.0, [0.07, 0.22, 0.48, 0.68, 0.74, 0.78, 0.78], 0.25, 1.8, "Hung with air gap", "Temporary broadband vocal booth absorption.", "#3f3f46"),
    _mat("audience_seated", "Seated Audience (Per Area)", "soft", 400.0, [0.35, 0.58, 0.78, 0.88, 0.90, 0.87, 0.82], 0.55, 70.0, "Occupied seating zone", "People provide major mid/high absorption and scattering.", "#4b5563"),
    # Acoustic treatment
    _mat("acoustic_foam_50mm", "Polyurethane Wedge Foam (50 mm)", "treatment", 50.0, [0.08, 0.25, 0.60, 0.85, 0.92, 0.94, 0.95], 0.25, 1.5, "Adhered direct to wall", "Open-cell 50 mm wedge foam; ineffective below 250 Hz.", "#27272a"),
    _mat("mineral_wool_50mm", "Mineral Wool Panel (50 mm, 60 kg/m3)", "treatment", 50.0, [0.22, 0.58, 0.88, 0.95, 0.96, 0.94, 0.92], 0.18, 3.0, "Direct or 25 mm air gap", "Broadband porous absorber for first reflections.", "#d97706"),
    _mat("fiberglass_100mm", "Rigid Fiberglass (100 mm, 48 kg/m3)", "treatment", 100.0, [0.48, 0.82, 0.96, 0.99, 0.98, 0.96, 0.94], 0.20, 4.8, "Flush or 50 mm air gap", "Deep porous panel effective down into upper bass.", "#eab308"),
    _mat("rockwool_panel_100mm", "Rockwool Broadband Trap (100 mm)", "treatment", 100.0, [0.52, 0.85, 0.95, 0.98, 0.96, 0.94, 0.92], 0.20, 6.0, "Wood frame with 50 mm air gap", "High-density studio broadband absorber.", "#ca8a04"),
    _mat("bass_trap_corner", "Corner Porous Bass Trap (300 mm)", "treatment", 300.0, [0.78, 0.92, 0.96, 0.97, 0.95, 0.92, 0.90], 0.25, 18.0, "Triangular straddled corner mount", "Thick corner absorber targeting low-frequency room modes.", "#1e293b"),
    _mat("fabric_wrapped_absorber", "Fabric-Wrapped Acoustic Panel (50 mm)", "treatment", 50.0, [0.20, 0.55, 0.85, 0.92, 0.94, 0.92, 0.88], 0.18, 3.2, "Z-clip wall mount", "Architectural fabric-wrapped fiberglass core.", "#0f766e"),
    _mat("wooden_diffuser", "Wooden Slatted / Poly Diffuser", "treatment", 80.0, [0.12, 0.14, 0.16, 0.15, 0.13, 0.11, 0.10], 0.65, 14.0, "Timber battens over shallow cavity", "Scatters mid/high sound energy without over-deadening.", "#a16207"),
    _mat("qrd_diffuser", "QRD Quadratic Residue Diffuser (7-root)", "treatment", 160.0, [0.06, 0.08, 0.12, 0.14, 0.14, 0.12, 0.10], 0.82, 22.0, "Rigid rear-wall mount", "Designed phase grating for uniform lateral diffusion.", "#92400e"),
    _mat("perforated_panel", "Perforated Acoustic Timber Panel", "treatment", 25.0, [0.24, 0.52, 0.68, 0.62, 0.45, 0.35, 0.28], 0.35, 12.0, "Over 50 mm mineral wool backing", "Helmholtz slotted/perforated panel tuned to vocal mid-band.", "#b45309"),
]


MATERIALS_BY_ID: Dict[str, AcousticMaterial] = {m.id: m for m in DEFAULT_MATERIALS}


def generate_room_polygon_and_walls(
    shape: RoomShape,
    width: float,
    length: float,
    height: float,
    thickness: float = 0.2,
    wall_material_id: str = "painted_concrete",
    custom_polygon: Optional[List[Point2D]] = None,
) -> tuple[List[Point2D], List[WallSegment]]:
    """Build closed 2D floor polygon and WallSegments centered near origin (0, 0)."""
    hw = width / 2.0
    hl = length / 2.0

    if custom_polygon and len(custom_polygon) >= 3:
        pts = custom_polygon
    elif shape == "square":
        s = max(width, length) / 2.0
        pts = [Point2D(x=-s, y=-s), Point2D(x=s, y=-s), Point2D(x=s, y=s), Point2D(x=-s, y=s)]
    elif shape == "circular":
        r_x = hw
        r_z = hl
        segments = 24
        pts = [
            Point2D(
                x=round(r_x * math.cos(2 * math.pi * i / segments), 4),
                y=round(r_z * math.sin(2 * math.pi * i / segments), 4),
            )
            for i in range(segments)
        ]
    elif shape == "l_shaped":
        # L-shaped room: missing top-right quadrant (50% cutout)
        pts = [
            Point2D(x=-hw, y=-hl),
            Point2D(x=hw, y=-hl),
            Point2D(x=hw, y=0.0),
            Point2D(x=0.0, y=0.0),
            Point2D(x=0.0, y=hl),
            Point2D(x=-hw, y=hl),
        ]
    elif shape == "polygonal":
        # Hexagonal / splayed acoustic room (non-parallel walls reduce flutter echo)
        pts = [
            Point2D(x=-hw * 0.85, y=-hl),
            Point2D(x=hw * 0.85, y=-hl),
            Point2D(x=hw, y=0.0),
            Point2D(x=hw * 0.78, y=hl),
            Point2D(x=-hw * 0.78, y=hl),
            Point2D(x=-hw, y=0.0),
        ]
    else:
        # rectangular / irregular default
        pts = [
            Point2D(x=-hw, y=-hl),
            Point2D(x=hw, y=-hl),
            Point2D(x=hw, y=hl),
            Point2D(x=-hw, y=hl),
        ]

    walls: List[WallSegment] = []
    n = len(pts)
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        name = f"Wall {i + 1}"
        if n == 4:
            name = ["Front Wall", "Right Wall", "Rear Wall", "Left Wall"][i]
        walls.append(
            WallSegment(
                id=f"wall_{i+1}",
                name=name,
                start=p1,
                end=p2,
                height=height,
                thickness=thickness,
                material_id=wall_material_id,
            )
        )
    return pts, walls


def _default_dsp_chain() -> DSPChainConfig:
    return DSPChainConfig(
        routing_mode="dsp_then_room",
        effects=[
            DSPEffectNode(id="fx_hpf", type="highpass", label="High-Pass Filter", enabled=True, params={"frequency": 80, "q": 0.707}),
            DSPEffectNode(id="fx_eq", type="eq", label="Parametric EQ", enabled=True, params={"low_shelf_freq": 120, "low_shelf_gain": 0.0, "mid_freq": 1000, "mid_gain": 0.0, "mid_q": 1.0, "high_shelf_freq": 6000, "high_shelf_gain": 0.0, "notch_freq": 400, "notch_gain": 0.0, "notch_q": 4.0}),
            DSPEffectNode(id="fx_gate", type="gate", label="Noise Gate", enabled=False, params={"threshold": -45.0, "attack_ms": 5.0, "hold_ms": 80.0, "release_ms": 180.0, "range_db": -35.0, "hysteresis_db": 4.0}),
            DSPEffectNode(id="fx_comp", type="compressor", label="Compressor", enabled=False, params={"threshold": -18.0, "ratio": 3.5, "attack_ms": 12.0, "release_ms": 140.0, "knee_db": 6.0, "makeup_db": 2.0}),
            DSPEffectNode(id="fx_delay", type="delay", label="Delay", enabled=False, params={"time_ms": 180.0, "feedback": 0.22, "mix": 0.15}),
            DSPEffectNode(id="fx_reverb", type="reverb", label="Artificial DSP Reverb", enabled=False, params={"style": "room", "decay_s": 1.2, "pre_delay_ms": 18.0, "damping": 0.45, "mix": 0.2}),
        ],
    )


def build_preset_project(preset_id: str, project_id: Optional[str] = None) -> ProjectDocument:
    """Create a complete editable ProjectDocument from a named acoustic preset."""
    pid = project_id or f"proj_{uuid.uuid4().hex[:8]}"

    configs = {
        "recording_studio": {
            "name": "Control Room & Vocal Studio",
            "desc": "Treated rectangular studio (6.0m x 4.8m x 3.0m) with broadband absorption and rear diffusion.",
            "shape": "rectangular",
            "w": 6.0, "l": 4.8, "h": 3.0,
            "wall_mat": "gypsum_board", "floor_mat": "hardwood_floor", "ceil_mat": "mineral_wool_50mm",
            "target_rt60": 0.35,
            "speakers": [
                SpeakerDevice(id="spk_l", name="Studio Monitor L", manufacturer="SONORA Ref", model="Nearfield 8", speaker_type="coaxial", position=Point3D(x=-1.1, y=1.25, z=-1.55), azimuth_deg=25, elevation_deg=-3, sensitivity_db_1w1m=91, max_spl_db=112, power_watts=180, coverage_h_deg=90, coverage_v_deg=70, freq_min_hz=38, freq_max_hz=22000),
                SpeakerDevice(id="spk_r", name="Studio Monitor R", manufacturer="SONORA Ref", model="Nearfield 8", speaker_type="coaxial", position=Point3D(x=1.1, y=1.25, z=-1.55), azimuth_deg=-25, elevation_deg=-3, sensitivity_db_1w1m=91, max_spl_db=112, power_watts=180, coverage_h_deg=90, coverage_v_deg=70, freq_min_hz=38, freq_max_hz=22000),
            ],
            "mics": [
                MicrophoneDevice(id="mic_1", name="Engineer / Vocal Mic", manufacturer="SONORA Lab", model="C-414 Cardioid", mic_type="condenser", position=Point3D(x=0.0, y=1.25, z=0.45), azimuth_deg=180, polar_pattern="cardioid"),
            ],
            "objects": [
                SceneObject(id="obj_desk", name="Mixing Console Desk", category="console", kind="console", position=Point3D(x=0.0, y=0.42, z=-1.0), dimensions=Point3D(x=2.1, y=0.84, z=0.9), material_id="wood_door_solid"),
                SceneObject(id="obj_abs_l", name="Left First-Reflection Panel", category="treatment", kind="acoustic_panel", position=Point3D(x=-2.95, y=1.4, z=-0.5), rotation_deg=Point3D(x=0, y=90, z=0), dimensions=Point3D(x=1.8, y=1.2, z=0.1), material_id="rockwool_panel_100mm"),
                SceneObject(id="obj_abs_r", name="Right First-Reflection Panel", category="treatment", kind="acoustic_panel", position=Point3D(x=2.95, y=1.4, z=-0.5), rotation_deg=Point3D(x=0, y=-90, z=0), dimensions=Point3D(x=1.8, y=1.2, z=0.1), material_id="rockwool_panel_100mm"),
                SceneObject(id="obj_trap_1", name="Front-Left Corner Bass Trap", category="treatment", kind="bass_trap", position=Point3D(x=-2.75, y=1.5, z=-2.15), dimensions=Point3D(x=0.45, y=3.0, z=0.45), material_id="bass_trap_corner"),
                SceneObject(id="obj_trap_2", name="Front-Right Corner Bass Trap", category="treatment", kind="bass_trap", position=Point3D(x=2.75, y=1.5, z=-2.15), dimensions=Point3D(x=0.45, y=3.0, z=0.45), material_id="bass_trap_corner"),
                SceneObject(id="obj_qrd", name="Rear Wall QRD Diffuser", category="treatment", kind="diffuser", position=Point3D(x=0.0, y=1.4, z=2.32), dimensions=Point3D(x=2.4, y=1.2, z=0.16), material_id="qrd_diffuser"),
            ],
        },
        "church": {
            "name": "Community Church Hall",
            "desc": "Reverberant worship hall (12m x 20m x 6.5m) with front stage, PA mains, and congregation seating.",
            "shape": "rectangular",
            "w": 12.0, "l": 20.0, "h": 6.5,
            "wall_mat": "painted_concrete", "floor_mat": "ceramic_tile", "ceil_mat": "wooden_diffuser",
            "target_rt60": 1.15,
            "speakers": [
                SpeakerDevice(id="spk_pa_l", name="Main PA Left", manufacturer="SONORA Pro", model="PA-1590", speaker_type="pa", position=Point3D(x=-4.2, y=3.4, z=-7.2), azimuth_deg=15, elevation_deg=-12, sensitivity_db_1w1m=99, max_spl_db=131, power_watts=800, coverage_h_deg=90, coverage_v_deg=50),
                SpeakerDevice(id="spk_pa_r", name="Main PA Right", manufacturer="SONORA Pro", model="PA-1590", speaker_type="pa", position=Point3D(x=4.2, y=3.4, z=-7.2), azimuth_deg=-15, elevation_deg=-12, sensitivity_db_1w1m=99, max_spl_db=131, power_watts=800, coverage_h_deg=90, coverage_v_deg=50),
                SpeakerDevice(id="spk_sub", name="Center Subwoofer", manufacturer="SONORA Pro", model="SUB-18", speaker_type="subwoofer", position=Point3D(x=0.0, y=0.35, z=-7.4), azimuth_deg=0, elevation_deg=0, sensitivity_db_1w1m=98, max_spl_db=134, power_watts=1200, coverage_h_deg=360, coverage_v_deg=360, freq_min_hz=30, freq_max_hz=120, directivity_model="omnidirectional"),
            ],
            "mics": [
                MicrophoneDevice(id="mic_pulpit", name="Pulpit Gooseneck Mic", manufacturer="SONORA Vox", model="SG-Cardioid", mic_type="condenser", position=Point3D(x=0.0, y=1.8, z=-8.2), azimuth_deg=0, polar_pattern="supercardioid"),
                MicrophoneDevice(id="mic_cong", name="Congregation Listener Mic", manufacturer="SONORA Meas", model="Omni-1", mic_type="measurement", position=Point3D(x=0.0, y=1.2, z=2.0), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_stage", name="Raised Chancel Stage", category="structure", kind="stage", position=Point3D(x=0.0, y=0.35, z=-8.2), dimensions=Point3D(x=9.5, y=0.7, z=3.2), material_id="hardwood_floor"),
                SceneObject(id="obj_pews_l", name="Left Seating Block", category="audience", kind="seating", position=Point3D(x=-2.7, y=0.45, z=1.2), dimensions=Point3D(x=4.0, y=0.9, z=11.0), material_id="upholstered_seating", count=60),
                SceneObject(id="obj_pews_r", name="Right Seating Block", category="audience", kind="seating", position=Point3D(x=2.7, y=0.45, z=1.2), dimensions=Point3D(x=4.0, y=0.9, z=11.0), material_id="upholstered_seating", count=60),
                SceneObject(id="obj_curtain", name="Rear Acoustic Curtain", category="treatment", kind="curtain", position=Point3D(x=0.0, y=2.5, z=9.85), dimensions=Point3D(x=8.0, y=4.0, z=0.1), material_id="heavy_curtain"),
            ],
        },
        "conference_room": {
            "name": "Executive Conference Room",
            "desc": "Speech-optimized meeting space (7.5m x 5.5m x 2.9m) with acoustic ceiling tiles and glass wall.",
            "shape": "rectangular",
            "w": 7.5, "l": 5.5, "h": 2.9,
            "wall_mat": "gypsum_board", "floor_mat": "carpet_thin", "ceil_mat": "perforated_panel",
            "target_rt60": 0.45,
            "speakers": [
                SpeakerDevice(id="spk_wall_f", name="Display Soundbar / Front Point", manufacturer="SONORA Com", model="Col-6", speaker_type="point_source", position=Point3D(x=0.0, y=1.8, z=-2.55), azimuth_deg=0, elevation_deg=-10, sensitivity_db_1w1m=90, max_spl_db=110, power_watts=120, coverage_h_deg=110, coverage_v_deg=50),
            ],
            "mics": [
                MicrophoneDevice(id="mic_table", name="Table Boundary Mic", manufacturer="SONORA Com", model="B-Omni", mic_type="boundary", position=Point3D(x=0.0, y=0.78, z=0.0), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_conf_table", name="Conference Table", category="furniture", kind="table", position=Point3D(x=0.0, y=0.38, z=0.2), dimensions=Point3D(x=2.2, y=0.76, z=3.6), material_id="wood_door_solid"),
                SceneObject(id="obj_panel_1", name="Side Wall Fabric Panel", category="treatment", kind="acoustic_panel", position=Point3D(x=-3.7, y=1.5, z=0.2), rotation_deg=Point3D(x=0, y=90, z=0), dimensions=Point3D(x=3.0, y=1.2, z=0.05), material_id="fabric_wrapped_absorber"),
            ],
        },
        "auditorium": {
            "name": "Civic Lecture Auditorium",
            "desc": "Tiered 250-seat auditorium (16m x 22m x 7.5m) with line-array mains and carpeted aisles.",
            "shape": "polygonal",
            "w": 16.0, "l": 22.0, "h": 7.5,
            "wall_mat": "perforated_panel", "floor_mat": "carpet_heavy", "ceil_mat": "gypsum_board",
            "target_rt60": 0.85,
            "speakers": [
                SpeakerDevice(id="spk_la_l", name="Line Array Left", manufacturer="SONORA Array", model="LA-8", speaker_type="line_array", position=Point3D(x=-4.8, y=5.2, z=-8.0), azimuth_deg=10, elevation_deg=-15, sensitivity_db_1w1m=103, max_spl_db=136, power_watts=1500, coverage_h_deg=100, coverage_v_deg=25),
                SpeakerDevice(id="spk_la_r", name="Line Array Right", manufacturer="SONORA Array", model="LA-8", speaker_type="line_array", position=Point3D(x=4.8, y=5.2, z=-8.0), azimuth_deg=-10, elevation_deg=-15, sensitivity_db_1w1m=103, max_spl_db=136, power_watts=1500, coverage_h_deg=100, coverage_v_deg=25),
            ],
            "mics": [
                MicrophoneDevice(id="mic_stage", name="Presenter Lavalier", manufacturer="SONORA Vox", model="Lav-Omni", mic_type="lavalier", position=Point3D(x=0.0, y=2.1, z=-8.5), azimuth_deg=0, polar_pattern="omni"),
                MicrophoneDevice(id="mic_foh", name="FOH Mix Measurement Mic", manufacturer="SONORA Meas", model="M30", mic_type="measurement", position=Point3D(x=0.0, y=1.4, z=5.5), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_stage", name="Main Stage", category="structure", kind="stage", position=Point3D(x=0.0, y=0.45, z=-8.8), dimensions=Point3D(x=11.0, y=0.9, z=4.0), material_id="hardwood_floor"),
                SceneObject(id="obj_seating", name="Auditorium Seating", category="audience", kind="seating", position=Point3D(x=0.0, y=0.5, z=2.0), dimensions=Point3D(x=11.5, y=1.0, z=12.0), material_id="audience_seated", count=240),
            ],
        },
        "rehearsal_room": {
            "name": "Band Rehearsal Room",
            "desc": "Compact band room (6.5m x 5.5m x 3.2m) with stage wedges, vocal PA, and wall treatment.",
            "shape": "rectangular",
            "w": 6.5, "l": 5.5, "h": 3.2,
            "wall_mat": "brick", "floor_mat": "carpet_thin", "ceil_mat": "mineral_wool_50mm",
            "target_rt60": 0.48,
            "speakers": [
                SpeakerDevice(id="spk_pa1", name="Vocal PA Left", manufacturer="SONORA Pro", model="PA-12", speaker_type="pa", position=Point3D(x=-2.4, y=2.1, z=-2.2), azimuth_deg=25, elevation_deg=-10, sensitivity_db_1w1m=97, max_spl_db=126, power_watts=500, coverage_h_deg=90, coverage_v_deg=60),
                SpeakerDevice(id="spk_mon1", name="Floor Wedge Monitor", manufacturer="SONORA Stage", model="Wedge-12", speaker_type="stage_monitor", position=Point3D(x=0.0, y=0.25, z=-0.6), azimuth_deg=180, elevation_deg=38, sensitivity_db_1w1m=96, max_spl_db=124, power_watts=350, coverage_h_deg=75, coverage_v_deg=75),
            ],
            "mics": [
                MicrophoneDevice(id="mic_voc", name="Lead Vocal Dynamic", manufacturer="SONORA Stage", model="Dyn-58", mic_type="dynamic", position=Point3D(x=0.0, y=1.55, z=-1.5), azimuth_deg=0, polar_pattern="cardioid"),
            ],
            "objects": [
                SceneObject(id="obj_abs_rehearsal", name="Rear Wall Broadband Panels", category="treatment", kind="acoustic_panel", position=Point3D(x=0.0, y=1.5, z=2.68), dimensions=Point3D(x=4.0, y=1.5, z=0.1), material_id="fiberglass_100mm"),
            ],
        },
        "classroom": {
            "name": "University Classroom",
            "desc": "Standard classroom (8.5m x 7.0m x 3.1m) engineered for speech clarity (STI / low RT60).",
            "shape": "rectangular",
            "w": 8.5, "l": 7.0, "h": 3.1,
            "wall_mat": "gypsum_board", "floor_mat": "carpet_thin", "ceil_mat": "mineral_wool_50mm",
            "target_rt60": 0.50,
            "speakers": [
                SpeakerDevice(id="spk_cls_l", name="Ceiling Speaker Front", manufacturer="SONORA Inst", model="Ceil-6", speaker_type="ceiling", position=Point3D(x=0.0, y=3.0, z=-1.2), azimuth_deg=0, elevation_deg=-85, sensitivity_db_1w1m=91, max_spl_db=112, power_watts=60, coverage_h_deg=120, coverage_v_deg=120),
                SpeakerDevice(id="spk_cls_r", name="Ceiling Speaker Rear", manufacturer="SONORA Inst", model="Ceil-6", speaker_type="ceiling", position=Point3D(x=0.0, y=3.0, z=1.5), azimuth_deg=0, elevation_deg=-85, sensitivity_db_1w1m=91, max_spl_db=112, power_watts=60, coverage_h_deg=120, coverage_v_deg=120),
            ],
            "mics": [
                MicrophoneDevice(id="mic_student", name="Mid-Room Student Position", manufacturer="SONORA Meas", model="M-Omni", mic_type="measurement", position=Point3D(x=0.5, y=1.15, z=1.0), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_desks", name="Student Desks Zone", category="furniture", kind="table", position=Point3D(x=0.0, y=0.38, z=0.8), dimensions=Point3D(x=6.0, y=0.76, z=4.2), material_id="wood_door_solid", count=24),
            ],
        },
        "home_theatre": {
            "name": "Dedicated Home Theatre",
            "desc": "Controlled cinema room (5.2m x 6.4m x 2.8m) with heavy carpet, bass traps, and LCR+Sub.",
            "shape": "rectangular",
            "w": 5.2, "l": 6.4, "h": 2.8,
            "wall_mat": "fabric_wrapped_absorber", "floor_mat": "carpet_heavy", "ceil_mat": "gypsum_board",
            "target_rt60": 0.32,
            "speakers": [
                SpeakerDevice(id="spk_c", name="Center Channel", manufacturer="SONORA Cine", model="HT-C", speaker_type="point_source", position=Point3D(x=0.0, y=1.1, z=-2.95), azimuth_deg=0, elevation_deg=0, sensitivity_db_1w1m=92, max_spl_db=116, power_watts=200, coverage_h_deg=80, coverage_v_deg=50),
                SpeakerDevice(id="spk_l", name="Left Front", manufacturer="SONORA Cine", model="HT-LR", speaker_type="point_source", position=Point3D(x=-1.8, y=1.15, z=-2.95), azimuth_deg=22, elevation_deg=0, sensitivity_db_1w1m=92, max_spl_db=116, power_watts=200, coverage_h_deg=80, coverage_v_deg=50),
                SpeakerDevice(id="spk_r", name="Right Front", manufacturer="SONORA Cine", model="HT-LR", speaker_type="point_source", position=Point3D(x=1.8, y=1.15, z=-2.95), azimuth_deg=-22, elevation_deg=0, sensitivity_db_1w1m=92, max_spl_db=116, power_watts=200, coverage_h_deg=80, coverage_v_deg=50),
                SpeakerDevice(id="spk_sub", name="Dual-15 Sub", manufacturer="SONORA Cine", model="HT-Sub", speaker_type="subwoofer", position=Point3D(x=-1.1, y=0.35, z=-2.9), azimuth_deg=0, elevation_deg=0, sensitivity_db_1w1m=95, max_spl_db=125, power_watts=800, coverage_h_deg=360, coverage_v_deg=360, freq_min_hz=20, freq_max_hz=120, directivity_model="omnidirectional"),
            ],
            "mics": [
                MicrophoneDevice(id="mic_mlp", name="Main Listening Position", manufacturer="SONORA Meas", model="UMIK-Sim", mic_type="measurement", position=Point3D(x=0.0, y=1.1, z=1.2), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_sofa", name="Cinema Seating Row", category="furniture", kind="seating", position=Point3D(x=0.0, y=0.48, z=1.2), dimensions=Point3D(x=3.2, y=0.95, z=1.0), material_id="upholstered_seating", count=4),
                SceneObject(id="obj_bt1", name="Rear Left Bass Trap", category="treatment", kind="bass_trap", position=Point3D(x=-2.35, y=1.4, z=2.95), dimensions=Point3D(x=0.45, y=2.8, z=0.45), material_id="bass_trap_corner"),
                SceneObject(id="obj_bt2", name="Rear Right Bass Trap", category="treatment", kind="bass_trap", position=Point3D(x=2.35, y=1.4, z=2.95), dimensions=Point3D(x=0.45, y=2.8, z=0.45), material_id="bass_trap_corner"),
            ],
        },
        "cinema": {
            "name": "Commercial Cinema Theatre",
            "desc": "Large screening theatre (14m x 20m x 7.0m) with heavy wall drapes and raked seating.",
            "shape": "rectangular",
            "w": 14.0, "l": 20.0, "h": 7.0,
            "wall_mat": "fiberglass_100mm", "floor_mat": "carpet_heavy", "ceil_mat": "mineral_wool_50mm",
            "target_rt60": 0.60,
            "speakers": [
                SpeakerDevice(id="spk_scr_c", name="Behind-Screen Center", manufacturer="SONORA Screen", model="SC-215", speaker_type="pa", position=Point3D(x=0.0, y=3.2, z=-9.4), azimuth_deg=0, elevation_deg=-8, sensitivity_db_1w1m=102, max_spl_db=134, power_watts=1000, coverage_h_deg=90, coverage_v_deg=40),
            ],
            "mics": [
                MicrophoneDevice(id="mic_ref", name="Reference Seat (2/3 Back)", manufacturer="SONORA Meas", model="Ref-Omni", mic_type="measurement", position=Point3D(x=0.0, y=1.3, z=3.3), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_seats", name="Cinema Audience", category="audience", kind="seating", position=Point3D(x=0.0, y=0.6, z=1.5), dimensions=Point3D(x=11.0, y=1.1, z=13.0), material_id="audience_seated", count=180),
            ],
        },
        "restaurant": {
            "name": "L-Shaped Bistro & Restaurant",
            "desc": "L-shaped dining hall (11m x 10m x 3.4m) with hard floors and untreated masonry—classic Lombard-effect test case.",
            "shape": "l_shaped",
            "w": 11.0, "l": 10.0, "h": 3.4,
            "wall_mat": "brick", "floor_mat": "ceramic_tile", "ceil_mat": "concrete",
            "target_rt60": 0.65,
            "speakers": [
                SpeakerDevice(id="spk_bgm1", name="BGM Wall Speaker", manufacturer="SONORA Inst", model="Surf-8", speaker_type="point_source", position=Point3D(x=-4.8, y=2.6, z=-3.0), azimuth_deg=65, elevation_deg=-20, sensitivity_db_1w1m=90, max_spl_db=112, power_watts=100, coverage_h_deg=100, coverage_v_deg=90),
            ],
            "mics": [
                MicrophoneDevice(id="mic_diner", name="Dining Table Listener", manufacturer="SONORA Meas", model="Omni-Ref", mic_type="measurement", position=Point3D(x=-2.0, y=1.15, z=1.5), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_t1", name="Dining Tables", category="furniture", kind="table", position=Point3D(x=-2.2, y=0.38, z=-1.5), dimensions=Point3D(x=3.0, y=0.76, z=3.0), material_id="wood_door_solid", count=6),
            ],
        },
        "open_hall": {
            "name": "Multi-Purpose Open Hall",
            "desc": "Large community hall (16m x 24m x 6.0m) with metal roof and concrete walls.",
            "shape": "rectangular",
            "w": 16.0, "l": 24.0, "h": 6.0,
            "wall_mat": "concrete", "floor_mat": "ceramic_tile", "ceil_mat": "metal_sheet",
            "target_rt60": 1.30,
            "speakers": [
                SpeakerDevice(id="spk_hall_l", name="PA Main L", manufacturer="SONORA Pro", model="PA-15", speaker_type="pa", position=Point3D(x=-5.2, y=3.2, z=-9.5), azimuth_deg=15, elevation_deg=-10, sensitivity_db_1w1m=99, max_spl_db=130, power_watts=800),
                SpeakerDevice(id="spk_hall_r", name="PA Main R", manufacturer="SONORA Pro", model="PA-15", speaker_type="pa", position=Point3D(x=5.2, y=3.2, z=-9.5), azimuth_deg=-15, elevation_deg=-10, sensitivity_db_1w1m=99, max_spl_db=130, power_watts=800),
            ],
            "mics": [
                MicrophoneDevice(id="mic_hall", name="Hall Center Listener", manufacturer="SONORA Meas", model="M-Omni", mic_type="measurement", position=Point3D(x=0.0, y=1.4, z=2.0), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [],
        },
        "podcast_studio": {
            "name": "Podcast & Voiceover Booth",
            "desc": "Intimate voice room (3.6m x 3.2m x 2.6m) with heavy absorption for dry, crisp dialogue.",
            "shape": "rectangular",
            "w": 3.6, "l": 3.2, "h": 2.6,
            "wall_mat": "acoustic_foam_50mm", "floor_mat": "carpet_heavy", "ceil_mat": "rockwool_panel_100mm",
            "target_rt60": 0.22,
            "speakers": [
                SpeakerDevice(id="spk_pod", name="Reference Monitor", manufacturer="SONORA Ref", model="Near-5", speaker_type="point_source", position=Point3D(x=0.0, y=1.25, z=-1.1), azimuth_deg=0, elevation_deg=-5, sensitivity_db_1w1m=88, max_spl_db=106, power_watts=90, coverage_h_deg=100, coverage_v_deg=80),
            ],
            "mics": [
                MicrophoneDevice(id="mic_host", name="Host Broadcast Dynamic", manufacturer="SONORA Vox", model="Pod-Dyn", mic_type="dynamic", position=Point3D(x=0.0, y=1.12, z=0.15), azimuth_deg=180, polar_pattern="cardioid"),
            ],
            "objects": [
                SceneObject(id="obj_pod_tbl", name="Podcast Table", category="furniture", kind="table", position=Point3D(x=0.0, y=0.38, z=0.0), dimensions=Point3D(x=1.6, y=0.76, z=0.9), material_id="wood_door_solid"),
            ],
        },
        "concert_hall": {
            "name": "Symphony Concert Hall",
            "desc": "Shoebox concert hall (20m x 36m x 14m) with timber diffusion, balconies, and ~1.9 s classical reverberation.",
            "shape": "rectangular",
            "w": 20.0, "l": 36.0, "h": 14.0,
            "wall_mat": "wooden_diffuser", "floor_mat": "hardwood_floor", "ceil_mat": "plaster",
            "target_rt60": 1.90,
            "speakers": [
                SpeakerDevice(id="spk_orch", name="Stage Acoustic Source", manufacturer="SONORA Sim", model="Omni-Dodeca", speaker_type="point_source", position=Point3D(x=0.0, y=1.8, z=-13.0), azimuth_deg=0, elevation_deg=0, sensitivity_db_1w1m=96, max_spl_db=122, power_watts=300, coverage_h_deg=360, coverage_v_deg=360, directivity_model="omnidirectional"),
            ],
            "mics": [
                MicrophoneDevice(id="mic_parterre", name="Parterre Listener (Row 12)", manufacturer="SONORA Meas", model="Omni-1", mic_type="measurement", position=Point3D(x=2.2, y=1.3, z=4.0), azimuth_deg=180, polar_pattern="omni"),
            ],
            "objects": [
                SceneObject(id="obj_ch_stage", name="Orchestra Stage", category="structure", kind="stage", position=Point3D(x=0.0, y=0.5, z=-13.5), dimensions=Point3D(x=16.0, y=1.0, z=8.0), material_id="hardwood_floor"),
                SceneObject(id="obj_ch_balc", name="Rear Balcony", category="structure", kind="balcony", position=Point3D(x=0.0, y=5.5, z=14.5), dimensions=Point3D(x=19.5, y=0.6, z=6.0), material_id="wood_door_solid"),
                SceneObject(id="obj_ch_aud", name="Concert Hall Audience", category="audience", kind="seating", position=Point3D(x=0.0, y=0.55, z=3.5), dimensions=Point3D(x=16.0, y=1.0, z=18.0), material_id="audience_seated", count=650),
            ],
        },
    }

    cfg = configs.get(preset_id, configs["recording_studio"])
    poly, walls = generate_room_polygon_and_walls(
        shape=cfg["shape"],  # type: ignore[arg-type]
        width=cfg["w"],
        length=cfg["l"],
        height=cfg["h"],
        wall_material_id=cfg["wall_mat"],
    )

    openings: List[WallOpening] = []
    if len(walls) >= 3:
        openings.append(
            WallOpening(
                id="door_main",
                kind="door",
                wall_id=walls[2].id,
                offset_along_wall=0.22,
                width=0.95,
                height=2.1,
                sill_height=0.0,
                material_id="wood_door_solid",
            )
        )
    if len(walls) >= 2 and preset_id in {"conference_room", "classroom", "restaurant"}:
        openings.append(
            WallOpening(
                id="win_side",
                kind="window",
                wall_id=walls[1].id,
                offset_along_wall=0.5,
                width=2.6,
                height=1.4,
                sill_height=0.9,
                material_id="double_glass",
            )
        )

    room = RoomGeometry(
        shape=cfg["shape"],  # type: ignore[arg-type]
        width=cfg["w"],
        length=cfg["l"],
        height=cfg["h"],
        wall_thickness=0.2,
        ceiling_shape="flat",
        floor_elevation=0.0,
        polygon=poly,
        walls=walls,
        openings=openings,
        floor_material_id=cfg["floor_mat"],
        ceiling_material_id=cfg["ceil_mat"],
    )

    return ProjectDocument(
        id=pid,
        name=cfg["name"],
        description=cfg["desc"],
        preset_id=preset_id,
        units="metric",
        room=room,
        objects=cfg["objects"],
        speakers=cfg["speakers"],
        microphones=cfg["mics"],
        acoustic_settings=AcousticSettings(target_rt60_s=cfg["target_rt60"]),
        dsp_chain=_default_dsp_chain(),
    )


PRESET_CATALOG = [
    {"id": "recording_studio", "name": "Recording Studio", "summary": "6.0×4.8×3.0m treated room with bass traps & QRD diffuser"},
    {"id": "church", "name": "Church Hall", "summary": "12×20×6.5m worship hall with stage, PA mains & seating"},
    {"id": "conference_room", "name": "Conference Room", "summary": "7.5×5.5×2.9m speech meeting room"},
    {"id": "auditorium", "name": "Auditorium", "summary": "16×22×7.5m splayed hall with line arrays"},
    {"id": "rehearsal_room", "name": "Rehearsal Room", "summary": "6.5×5.5×3.2m band practice room with floor wedge"},
    {"id": "classroom", "name": "Classroom", "summary": "8.5×7.0×3.1m classroom with ceiling speakers"},
    {"id": "home_theatre", "name": "Home Theatre", "summary": "5.2×6.4×2.8m LCR + sub treated cinema"},
    {"id": "cinema", "name": "Cinema", "summary": "14×20×7.0m commercial screening room"},
    {"id": "restaurant", "name": "Restaurant (L-Shaped)", "summary": "11×10×3.4m L-shaped reverberant dining space"},
    {"id": "open_hall", "name": "Open Hall", "summary": "16×24×6.0m concrete & metal-roof hall"},
    {"id": "podcast_studio", "name": "Podcast Studio", "summary": "3.6×3.2×2.6m dry vocal booth"},
    {"id": "concert_hall", "name": "Concert Hall", "summary": "20×36×14m classical shoebox hall with balcony"},
]
