"""Natural-language room generator and constraint-based acoustic optimizer."""

from __future__ import annotations

import copy
import re
import uuid
from typing import List, Optional, Tuple

from ..models.presets import MATERIALS_BY_ID, generate_room_polygon_and_walls
from ..models.schemas import (
    AcousticSettings,
    DSPChainConfig,
    MicrophoneDevice,
    OptimizeRequest,
    Point3D,
    ProjectDocument,
    RoomGeometry,
    SceneObject,
    SpeakerDevice,
    UnitSystem,
    WallOpening,
)
from .geometry import analyze_room_geometry
from .propagation import compute_feedback_risk, compute_spl_map
from .reverberation import compute_reverberation


FT_TO_M = 0.3048


def _extract_dimensions(text: str) -> Tuple[float, float, float, UnitSystem]:
    """Parse width x length and ceiling height from natural language (supports ft and m)."""
    t = text.lower()
    is_imperial = any(u in t for u in ["ft", "feet", "foot", "'"])

    # Match patterns like "40 ft x 20 ft" or "12m x 8m" or "40 by 20"
    m_xy = re.search(
        r"(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|m|meters|metres)?\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)\s*(ft|feet|foot|m|meters|metres)?",
        t,
    )
    width = 10.0
    length = 14.0
    if m_xy:
        a = float(m_xy.group(1))
        b = float(m_xy.group(2))
        unit_token = m_xy.group(3) or ("ft" if is_imperial else "m")
        scale = FT_TO_M if unit_token.startswith("f") else 1.0
        # Larger span typically length (Z), narrower width (X) unless specified
        width = min(a, b) * scale
        length = max(a, b) * scale

    # Match height / ceiling
    m_h = re.search(
        r"(?:ceiling|height|high|tall)\s*(?:of|is|at|:)?\s*(\d+(?:\.\d+)?)\s*(ft|feet|foot|m|meters|metres)?|"
        r"(\d+(?:\.\d+)?)\s*(ft|feet|foot|m|meters|metres)?\s*(?:ceiling|high|tall)",
        t,
    )
    height = 3.5
    if m_h:
        val = float(m_h.group(1) or m_h.group(3))
        ut = m_h.group(2) or m_h.group(4) or ("ft" if is_imperial else "m")
        height = val * (FT_TO_M if ut.startswith("f") else 1.0)
    elif "church" in t or "hall" in t or "auditorium" in t:
        height = 5.5

    width = max(2.0, min(100.0, round(width, 2)))
    length = max(2.0, min(120.0, round(length, 2)))
    height = max(2.0, min(40.0, round(height, 2)))
    return width, length, height, ("imperial" if is_imperial else "metric")


def _match_material(clause: str, fallback: str) -> str:
    c = clause.lower()
    if "concrete" in c or "cement" in c:
        return "concrete"
    if "brick" in c or "masonry" in c:
        return "brick"
    if "tile" in c or "ceramic" in c:
        return "ceramic_tile"
    if "marble" in c or "stone" in c:
        return "marble"
    if "metal" in c or "steel" in c or "tin" in c or "corrugated" in c:
        return "metal_sheet"
    if "heavy carpet" in c:
        return "carpet_heavy"
    if "carpet" in c or "rug" in c:
        return "carpet_thin"
    if "wood" in c or "hardwood" in c or "timber" in c or "parquet" in c:
        return "hardwood_floor"
    if "glass" in c or "window" in c:
        return "double_glass"
    if "drywall" in c or "gypsum" in c or "plasterboard" in c:
        return "gypsum_board"
    if "plaster" in c:
        return "plaster"
    if "foam" in c:
        return "acoustic_foam_50mm"
    if "mineral wool" in c or "rockwool" in c:
        return "rockwool_panel_100mm"
    if "fiberglass" in c:
        return "fiberglass_100mm"
    if "curtain" in c or "drape" in c:
        return "heavy_curtain"
    return fallback


