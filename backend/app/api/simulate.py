"""Acoustic simulation, RIR WAV export, convolution, room generation, optimization, and measurement API."""

from __future__ import annotations

from collections import OrderedDict
import hashlib
import json
import time
from typing import Optional

import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile

from ..acoustics.generator import generate_room_from_prompt, optimize_room_acoustics
from ..acoustics.geometry import analyze_room_geometry
from ..acoustics.measurement import analyze_recorded_sweep
from ..acoustics.modes import compute_room_modes
from ..acoustics.propagation import (
    compute_feedback_risk,
    compute_reflection_analysis,
    compute_spl_map,
)
from ..acoustics.reverberation import compute_reverberation
from ..acoustics.rir import convolve_audio_with_rir, decode_wav_bytes, encode_wav_bytes, generate_room_impulse_response
from ..config import DEFAULT_SAMPLE_RATE
from ..db import list_custom_materials
from ..models.schemas import OptimizeRequest, ProjectDocument, RoomGenerateRequest, SimulationRequest
from .projects import synthesize_dry_sample

router = APIRouter(prefix="/api/simulate", tags=["simulation"])

# LRU cache for rapid live RIR auditioning updates (keyed by acoustic geometry/materials/equipment/quality hash)
_LIVE_RIR_CACHE: "OrderedDict[str, tuple[bytes, dict]]" = OrderedDict()
_LIVE_RIR_CACHE_MAX = 48


