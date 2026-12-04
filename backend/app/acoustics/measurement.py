"""Real-world room measurement analysis: exponential sweep deconvolution, IR extraction, and RT60 estimation."""

from __future__ import annotations

import math
from typing import Dict, Optional

import numpy as np
from scipy import signal

from ..config import OCTAVE_BANDS_HZ
from .rir import _octave_bandpass_filter, _schroeder_edc_and_rt


def generate_exponential_sweep(fs: int, duration_s: float, f1: float, f2: float) -> np.ndarray:
    """Generate Farina exponential sine sweep (ESS) test signal."""
    n = int(duration_s * fs)
    t = np.arange(n, dtype=np.float64) / float(fs)
    T = duration_s
    w1 = 2.0 * math.pi * f1
    w2 = 2.0 * math.pi * f2
    k = (w1 * T) / math.log(w2 / w1)
    phase = k * (np.exp((t / T) * math.log(w2 / w1)) - 1.0)
    sweep = np.sin(phase)
    # 20 ms raised-cosine fade in/out to avoid speaker clicks
    fade = min(n // 10, int(0.02 * fs))
    if fade > 2:
        win = 0.5 * (1.0 - np.cos(np.pi * np.arange(fade) / fade))
        sweep[:fade] *= win
        sweep[-fade:] *= win[::-1]
    return sweep


def analyze_recorded_sweep(
    recorded: np.ndarray,
    fs: int,
    f1: float = 50.0,
    f2: float = 12000.0,
    sweep_duration_s: float = 3.0,
) -> dict:
    """Deconvolve recorded microphone sweep into an estimated Room Impulse Response and RT60."""
    if len(recorded) < int(0.5 * fs):
        raise ValueError("Recording too short for acoustic sweep deconvolution.")

    # Estimate noise floor from first 150 ms or quietest 10% frames
    rms_all = float(np.sqrt(np.mean(recorded ** 2))) if len(recorded) else 1e-6
    peak_val = float(np.max(np.abs(recorded))) if len(recorded) else 1e-6
    peak_dbfs = round(20.0 * math.log10(max(1e-7, peak_val)), 2)

    frame_len = max(256, int(0.05 * fs))
    n_frames = max(1, len(recorded) // frame_len)
    frame_rms = [
        float(np.sqrt(np.mean(recorded[i * frame_len : (i + 1) * frame_len] ** 2)))
        for i in range(n_frames)
    ]
    noise_rms = min(frame_rms) if frame_rms else rms_all
    noise_floor_dbfs = round(20.0 * math.log10(max(1e-7, noise_rms)), 2)

    # Construct inverse filter for Farina ESS
    sweep = generate_exponential_sweep(fs, sweep_duration_s, f1, f2)
    T = sweep_duration_s
    t = np.arange(len(sweep), dtype=np.float64) / float(fs)
    # Amplitude decay -6 dB/octave = exp(-t * ln(f2/f1) / T)
    inv_env = np.exp(-(t / T) * math.log(f2 / f1))
    inv_filter = sweep[::-1] * inv_env

    # FFT deconvolution
    ir_raw = signal.fftconvolve(recorded, inv_filter, mode="full")
    # Locate main direct impulse peak
    peak_idx = int(np.argmax(np.abs(ir_raw)))
    pre_samples = int(0.005 * fs)
    start_idx = max(0, peak_idx - pre_samples)
    end_idx = min(len(ir_raw), start_idx + int(3.0 * fs))
    ir = ir_raw[start_idx:end_idx]

    ir_peak = float(np.max(np.abs(ir))) if len(ir) else 1.0
    if ir_peak > 1e-9:
        ir = ir / ir_peak

    edc_db, edt, t20, t30 = _schroeder_edc_and_rt(ir, fs)

    # Octave band RT60 estimates
    rt60_by_band: Dict[str, Optional[float]] = {}
    for fc in OCTAVE_BANDS_HZ:
        if fc < f1 or fc > f2 * 0.9:
            rt60_by_band[str(fc)] = None
            continue
        band_ir = _octave_bandpass_filter(ir, fs, float(fc))
        _, _, b_t20, b_t30 = _schroeder_edc_and_rt(band_ir, fs)
        rt60_by_band[str(fc)] = b_t30 or b_t20

    # Frequency response magnitude from IR FFT
    n_fft = min(16384, max(1024, 1 << (len(ir) - 1).bit_length()))
    spec = np.fft.rfft(ir[: min(len(ir), n_fft)], n=n_fft)
    freqs = np.fft.rfftfreq(n_fft, 1.0 / fs)
    mag_db = 20.0 * np.log10(np.maximum(np.abs(spec), 1e-6))
    # Sample 48 log-spaced frequency points between f1 and f2
    log_freqs = np.geomspace(max(20.0, f1), min(fs * 0.45, f2), 48)
    freq_response = []
    for lf in log_freqs:
        mask = (freqs >= lf * 0.89) & (freqs <= lf * 1.12)
        val = float(np.mean(mag_db[mask])) if np.any(mask) else float(mag_db[np.argmin(np.abs(freqs - lf))])
        freq_response.append({"frequency_hz": round(float(lf), 1), "magnitude_db": round(val, 2)})

    # Downsample IR waveform for plotting
    step = max(1, len(ir) // 350)
    waveform = [
        {"time_ms": round((i / float(fs)) * 1000.0, 2), "amplitude": round(float(ir[i]), 5)}
        for i in range(0, len(ir), step)
    ]

    return {
        "classification": "uncalibrated_browser_measurement",
        "disclaimer": (
            "Browser microphone measurements are uncalibrated for absolute SPL and may be affected by "
            "OS automatic gain control (AGC), noise suppression, and microphone/speaker frequency response."
        ),
        "sample_rate": fs,
        "peak_dbfs": peak_dbfs,
        "noise_floor_dbfs": noise_floor_dbfs,
        "estimated_rt60_s": t30 or t20 or edt,
        "edt_s": edt,
        "t20_s": t20,
        "t30_s": t30,
        "rt60_by_band": rt60_by_band,
        "freq_response": freq_response,
        "waveform": waveform,
        "ir_array": ir,
    }