def generate_room_from_prompt(prompt: str, units_override: Optional[UnitSystem] = None) -> dict:
    """Parse natural language requirements into a full editable ProjectDocument + diagnostic report."""
    t = prompt.lower()
    width, length, height, parsed_units = _extract_dimensions(prompt)
    units = units_override or parsed_units

    shape = "rectangular"
    if "l-shaped" in t or "l shaped" in t:
        shape = "l_shaped"
    elif "circular" in t or "round" in t:
        shape = "circular"
    elif "square" in t:
        shape = "square"
        side = max(width, length)
        width, length = side, side
    elif "polygon" in t or "splayed" in t or "hex" in t:
        shape = "polygonal"

    # Extract surface materials from context around keywords
    wall_mat = "painted_concrete"
    floor_mat = "hardwood_floor"
    ceil_mat = "gypsum_board"

    for seg in re.split(r"[,.;]", t):
        if "wall" in seg:
            wall_mat = _match_material(seg, wall_mat)
        if "floor" in seg or "tile" in seg or "carpet" in seg:
            floor_mat = _match_material(seg, floor_mat)
        if "roof" in seg or "ceiling" in seg:
            ceil_mat = _match_material(seg, ceil_mat)

    poly, walls = generate_room_polygon_and_walls(
        shape=shape,  # type: ignore[arg-type]
        width=width,
        length=length,
        height=height,
        wall_material_id=wall_mat,
    )

    objects: List[SceneObject] = []
    speakers: List[SpeakerDevice] = []
    mics: List[MicrophoneDevice] = []

    has_stage = "stage" in t or "altar" in t or "pulpit" in t or "church" in t
    if has_stage:
        stage_d = min(4.0, length * 0.24)
        stage_w = min(width * 0.85, width - 0.8)
        objects.append(
            SceneObject(
                id="gen_stage",
                name="Front Stage",
                category="structure",
                kind="stage",
                position=Point3D(x=0.0, y=0.35, z=-length * 0.5 + stage_d * 0.5 + 0.3),
                dimensions=Point3D(x=stage_w, y=0.7, z=stage_d),
                material_id="hardwood_floor",
            )
        )

    # Seating count
    m_seats = re.search(r"(\d+)\s*(?:people|persons|seats|listeners|guests|congregation|audience)", t)
    seat_count = int(m_seats.group(1)) if m_seats else (80 if ("church" in t or "hall" in t or "auditorium" in t) else 0)
    if seat_count > 0 or "seating" in t or "chairs" in t or "pews" in t:
        count = max(4, min(2000, seat_count or 40))
        zone_w = max(2.0, width - 1.6)
        zone_l = max(2.0, length * 0.55)
        objects.append(
            SceneObject(
                id="gen_seating",
                name=f"Seating ({count} listeners)",
                category="audience",
                kind="seating",
                position=Point3D(x=0.0, y=0.45, z=length * 0.1),
                dimensions=Point3D(x=zone_w, y=0.9, z=zone_l),
                material_id="upholstered_seating",
                count=count,
            )
        )

    if "pillar" in t or "column" in t:
        objects.append(
            SceneObject(
                id="gen_pillar_1",
                name="Structural Pillar L",
                category="structure",
                kind="pillar",
                position=Point3D(x=-width * 0.3, y=height * 0.5, z=0.0),
                dimensions=Point3D(x=0.45, y=height, z=0.45),
                material_id="concrete",
            )
        )

    # Openings
    openings: List[WallOpening] = []
    if len(walls) >= 3:
        openings.append(
            WallOpening(
                id="gen_door",
                kind="door",
                wall_id=walls[2].id,
                offset_along_wall=0.5,
                width=1.1,
                height=2.1,
                sill_height=0.0,
                material_id="wood_door_solid",
            )
        )
    if "window" in t and len(walls) >= 2:
        openings.append(
            WallOpening(
                id="gen_window",
                kind="window",
                wall_id=walls[1].id,
                offset_along_wall=0.5,
                width=2.4,
                height=1.3,
                sill_height=0.9,
                material_id="double_glass",
            )
        )

    # Default sensible PA / source + listener mic
    speakers.append(
        SpeakerDevice(
            id="gen_spk_l",
            name="Main Speaker L",
            speaker_type="pa" if width > 7.0 else "point_source",
            position=Point3D(x=-width * 0.32, y=min(height - 0.5, 2.8), z=-length * 0.36),
            azimuth_deg=12,
            elevation_deg=-10,
            sensitivity_db_1w1m=97,
            max_spl_db=126,
        )
    )
    if width >= 5.0:
        speakers.append(
            SpeakerDevice(
                id="gen_spk_r",
                name="Main Speaker R",
                speaker_type="pa" if width > 7.0 else "point_source",
                position=Point3D(x=width * 0.32, y=min(height - 0.5, 2.8), z=-length * 0.36),
                azimuth_deg=-12,
                elevation_deg=-10,
                sensitivity_db_1w1m=97,
                max_spl_db=126,
            )
        )
    mics.append(
        MicrophoneDevice(
            id="gen_mic_listener",
            name="Listener Reference Position",
            mic_type="measurement",
            position=Point3D(x=0.0, y=1.25, z=length * 0.15),
            azimuth_deg=180,
            polar_pattern="omni",
        )
    )

    target_rt = 0.45 if ("studio" in t or "conference" in t or "classroom" in t) else (1.05 if "church" in t else 0.75)

    room_title = "Generated Acoustic Space"
    for kw, label in [
        ("church", "Generated Church Hall"),
        ("studio", "Generated Studio"),
        ("auditorium", "Generated Auditorium"),
        ("classroom", "Generated Classroom"),
        ("conference", "Generated Conference Room"),
        ("theatre", "Generated Theatre"),
        ("theater", "Generated Theatre"),
        ("restaurant", "Generated Restaurant"),
    ]:
        if kw in t:
            room_title = label
            break

    project = ProjectDocument(
        id=f"proj_{uuid.uuid4().hex[:8]}",
        name=room_title,
        description=f"Auto-generated from prompt: {prompt.strip()}",
        units=units,
        room=RoomGeometry(
            shape=shape,  # type: ignore[arg-type]
            width=width,
            length=length,
            height=height,
            polygon=poly,
            walls=walls,
            openings=openings,
            floor_material_id=floor_mat,
            ceiling_material_id=ceil_mat,
        ),
        objects=objects,
        speakers=speakers,
        microphones=mics,
        acoustic_settings=AcousticSettings(target_rt60_s=target_rt),
        dsp_chain=DSPChainConfig(),
    )

    metrics = analyze_room_geometry(project)
    reverb = compute_reverberation(project, metrics)
    issues = list(reverb["warnings"])

    rt_mid = reverb["midband_eyring_rt60_s"]
    if rt_mid > target_rt + 0.35:
        issues.append(
            f"Excessive reverberation predicted: mid-band Eyring RT60 is {rt_mid:.2f} s vs target {target_rt:.2f} s. "
            "Hard wall/floor/roof surfaces will degrade speech intelligibility."
        )
    if wall_mat in {"concrete", "brick", "painted_concrete"}:
        issues.append("Parallel hard walls risk flutter echo and strong early slap-back reflections.")

    return {
        "project": project,
        "summary": {
            "parsed_dimensions_m": {"width": width, "length": length, "height": height},
            "materials_selected": {"walls": wall_mat, "floor": floor_mat, "ceiling": ceil_mat},
            "volume_m3": round(metrics.volume_m3, 2),
            "total_surface_area_m2": round(metrics.total_surface_area_m2, 2),
            "predicted_midband_eyring_rt60_s": rt_mid,
            "target_rt60_s": target_rt,
            "identified_problems": issues,
        },
    }


