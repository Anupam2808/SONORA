"""Room preset catalog API."""

from __future__ import annotations

from fastapi import APIRouter

from ..models.presets import PRESET_CATALOG, build_preset_project
from ..models.schemas import ProjectDocument

router = APIRouter(prefix="/api/presets", tags=["presets"])


@router.get("")
def list_presets() -> dict:
    return {"presets": PRESET_CATALOG}


@router.post("/{preset_id}")
def instantiate_preset(preset_id: str) -> ProjectDocument:
    return build_preset_project(preset_id)
