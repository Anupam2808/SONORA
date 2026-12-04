"""Project CRUD, revision history, audio asset storage, and dry reference sample generator."""

from __future__ import annotations

import math
import uuid
from typing import Optional

import numpy as np
from fastapi import APIRouter, File, HTTPException, Query, Response, UploadFile

from ..acoustics.rir import decode_wav_bytes, encode_wav_bytes
from ..config import ASSETS_DIR, DEFAULT_SAMPLE_RATE
from ..db import (
    delete_project_from_db,
    get_project_from_db,
    get_project_revision,
    list_project_revisions,
    list_projects_from_db,
    save_project_to_db,
)
from ..models.presets import build_preset_project
from ..models.schemas import AudioAssetRef, ProjectDocument

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("")
def list_projects() -> dict:
    projects = list_projects_from_db()
    if not projects:
        # Seed 2 example reference projects on first run
        p1 = build_preset_project("recording_studio", project_id="demo_studio")
        p2 = build_preset_project("church", project_id="demo_church")
        save_project_to_db(p1, note="Initial example project")
        save_project_to_db(p2, note="Initial example project")
        projects = list_projects_from_db()
    return {"projects": projects}


@router.post("")
def save_project(
    project: ProjectDocument,
    note: str = Query(default="Manual save", max_length=200),
) -> ProjectDocument:
    return save_project_to_db(project, note=note)