def optimize_room_acoustics(req: OptimizeRequest) -> dict:
    """Explore multiple acoustic treatment & placement strategies under explicit objective & constraints."""
    base = copy.deepcopy(req.project)
    default_targets = {
        "clear_speech": 0.55,
        "music_warmth": 1.15,
        "studio_control": 0.32,
        "home_cinema": 0.35,
    }
    target_rt = req.target_rt60_s or default_targets[req.objective]
    base.acoustic_settings.target_rt60_s = target_rt

    base_metrics = analyze_room_geometry(base)
    base_rev = compute_reverberation(base, base_metrics)
    base_spl = compute_spl_map(base, base_metrics)
    base_fb = compute_feedback_risk(base, base_metrics)

    lx, ly, lz = base_metrics.bounding_box_m
    candidates = []

    # Candidate A: Targeted Wall Absorption + Carpet/Curtain (Low/Medium Cost)
    cand_a = copy.deepcopy(base)
    cand_a.id = f"{base.id}_opt_a"
    cand_a.name = f"{base.name} [Opt A: Wall Panels]"
    panel_w = min(lx * 0.45, 3.0)
    panel_d = min(lz * 0.45, 3.5)
    cand_a.objects.extend(
        [
            SceneObject(
                id="opt_a_left",
                name="Opt Left Wall Absorber",
                category="treatment",
                kind="acoustic_panel",
                position=Point3D(x=-lx * 0.48, y=min(ly * 0.5, 1.6), z=0.0),
                rotation_deg=Point3D(x=0, y=90, z=0),
                dimensions=Point3D(x=panel_d, y=1.4, z=0.06),
                material_id="fabric_wrapped_absorber",
            ),
            SceneObject(
                id="opt_a_right",
                name="Opt Right Wall Absorber",
                category="treatment",
                kind="acoustic_panel",
                position=Point3D(x=lx * 0.48, y=min(ly * 0.5, 1.6), z=0.0),
                rotation_deg=Point3D(x=0, y=-90, z=0),
                dimensions=Point3D(x=panel_d, y=1.4, z=0.06),
                material_id="fabric_wrapped_absorber",
            ),
            SceneObject(
                id="opt_a_rear",
                name="Opt Rear Wall Curtain",
                category="treatment",
                kind="curtain",
                position=Point3D(x=0.0, y=min(ly * 0.5, 1.8), z=lz * 0.48),
                dimensions=Point3D(x=panel_w * 1.4, y=min(ly * 0.8, 2.4), z=0.08),
                material_id="heavy_curtain",
            ),
        ]
    )
    candidates.append(
        (
            "Targeted Side & Rear Wall Absorption",
            "Low/Medium budget: treats horizontal flutter echo and rear slap-back without modifying ceiling.",
            "Leaves vertical floor-ceiling reflections and low-end modal build-up largely untreated.",
            cand_a,
        )
    )

    # Candidate B: Broadband + Ceiling Clouds + Corner Bass Traps + Speaker Aiming
    cand_b = copy.deepcopy(cand_a)
    cand_b.id = f"{base.id}_opt_b"
    cand_b.name = f"{base.name} [Opt B: Broadband + Ceiling]"
    cand_b.room.ceiling_material_id = "mineral_wool_50mm" if req.objective != "music_warmth" else "wooden_diffuser"
    cand_b.objects.extend(
        [
            SceneObject(
                id="opt_b_bt1",
                name="Opt Corner Bass Trap FL",
                category="treatment",
                kind="bass_trap",
                position=Point3D(x=-lx * 0.45, y=ly * 0.5, z=-lz * 0.45),
                dimensions=Point3D(x=0.45, y=ly, z=0.45),
                material_id="bass_trap_corner",
            ),
            SceneObject(
                id="opt_b_bt2",
                name="Opt Corner Bass Trap FR",
                category="treatment",
                kind="bass_trap",
                position=Point3D(x=lx * 0.45, y=ly * 0.5, z=-lz * 0.45),
                dimensions=Point3D(x=0.45, y=ly, z=0.45),
                material_id="bass_trap_corner",
            ),
        ]
    )
    # Aim speakers slightly more downward toward listener area to reduce wall splash
    for spk in cand_b.speakers:
        if spk.speaker_type != "subwoofer":
            spk.elevation_deg = max(-25.0, min(-8.0, spk.elevation_deg - 4.0))
    candidates.append(
        (
            "Broadband Ceiling + Corner Bass Traps + Speaker Aiming",
            "Medium/High budget: controls both mid/high decay and low-frequency modal decay while aiming direct energy onto listeners.",
            "Higher installation cost; ceiling acoustic treatment required.",
            cand_b,
        )
    )

    # Candidate C: Hybrid Absorption + QRD Diffusion + Geometry/Seating Optimization
    cand_c = copy.deepcopy(cand_b)
    cand_c.id = f"{base.id}_opt_c"
    cand_c.name = f"{base.name} [Opt C: Balanced Diffusion]"
    if req.allow_dimension_tuning and cand_c.room.shape == "rectangular":
        # Bolt-area / Golden-ratio inspired height/width ratio adjustment if equal dimensions exist
        if abs(cand_c.room.width - cand_c.room.height) < 0.4:
            cand_c.room.width = round(cand_c.room.width * 1.18, 2)
            poly, walls = generate_room_polygon_and_walls(
                cand_c.room.shape, cand_c.room.width, cand_c.room.length, cand_c.room.height,
                wall_material_id=cand_c.room.walls[0].material_id if cand_c.room.walls else "painted_concrete",
            )
            cand_c.room.polygon = poly
            cand_c.room.walls = walls
    cand_c.objects.append(
        SceneObject(
            id="opt_c_qrd",
            name="Opt Rear QRD Diffuser Array",
            category="treatment",
            kind="diffuser",
            position=Point3D(x=0.0, y=min(ly * 0.5, 1.6), z=lz * 0.47),
            dimensions=Point3D(x=min(lx * 0.6, 3.6), y=1.4, z=0.16),
            material_id="qrd_diffuser",
        )
    )
    if req.budget_tier == "high":
        cand_c.room.floor_material_id = "carpet_heavy"
    candidates.append(
        (
            "Hybrid Absorption + QRD Diffusion" + (" + Proportion Tuning" if req.allow_dimension_tuning else ""),
            "Preserves natural liveness and spatial envelopment while preventing slap-back and modal pile-up.",
            "Requires precision diffuser fabrication or higher material budget.",
            cand_c,
        )
    )

    evaluated = []
    for title, summary, tradeoff, cand in candidates:
        cm = analyze_room_geometry(cand)
        crev = compute_reverberation(cand, cm)
        cspl = compute_spl_map(cand, cm)
        cfb = compute_feedback_risk(cand, cm)

        rt_err = abs(crev["midband_eyring_rt60_s"] - target_rt)
        spl_span = cspl["uniformity_span_db"]
        max_fb = max([p["risk_score"] for p in cfb["pairs"]], default=0)
        # Objective score: lower error + better uniformity + lower feedback risk
        score = max(0.0, round(100.0 - rt_err * 60.0 - spl_span * 1.8 - max_fb * 0.25, 1))

        evaluated.append(
            {
                "title": title,
                "summary": summary,
                "tradeoff": tradeoff,
                "objective_score": score,
                "metrics": {
                    "midband_eyring_rt60_s": crev["midband_eyring_rt60_s"],
                    "rt60_125hz_s": crev["bands"][0]["eyring_rt60_s"],
                    "spl_uniformity_span_db": spl_span,
                    "peak_feedback_risk_score": max_fb,
                },
                "project": cand,
            }
        )

    evaluated.sort(key=lambda x: x["objective_score"], reverse=True)
    return {
        "objective_definition": {
            "objective": req.objective,
            "target_rt60_s": target_rt,
            "budget_tier": req.budget_tier,
            "listener_count": req.listener_count,
            "formula": "Score = 100 - 60*|RT60_eyring - RT60_target| - 1.8*SPL_span_dB - 0.25*Peak_Feedback_Risk",
            "note": "Scores are heuristic multi-criteria trade-offs; acoustic optimality depends on physical installation tolerances.",
        },
        "baseline": {
            "midband_eyring_rt60_s": base_rev["midband_eyring_rt60_s"],
            "rt60_125hz_s": base_rev["bands"][0]["eyring_rt60_s"],
            "spl_uniformity_span_db": base_spl["uniformity_span_db"],
            "peak_feedback_risk_score": max([p["risk_score"] for p in base_fb["pairs"]], default=0),
        },
        "candidates": evaluated,
    }
