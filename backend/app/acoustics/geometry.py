"""Room geometry calculations: polygon areas, volumes, surface areas, and acoustic planes."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Tuple

from ..models.presets import MATERIALS_BY_ID, generate_room_polygon_and_walls
from ..models.schemas import AcousticMaterial, Point2D, Point3D, ProjectDocument, WallSegment


@dataclass
class SurfaceElement:
    id: str
    name: str
    area_m2: float
    material: AcousticMaterial
    scattering: float
    kind: str  # wall | floor | ceiling | opening | object


@dataclass
class RoomMetrics:
    floor_area_m2: float
    ceiling_area_m2: float
    net_wall_area_m2: float
    total_surface_area_m2: float
    volume_m3: float
    perimeter_m: float
    mean_free_path_m: float
    bounding_box_m: Tuple[float, float, float]  # width_x, height_y, length_z
    surfaces: List[SurfaceElement]
    polygon_xy: List[Point2D]
    walls: List[WallSegment]


def polygon_area_and_perimeter(pts: List[Point2D]) -> Tuple[float, float]:
    if len(pts) < 3:
        return 0.0, 0.0
    area_sum = 0.0
    perim = 0.0
    n = len(pts)
    for i in range(n):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        area_sum += p1.x * p2.y - p2.x * p1.y
        perim += math.hypot(p2.x - p1.x, p2.y - p1.y)
    return abs(area_sum) * 0.5, perim


def resolve_material(material_id: str, custom_materials: Optional[Dict[str, AcousticMaterial]] = None) -> AcousticMaterial:
    if custom_materials and material_id in custom_materials:
        return custom_materials[material_id]
    return MATERIALS_BY_ID.get(material_id, MATERIALS_BY_ID["painted_concrete"])


def analyze_room_geometry(
    project: ProjectDocument,
    custom_materials: Optional[Dict[str, AcousticMaterial]] = None,
) -> RoomMetrics:
    """Compute exact room volume, surface areas, and acoustic surface elements."""
    room = project.room
    pts = list(room.polygon)
    walls = list(room.walls)
    if len(pts) < 3 or len(walls) < 3:
        pts, walls = generate_room_polygon_and_walls(
            shape=room.shape,
            width=room.width,
            length=room.length,
            height=room.height,
            thickness=room.wall_thickness,
            custom_polygon=pts if len(pts) >= 3 else None,
        )

    floor_area, perimeter = polygon_area_and_perimeter(pts)
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    span_x = max(xs) - min(xs) if xs else room.width
    span_z = max(ys) - min(ys) if ys else room.length

    # Ceiling volume & surface factor based on ceiling shape
    h_base = room.height
    h_peak = room.ceiling_peak_height or (h_base + 1.2)
    if room.ceiling_shape == "pitched":
        avg_h = 0.5 * (h_base + max(h_base, h_peak))
        rise = max(0.0, h_peak - h_base)
        slope_factor = math.hypot(span_x * 0.5, rise) / max(0.1, span_x * 0.5)
        ceiling_area = floor_area * slope_factor
    elif room.ceiling_shape == "vaulted":
        rise = max(0.0, h_peak - h_base)
        avg_h = h_base + (2.0 / 3.0) * rise
        ceiling_area = floor_area * (1.0 + 0.35 * (rise / max(1.0, span_x)))
    elif room.ceiling_shape == "coffered":
        avg_h = h_base
        ceiling_area = floor_area * 1.12
    else:
        avg_h = h_base
        ceiling_area = floor_area

    volume = max(1.0, floor_area * avg_h)
    # Subtract major solid structural volume (stage/balcony/pillars) slightly for realism
    for obj in project.objects:
        if obj.participates_in_acoustics and obj.kind in {"stage", "platform", "pillar"}:
            obj_vol = obj.dimensions.x * obj.dimensions.y * obj.dimensions.z
            volume = max(1.0, volume - 0.5 * obj_vol)

    surfaces: List[SurfaceElement] = []

    # Openings grouped by wall_id
    openings_by_wall: Dict[str, List] = {}
    for op in room.openings:
        openings_by_wall.setdefault(op.wall_id, []).append(op)

    net_wall_area = 0.0
    for w in walls:
        w_len = math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
        gross_area = w_len * w.height
        op_area_sum = 0.0
        for op in openings_by_wall.get(w.id, []):
            op_area = min(gross_area * 0.85, op.width * op.height)
            op_area_sum += op_area
            if op.is_open or op.kind == "opening":
                # Open window/door or portal acts as acoustic energy sink (leakage outdoors or to adjacent space)
                leak_alpha = 0.78 if op.adjacent_space_rt60_s else 0.95
                from ..models.schemas import OctaveCoefficients
                op_mat = AcousticMaterial(
                    id=f"open_{op.id}",
                    name=f"Open {op.kind.title()}",
                    category="custom",
                    thickness_mm=1.0,
                    absorption=OctaveCoefficients(**{str(b): leak_alpha for b in [125, 250, 500, 1000, 2000, 4000, 8000]}),
                    scattering=0.05,
                    mounting="Open acoustic aperture",
                    description="Acoustic energy leakage through open window, door, or portal.",
                    is_illustrative=True,
                )
            else:
                op_mat = resolve_material(op.material_id, custom_materials)
            surfaces.append(
                SurfaceElement(
                    id=op.id,
                    name=f"{op.kind.title()} ({w.name}){' [OPEN]' if (op.is_open or op.kind == 'opening') else ''}",
                    area_m2=op_area,
                    material=op_mat,
                    scattering=op_mat.scattering,
                    kind="opening",
                )
            )
        net_area = max(0.1, gross_area - op_area_sum)
        net_wall_area += net_area
        w_mat = resolve_material(w.material_id, custom_materials)
        surfaces.append(
            SurfaceElement(
                id=w.id,
                name=w.name,
                area_m2=net_area,
                material=w_mat,
                scattering=w.scattering_override if w.scattering_override is not None else w_mat.scattering,
                kind="wall",
            )
        )

    floor_mat = resolve_material(room.floor_material_id, custom_materials)
    ceil_mat = resolve_material(room.ceiling_material_id, custom_materials)
    surfaces.append(
        SurfaceElement(
            id="floor",
            name="Room Floor",
            area_m2=floor_area,
            material=floor_mat,
            scattering=floor_mat.scattering,
            kind="floor",
        )
    )
    surfaces.append(
        SurfaceElement(
            id="ceiling",
            name="Room Ceiling",
            area_m2=ceiling_area,
            material=ceil_mat,
            scattering=ceil_mat.scattering,
            kind="ceiling",
        )
    )

    # Participating acoustic objects (panels, bass traps, curtains, carpets, seating, audience)
    for obj in project.objects:
        if not obj.participates_in_acoustics:
            continue
        mat = resolve_material(obj.material_id, custom_materials)
        dx, dy, dz = obj.dimensions.x, obj.dimensions.y, obj.dimensions.z
        if obj.surface_area_m2_override is not None:
            area = obj.surface_area_m2_override
        elif obj.kind in {"acoustic_panel", "curtain", "diffuser"}:
            # Dominant face area (largest 2D face)
            faces = sorted([dx * dy, dx * dz, dy * dz], reverse=True)
            area = faces[0]
        elif obj.kind in {"carpet"}:
            area = dx * dz
        elif obj.kind in {"bass_trap"}:
            # Exposed hypotenuse / cylindrical front faces
            area = (dx + dz) * dy * 0.85
        elif obj.kind in {"seating", "audience"}:
            # Top + front/back effective exposed area per seating block
            area = (dx * dz) * 1.15
        else:
            # Generic 3D obstacle exposed faces (excluding bottom)
            area = dx * dz + 2.0 * (dx * dy + dz * dy)
        surfaces.append(
            SurfaceElement(
                id=obj.id,
                name=obj.name,
                area_m2=max(0.05, area),
                material=mat,
                scattering=mat.scattering,
                kind="object",
            )
        )

    total_surface_area = sum(s.area_m2 for s in surfaces)
    mfp = (4.0 * volume) / max(0.1, total_surface_area)

    return RoomMetrics(
        floor_area_m2=floor_area,
        ceiling_area_m2=ceiling_area,
        net_wall_area_m2=net_wall_area,
        total_surface_area_m2=total_surface_area,
        volume_m3=volume,
        perimeter_m=perimeter,
        mean_free_path_m=mfp,
        bounding_box_m=(span_x, avg_h, span_z),
        surfaces=surfaces,
        polygon_xy=pts,
        walls=walls,
    )


def wall_normal_inward(wall: WallSegment, polygon: List[Point2D]) -> Tuple[float, float]:
    """Compute unit inward normal (nx, nz) in 2D floor plan coordinates."""
    dx = wall.end.x - wall.start.x
    dz = wall.end.y - wall.start.y
    length = math.hypot(dx, dz) or 1.0
    # Candidate normals
    n1 = (-dz / length, dx / length)
    mx = 0.5 * (wall.start.x + wall.end.x)
    mz = 0.5 * (wall.start.y + wall.end.y)
    # Centroid of polygon
    cx = sum(p.x for p in polygon) / max(1, len(polygon))
    cz = sum(p.y for p in polygon) / max(1, len(polygon))
    if (cx - mx) * n1[0] + (cz - mz) * n1[1] >= 0:
        return n1
    return (-n1[0], -n1[1])