@router.get("/{project_id}")
def get_project(project_id: str) -> ProjectDocument:
    proj = get_project_from_db(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    return proj


@router.post("/{project_id}/duplicate")
def duplicate_project(project_id: str) -> ProjectDocument:
    proj = get_project_from_db(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    copy_proj = proj.model_copy(deep=True)
    copy_proj.id = f"proj_{uuid.uuid4().hex[:8]}"
    copy_proj.name = f"{proj.name} (Copy)"
    return save_project_to_db(copy_proj, note=f"Duplicated from {proj.name}")


@router.delete("/{project_id}")
def delete_project(project_id: str) -> dict:
    ok = delete_project_from_db(project_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"deleted": True, "id": project_id}


@router.get("/{project_id}/revisions")
def get_revisions(project_id: str) -> dict:
    return {"revisions": list_project_revisions(project_id)}


@router.post("/{project_id}/revisions/{revision_id}/restore")
def restore_revision(project_id: str, revision_id: int) -> ProjectDocument:
    rev = get_project_revision(revision_id)
    if not rev or rev.id != project_id:
        raise HTTPException(status_code=404, detail="Revision not found for project")
    return save_project_to_db(rev, note=f"Restored revision #{revision_id}")


@router.post("/assets/upload")
async def upload_audio_asset(
    file: UploadFile = File(...),
    kind: str = Query(default="source"),
) -> AudioAssetRef:
    raw = await file.read()
    if len(raw) > 30 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio file exceeds 30 MB limit")
    try:
        samples, sr = decode_wav_bytes(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid PCM WAV file: {exc}") from exc

    asset_id = f"aud_{uuid.uuid4().hex[:10]}"
    filename = f"{asset_id}.wav"
    out_path = ASSETS_DIR / filename
    out_path.write_bytes(raw)
    return AudioAssetRef(
        id=asset_id,
        name=file.filename or filename,
        kind=kind if kind in {"source", "recording", "impulse_response"} else "source",  # type: ignore[arg-type]
        filename=filename,
        sample_rate=sr,
        duration_s=round(len(samples) / float(max(1, sr)), 3),
    )


@router.get("/assets/{asset_id}")
def download_audio_asset(asset_id: str) -> Response:
    safe_id = "".join(ch for ch in asset_id if ch.isalnum() or ch in "_-")
    path = ASSETS_DIR / f"{safe_id}.wav"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Audio asset not found")
    return Response(content=path.read_bytes(), media_type="audio/wav")


def synthesize_dry_sample(sample_id: str, fs: int = DEFAULT_SAMPLE_RATE) -> np.ndarray:
    """Synthesize clean anechoic dry test audio samples for room + DSP auditioning."""
    if sample_id == "speech_formants":
        # 3.2s synthetic vowel-consonant speech-like cadence with silences for gate/reverb testing
        dur = 3.2
        t = np.arange(int(dur * fs)) / float(fs)
        y = np.zeros_like(t)
        syllables = [
            (0.15, 0.45, 130.0, 520.0, 1450.0),
            (0.55, 0.85, 145.0, 720.0, 1250.0),
            (1.10, 1.55, 125.0, 440.0, 2100.0),
            (1.90, 2.35, 140.0, 620.0, 1650.0),
            (2.50, 2.95, 118.0, 480.0, 1800.0),
        ]
        for t0, t1, f0, f1, f2 in syllables:
            mask = (t >= t0) & (t <= t1)
            tl = t[mask] - t0
            dur_s = t1 - t0
            env = np.sin(np.pi * tl / dur_s) ** 0.7
            # Glottal pulse train approximation + vocal tract formants
            sig = (
                0.55 * np.sin(2 * np.pi * f0 * tl)
                + 0.35 * np.sin(2 * np.pi * f1 * tl) * np.exp(-3.0 * np.abs(tl - dur_s * 0.4))
                + 0.25 * np.sin(2 * np.pi * f2 * tl)
                + 0.12 * np.sin(2 * np.pi * (f0 * 3.0) * tl)
            )
            y[mask] += sig * env * 0.55
        # Subtle background room hiss (-48 dBFS) so Noise Gate effect is clearly audible!
        rng = np.random.default_rng(7)
        y += rng.standard_normal(len(y)) * 0.004
        return np.clip(y, -0.95, 0.95)

    if sample_id == "speech_sentence":
        # 3.8s multi-phrase spoken cadence with glottal harmonics + fricative bursts
        dur = 3.8
        t = np.arange(int(dur * fs)) / float(fs)
        y = np.zeros_like(t)
        rng = np.random.default_rng(31)
        phrases = [
            (0.10, 0.36, 118.0, 480.0, 1650.0, True),
            (0.40, 0.68, 134.0, 680.0, 1280.0, False),
            (0.76, 1.12, 126.0, 410.0, 1980.0, True),
            (1.38, 1.72, 142.0, 560.0, 1520.0, False),
            (1.80, 2.22, 122.0, 640.0, 1380.0, True),
            (2.55, 3.05, 114.0, 450.0, 1750.0, True),
        ]
        for t0, t1, f0, f1, f2, has_fric in phrases:
            mask = (t >= t0) & (t <= t1)
            tl = t[mask] - t0
            dur_s = t1 - t0
            env = np.sin(np.pi * tl / dur_s) ** 0.65
            glottal = (
                0.50 * np.sin(2 * np.pi * f0 * tl)
                + 0.28 * np.sin(2 * np.pi * 2 * f0 * tl)
                + 0.24 * np.sin(2 * np.pi * f1 * tl)
                + 0.16 * np.sin(2 * np.pi * f2 * tl)
            )
            y[mask] += glottal * env * 0.55
            if has_fric:
                f_idx = int(max(0, (t0 - 0.03) * fs))
                f_len = min(len(y) - f_idx, int(0.035 * fs))
                if f_len > 10:
                    y[f_idx : f_idx + f_len] += rng.standard_normal(f_len) * 0.08 * np.hanning(f_len)
        return np.clip(y, -0.95, 0.95)

    if sample_id == "acoustic_pluck":
        # 2.5s percussive plucked arpeggio (ideal for hearing room decay & early reflections)
        dur = 2.6
        t = np.arange(int(dur * fs)) / float(fs)
        y = np.zeros_like(t)
        notes = [(0.1, 220.0), (0.55, 277.18), (1.0, 329.63), (1.45, 440.0)]
        for t0, f in notes:
            mask = t >= t0
            tl = t[mask] - t0
            env = np.exp(-7.5 * tl) * (1.0 - np.exp(-120.0 * tl))
            sig = (
                0.6 * np.sin(2 * np.pi * f * tl)
                + 0.3 * np.sin(2 * np.pi * 2 * f * tl) * np.exp(-5.0 * tl)
                + 0.18 * np.sin(2 * np.pi * 3 * f * tl) * np.exp(-9.0 * tl)
            )
            y[mask] += sig * env * 0.6
        return np.clip(y, -0.95, 0.95)

    # Default: dry snare/clap transient burst (great for RT60 & flutter echo auditioning)
    dur = 2.2
    t = np.arange(int(dur * fs)) / float(fs)
    y = np.zeros_like(t)
    rng = np.random.default_rng(19)
    for t0 in [0.15, 1.05]:
        idx = int(t0 * fs)
        n_burst = int(0.045 * fs)
        tl = np.arange(n_burst) / float(fs)
        burst = (rng.standard_normal(n_burst) * 0.65 + 0.5 * np.sin(2 * np.pi * 195.0 * tl)) * np.exp(-95.0 * tl)
        y[idx : idx + n_burst] += burst
    return np.clip(y, -0.95, 0.95)


@router.get("/sample-audio/{sample_id}")
def get_sample_audio(sample_id: str) -> Response:
    samples = synthesize_dry_sample(sample_id)
    wav_bytes = encode_wav_bytes(samples, DEFAULT_SAMPLE_RATE)
    return Response(content=wav_bytes, media_type="audio/wav")