def _acoustic_fingerprint(req: SimulationRequest, custom_mats: dict) -> str:
    payload = {
        "room": req.project.room.model_dump(by_alias=True),
        "objects": [o.model_dump() for o in req.project.objects if o.participates_in_acoustics],
        "speakers": [s.model_dump() for s in req.project.speakers if s.enabled],
        "microphones": [m.model_dump() for m in req.project.microphones if m.enabled],
        "settings": req.project.acoustic_settings.model_dump(),
        "speaker_id": req.selected_speaker_id,
        "mic_id": req.selected_microphone_id,
        "custom_mats": {k: v.model_dump(by_alias=True) for k, v in custom_mats.items()},
    }
    raw = json.dumps(payload, sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _custom_mat_map() -> dict:
    return {m.id: m for m in list_custom_materials()}


@router.post("/full")
def run_full_simulation(req: SimulationRequest) -> dict:
    t0 = time.perf_counter()
    c_mats = _custom_mat_map()
    metrics = analyze_room_geometry(req.project, c_mats)
    reverb = compute_reverberation(req.project, metrics, c_mats)

    modes = (
        compute_room_modes(req.project, metrics)
        if req.include_modes
        else None
    )
    reflections = (
        compute_reflection_analysis(
            req.project,
            metrics,
            c_mats,
            speaker_id=req.selected_speaker_id,
            mic_id=req.selected_microphone_id,
            freq_hz=req.frequency_hz,
        )
        if req.include_reflections
        else None
    )
    spl_map = (
        compute_spl_map(
            req.project,
            metrics,
            c_mats,
            freq_hz=req.frequency_hz,
        )
        if req.include_spl_map
        else None
    )
    feedback = compute_feedback_risk(req.project, metrics, c_mats)
    rir = (
        generate_room_impulse_response(
            req.project,
            metrics,
            c_mats,
            speaker_id=req.selected_speaker_id,
            mic_id=req.selected_microphone_id,
            return_waveform_array=False,
        )
        if req.include_rir
        else None
    )

    # Multi-position listener comparison metrics (Module 9)
    listener_positions = []
    for mc in req.project.microphones:
        refl_mc = compute_reflection_analysis(
            req.project,
            metrics,
            c_mats,
            speaker_id=req.selected_speaker_id,
            mic_id=mc.id,
            freq_hz=req.frequency_hz,
        )
        direct_path = next((p for p in refl_mc.get("paths", []) if p.get("order") == 0), None)
        listener_positions.append(
            {
                "id": mc.id,
                "name": mc.name,
                "receiver_mode": mc.receiver_mode,
                "polar_pattern": mc.polar_pattern,
                "position": mc.position.model_dump(),
                "direct_delay_ms": refl_mc.get("direct_delay_ms"),
                "direct_spl_db": direct_path.get("received_db") if direct_path else None,
                "early_reflection_count": refl_mc.get("early_reflection_count", 0),
                "discrete_echo_count": len(refl_mc.get("discrete_echo_candidates", [])),
            }
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    return {
        "computed_in_ms": elapsed_ms,
        "quality": req.project.acoustic_settings.quality,
        "geometry": {
            "floor_area_m2": round(metrics.floor_area_m2, 2),
            "ceiling_area_m2": round(metrics.ceiling_area_m2, 2),
            "net_wall_area_m2": round(metrics.net_wall_area_m2, 2),
            "total_surface_area_m2": round(metrics.total_surface_area_m2, 2),
            "volume_m3": round(metrics.volume_m3, 2),
            "perimeter_m": round(metrics.perimeter_m, 2),
            "mean_free_path_m": round(metrics.mean_free_path_m, 2),
            "bounding_box_m": [round(x, 2) for x in metrics.bounding_box_m],
        },
        "reverberation": reverb,
        "modes": modes,
        "reflections": reflections,
        "spl_map": spl_map,
        "feedback_risk": feedback,
        "listener_positions": listener_positions,
        "rir": rir,
    }


@router.post("/rir/wav")
def export_rir_wav(req: SimulationRequest) -> Response:
    c_mats = _custom_mat_map()
    metrics = analyze_room_geometry(req.project, c_mats)
    rir_res = generate_room_impulse_response(
        req.project,
        metrics,
        c_mats,
        speaker_id=req.selected_speaker_id,
        mic_id=req.selected_microphone_id,
        return_waveform_array=True,
    )
    wav_bytes = encode_wav_bytes(rir_res["rir_array"], rir_res["sample_rate"])
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={"Content-Disposition": f'attachment; filename="{req.project.id}_rir.wav"'},
    )


@router.post("/rir/live")
def live_audition_rir(req: SimulationRequest) -> Response:
    """Fast cached RIR endpoint for real-time live acoustic auditioning.

    Returns 32-bit float PCM mono samples in the response body (for zero-copy AudioWorklet loading)
    and acoustic metadata in the X-Sonora-Rir-Meta header.
    """
    t0 = time.perf_counter()
    c_mats = _custom_mat_map()
    fp = _acoustic_fingerprint(req, c_mats)

    cached = _LIVE_RIR_CACHE.get(fp)
    if cached is not None:
        _LIVE_RIR_CACHE.move_to_end(fp)
        pcm_bytes, meta = cached
        meta_copy = {**meta, "cache_hit": True, "backend_ms": round((time.perf_counter() - t0) * 1000.0, 1)}
        return Response(
            content=pcm_bytes,
            media_type="application/octet-stream",
            headers={
                "X-Sonora-Rir-Meta": json.dumps(meta_copy),
                "Access-Control-Expose-Headers": "X-Sonora-Rir-Meta",
            },
        )

    metrics = analyze_room_geometry(req.project, c_mats)
    rir_res = generate_room_impulse_response(
        req.project,
        metrics,
        c_mats,
        speaker_id=req.selected_speaker_id or "all",
        mic_id=req.selected_microphone_id,
        return_waveform_array=True,
    )
    rir_stereo = rir_res.get("rir_stereo")
    if rir_stereo is not None and rir_stereo.shape[0] == 2:
        # Planar stereo float32: [ch0 (N samples), ch1 (N samples)]
        arr_f32 = np.concatenate([rir_stereo[0], rir_stereo[1]]).astype("<f4", copy=False)
        channels = 2
    else:
        arr_f32 = rir_res["rir_array"].astype("<f4", copy=False)
        channels = 1
    pcm_bytes = arr_f32.tobytes()
    meta = {
        "classification": rir_res["classification"],
        "quality": rir_res["quality"],
        "sample_rate": rir_res["sample_rate"],
        "channels": channels,
        "num_samples": rir_res["num_samples"],
        "duration_s": rir_res["duration_s"],
        "speaker_count": rir_res["speaker_count"],
        "silent": rir_res.get("silent", False),
        "receiver_mode": rir_res.get("receiver_mode", "human_listener"),
        "binaural_telemetry": rir_res.get("binaural_telemetry"),
        "rir_energy_norm": rir_res["rir_energy_norm"],
        "midband_eyring_rt60_s": rir_res["midband_eyring_rt60_s"],
        "edt_s": rir_res["edt_s"],
        "t20_s": rir_res["t20_s"],
        "t30_s": rir_res["t30_s"],
        "volume_m3": round(metrics.volume_m3, 2),
        "cache_hit": False,
        "backend_ms": round((time.perf_counter() - t0) * 1000.0, 1),
    }
    _LIVE_RIR_CACHE[fp] = (pcm_bytes, meta)
    if len(_LIVE_RIR_CACHE) > _LIVE_RIR_CACHE_MAX:
        _LIVE_RIR_CACHE.popitem(last=False)

    return Response(
        content=pcm_bytes,
        media_type="application/octet-stream",
        headers={
            "X-Sonora-Rir-Meta": json.dumps(meta),
            "Access-Control-Expose-Headers": "X-Sonora-Rir-Meta",
        },
    )


@router.post("/convolve")
async def convolve_with_room(
    project_json: str = Form(...),
    sample_id: Optional[str] = Form(default=None),
    speaker_id: Optional[str] = Form(default=None),
    mic_id: Optional[str] = Form(default=None),
    wet_mix: float = Form(default=1.0),
    file: Optional[UploadFile] = File(default=None),
) -> Response:
    try:
        project = ProjectDocument.model_validate_json(project_json)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid project payload: {exc}") from exc

    if file is not None:
        raw = await file.read()
        try:
            audio, audio_sr = decode_wav_bytes(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid WAV upload: {exc}") from exc
    elif sample_id:
        audio_sr = DEFAULT_SAMPLE_RATE
        audio = synthesize_dry_sample(sample_id, audio_sr)
    else:
        raise HTTPException(status_code=400, detail="Provide either a WAV file or sample_id")

    c_mats = _custom_mat_map()
    metrics = analyze_room_geometry(project, c_mats)
    rir_res = generate_room_impulse_response(
        project,
        metrics,
        c_mats,
        speaker_id=speaker_id,
        mic_id=mic_id,
        return_waveform_array=True,
    )
    out, out_sr = convolve_audio_with_rir(
        audio,
        audio_sr,
        rir_res["rir_array"],
        rir_res["sample_rate"],
        wet_mix=max(0.0, min(1.0, wet_mix)),
    )
    wav_bytes = encode_wav_bytes(out, out_sr)
    return Response(content=wav_bytes, media_type="audio/wav")


@router.post("/generate-room")
def api_generate_room(req: RoomGenerateRequest) -> dict:
    return generate_room_from_prompt(req.prompt, req.units)


@router.post("/optimize")
def api_optimize_room(req: OptimizeRequest) -> dict:
    return optimize_room_acoustics(req)


@router.post("/measure/analyze")
async def api_analyze_measurement(
    file: UploadFile = File(...),
    sweep_start_hz: float = Form(default=50.0),
    sweep_end_hz: float = Form(default=12000.0),
    sweep_duration_s: float = Form(default=3.0),
) -> dict:
    raw = await file.read()
    try:
        recorded, fs = decode_wav_bytes(raw)
        res = analyze_recorded_sweep(
            recorded,
            fs,
            f1=sweep_start_hz,
            f2=sweep_end_hz,
            sweep_duration_s=sweep_duration_s,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Measurement analysis failed: {exc}") from exc

    # Return JSON (omit raw numpy array; client can request IR download separately if needed)
    res.pop("ir_array", None)
    return res
