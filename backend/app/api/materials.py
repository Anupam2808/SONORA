"""Material database and custom material API."""

from __future__ import annotations

from fastapi import APIRouter

from ..db import list_custom_materials, save_custom_material
from ..models.presets import DEFAULT_MATERIALS
from ..models.schemas import AcousticMaterial

router = APIRouter(prefix="/api/materials", tags=["materials"])


@router.get("")
def get_materials() -> dict:
    custom = list_custom_materials()
    merged = {m.id: m for m in DEFAULT_MATERIALS}
    for cm in custom:
        merged[cm.id] = cm
    return {"materials": list(merged.values())}


@router.post("")
def upsert_custom_material(material: AcousticMaterial) -> AcousticMaterial:
    return save_custom_material(material)
