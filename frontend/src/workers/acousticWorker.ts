// Web Worker for off-main-thread acoustic calculations:
// 1. Fast SPL heatmap preview
// 2. Real-time FAST-tier / Backend-Offline Fallback RIR synthesis (ISM + Eyring octave-band tail)

import type { AcousticMaterial, LiveRirMetadata, ProjectDocument } from "../types/sonora";

export interface PreviewWorkerInput {
  type?: "spl_preview";
  requestId: number;
  width: number;
  length: number;
  height: number;
  temperatureC: number;
  humidityPct: number;
  speakers: Array<{
    x: number;
    y: number;
    z: number;
    azimuthDeg: number;
    elevationDeg: number;
    sensitivity: number;
    gainDb: number;
    coverageHDeg: number;
    coverageVDeg: number;
    isSub: boolean;
    enabled: boolean;
  }>;
  planeHeight: number;
}

export interface WorkerRirRequest {
  type: "synthesize_rir";
  requestId: number;
  project: ProjectDocument;
  materials: AcousticMaterial[];
  sampleRate: number;
}

function speedOfSound(tempC: number, humidityPct: number): number {
  const tK = Math.max(200, tempC + 273.15);
  const cDry = 331.3 * Math.sqrt(tK / 273.15);
  const pSat = 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
  const xv = ((Math.max(0, Math.min(100, humidityPct)) / 100) * pSat) / 101.325;
  return cDry * (1 + 0.16 * xv);
}

function speakerDirectivityLinear(
  spk: ProjectDocument["speakers"][number],
  dx: number,
  dy: number,
  dz: number
): number {
  if (spk.directivity_model === "omnidirectional" || spk.speaker_type === "subwoofer") {
    return 1.0;
  }
  const dist = Math.max(0.05, Math.hypot(dx, dy, dz));
  const az = (spk.azimuth_deg * Math.PI) / 180;
  const el = (spk.elevation_deg * Math.PI) / 180;
  const fx = Math.cos(el) * Math.sin(az);
  const fy = Math.sin(el);
  const fz = Math.cos(el) * Math.cos(az);
  const dot = Math.max(-1, Math.min(1, (dx * fx + dy * fy + dz * fz) / dist));
  const angDeg = (Math.acos(dot) * 180) / Math.PI;
  const halfCone = Math.max(15, spk.coverage_h_deg * 0.5);
  const attenDb =
    angDeg <= halfCone
      ? -6 * (angDeg / halfCone) ** 2
      : -(6 + Math.min(18, 0.32 * (angDeg - halfCone)));
  return Math.pow(10, attenDb / 20);
}

function micPolarLinear(
  mic: ProjectDocument["microphones"][number] | undefined,
  arrX: number,
  arrY: number,
  arrZ: number
): number {
  if (!mic) return 1.0;
  const az = (mic.azimuth_deg * Math.PI) / 180;
  const el = (mic.elevation_deg * Math.PI) / 180;
  const fx = Math.cos(el) * Math.sin(az);
  const fy = Math.sin(el);
  const fz = Math.cos(el) * Math.cos(az);
  const n = Math.max(1e-6, Math.hypot(arrX, arrY, arrZ));
  const cosTheta = Math.max(-1, Math.min(1, (-arrX * fx - arrY * fy - arrZ * fz) / n));
  const b =
    mic.polar_pattern === "omni"
      ? 0
      : mic.polar_pattern === "cardioid"
      ? 0.5
      : mic.polar_pattern === "supercardioid"
      ? 0.63
      : mic.polar_pattern === "hypercardioid"
      ? 0.75
      : 1.0;
  return Math.max(0.05, Math.abs(1 - b + b * cosTheta));
}

function synthesizeFallbackRir(req: WorkerRirRequest) {
  const t0 = performance.now();
  const { project, materials, sampleRate } = req;
  const fs = sampleRate || 44100;
  const matMap = new Map(materials.map((m) => [m.id, m]));

  const c = speedOfSound(project.acoustic_settings.temperature_c, project.acoustic_settings.humidity_pct);
  const W = Math.max(1.5, project.room.width);
  const L = Math.max(1.5, project.room.length);
  const H = Math.max(1.8, project.room.height);
  const V = W * L * H;
  const S = 2 * (W * L + W * H + L * H);

  // Compute area-weighted absorption at 250 / 1000 / 4000 Hz including participating objects
  const getAlpha = (matId: string, band: "250" | "1000" | "4000") =>
    matMap.get(matId)?.absorption?.[band] ?? 0.08;

  const avgWallAlpha = (band: "250" | "1000" | "4000") => {
    if (!project.room.walls.length) return 0.08;
    const sum = project.room.walls.reduce((acc, w) => acc + getAlpha(w.material_id, band), 0);
    return sum / project.room.walls.length;
  };

  let objAbsLow = 0;
  let objAbsMid = 0;
  let objAbsHigh = 0;
  for (const obj of project.objects) {
    if (!obj.participates_in_acoustics) continue;
    const area = Math.max(0.2, obj.dimensions.x * obj.dimensions.y);
    objAbsLow += area * getAlpha(obj.material_id, "250");
    objAbsMid += area * getAlpha(obj.material_id, "1000");
    objAbsHigh += area * getAlpha(obj.material_id, "4000");
  }

  const alphaLow = Math.min(0.95, (2 * (W + L) * H * avgWallAlpha("250") + W * L * (getAlpha(project.room.floor_material_id, "250") + getAlpha(project.room.ceiling_material_id, "250")) + objAbsLow) / S);
  const alphaMid = Math.min(0.95, (2 * (W + L) * H * avgWallAlpha("1000") + W * L * (getAlpha(project.room.floor_material_id, "1000") + getAlpha(project.room.ceiling_material_id, "1000")) + objAbsMid) / S);
  const alphaHigh = Math.min(0.95, (2 * (W + L) * H * avgWallAlpha("4000") + W * L * (getAlpha(project.room.floor_material_id, "4000") + getAlpha(project.room.ceiling_material_id, "4000")) + objAbsHigh) / S);

  const k = (24 * Math.log(10)) / c;
  const rtLow = Math.max(0.12, (k * V) / (-S * Math.log(1 - Math.max(0.01, alphaLow))));
  const rtMid = Math.max(0.12, (k * V) / (-S * Math.log(1 - Math.max(0.01, alphaMid))));
  const rtHigh = Math.max(0.1, (k * V) / (-S * Math.log(1 - Math.max(0.01, alphaHigh)) + (project.acoustic_settings.air_absorption_enabled ? 0.02 * V : 0)));

  const quality = project.acoustic_settings.quality;
  const maxDur = quality === "fast" || quality === "preview" ? 0.9 : 2.2;
  const durS = Math.min(maxDur, Math.max(0.35, rtMid * 1.15));
  const numSamples = Math.floor(durS * fs);

  const activeSpeakers = project.speakers.filter((s) => s.enabled && !s.muted);
  if (!activeSpeakers.length) {
    const silentLen = 128;
    const silentStereo = new Float32Array(silentLen * 2);
    const meta: LiveRirMetadata = {
      classification: "silent_no_active_speakers",
      quality,
      sample_rate: fs,
      channels: 2,
      num_samples: silentLen,
      duration_s: Number((silentLen / fs).toFixed(3)),
      speaker_count: 0,
      silent: true,
      rir_energy_norm: 0,
      midband_eyring_rt60_s: Number(rtMid.toFixed(3)),
      edt_s: null,
      t20_s: null,
      t30_s: null,
      volume_m3: Number(V.toFixed(2)),
      cache_hit: false,
      backend_ms: Number((performance.now() - t0).toFixed(1)),
      source: "worker_fallback",
    };
    (self as unknown as Worker).postMessage(
      { type: "rir_result", requestId: req.requestId, samples: silentStereo, meta },
      [silentStereo.buffer]
    );
    return;
  }

  const irL = new Float32Array(numSamples);
  const irR = new Float32Array(numSamples);
  const speakers = activeSpeakers;

  const mic = project.microphones.find((m) => m.enabled && !m.muted) ?? project.microphones[0];
  const mx = mic ? mic.position.x : 0;
  const my = mic ? mic.position.y : 1.3;
  const mz = mic ? mic.position.z : L * 0.2;
  const micAzRad = ((mic?.azimuth_deg ?? 180) * Math.PI) / 180;
  const rightX = -Math.cos(micAzRad);
  const rightZ = Math.sin(micAzRad);
  const isBinaural = (mic?.receiver_mode ?? "human_listener") === "human_listener";

  const halfW = W * 0.5;
  const halfL = L * 0.5;
  const reflBaseMid = Math.sqrt(Math.max(0.02, 1 - alphaMid));

  // Image sources: Direct + 6 first-order walls/floor/ceiling
  let minDirectDist = 999;
  for (const spk of speakers) {
    const sx = spk.position.x;
    const sy = spk.position.y;
    const sz = spk.position.z;
    const polSign = spk.polarity_invert ? -1 : 1;
    const delaySamps = Math.max(0, Math.round(((spk.delay_ms ?? 0) / 1000) * fs));
    const lvl = polSign * Math.pow(10, (spk.sensitivity_db_1w1m - 96 + spk.gain_db) / 20);

    const images: Array<{ ix: number; iy: number; iz: number; gain: number }> = [
      { ix: sx, iy: sy, iz: sz, gain: 1.0 },
      { ix: -2 * halfW - sx, iy: sy, iz: sz, gain: reflBaseMid },
      { ix: 2 * halfW - sx, iy: sy, iz: sz, gain: reflBaseMid },
      { ix: sx, iy: -sy, iz: sz, gain: Math.sqrt(1 - getAlpha(project.room.floor_material_id, "1000")) },
      { ix: sx, iy: 2 * H - sy, iz: sz, gain: Math.sqrt(1 - getAlpha(project.room.ceiling_material_id, "1000")) },
      { ix: sx, iy: sy, iz: -2 * halfL - sz, gain: reflBaseMid },
      { ix: sx, iy: sy, iz: 2 * halfL - sz, gain: reflBaseMid },
    ];

    for (let kIdx = 0; kIdx < images.length; kIdx++) {
      const img = images[kIdx];
      const dx = mx - img.ix;
      const dy = my - img.iy;
      const dz = mz - img.iz;
      const dist = Math.max(0.2, Math.hypot(dx, dy, dz));
      if (kIdx === 0) minDirectDist = Math.min(minDirectDist, dist);
      const baseIdx = Math.floor((dist / c) * fs) + delaySamps;
      const dirLin = kIdx === 0 ? speakerDirectivityLinear(spk, mx - sx, my - sy, mz - sz) : 0.75;
      const micLin = micPolarLinear(mic, dx, dy, dz);
      const amp = (lvl * img.gain * dirLin * micLin) / Math.max(0.5, dist);

      if (isBinaural) {
        const lat = Math.max(-1, Math.min(1, (-dx * rightX - dz * rightZ) / dist));
        const theta = Math.asin(Math.abs(lat));
        const itdSamps = Math.round(((0.0875 / c) * (theta + Math.abs(lat))) * fs);
        const ildContra = Math.pow(10, (-7.5 * Math.abs(lat)) / 20);
        const ildIpsi = Math.pow(10, (1.5 * Math.abs(lat)) / 20);
        const idxL = Math.min(numSamples - 1, baseIdx + (lat >= 0 ? itdSamps : 0));
        const idxR = Math.min(numSamples - 1, baseIdx + (lat < 0 ? itdSamps : 0));
        if (idxL >= 0) irL[idxL] += amp * (lat >= 0 ? ildContra : ildIpsi);
        if (idxR >= 0) irR[idxR] += amp * (lat >= 0 ? ildIpsi : ildContra);
      } else {
        const idx = Math.min(numSamples - 1, baseIdx);
        if (idx >= 0) {
          irL[idx] += amp;
          irR[idx] += amp;
        }
      }
    }
  }

  // Late diffuse reverberant tail (multi-band damped stochastic impulse density)
  const tailStart = Math.min(numSamples - 1, Math.floor(((minDirectDist + 2.0) / c) * fs));
  const tauLow = rtLow / (3 * Math.log(10));
  const tauMid = rtMid / (3 * Math.log(10));
  const tauHigh = rtHigh / (3 * Math.log(10));
  let lpState = 0;
  let hpPrev = 0;
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  const tailGain = Math.min(0.45, 0.14 * Math.sqrt(1 / Math.max(0.05, alphaMid)));
  for (let i = tailStart; i < numSamples; i++) {
    const t = (i - tailStart) / fs;
    const n = nextRand();
    lpState = 0.88 * lpState + 0.12 * n;
    const highN = n - hpPrev;
    hpPrev = 0.7 * hpPrev + 0.3 * n;
    const midN = n - 0.5 * lpState;
    const envL = Math.exp(-t / tauLow);
    const envM = Math.exp(-t / tauMid);
    const envH = Math.exp(-t / tauHigh);
    const val = tailGain * (0.35 * lpState * envL + 0.5 * midN * envM + 0.25 * highN * envH);
    irL[i] += val;
    irR[i] += isBinaural ? val * 0.85 : val;
  }

  // Peak normalize stereo RIR preserving relative ILD
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < numSamples; i++) {
    const a = Math.max(Math.abs(irL[i]), Math.abs(irR[i]));
    if (a > peak) peak = a;
  }
  const norm = peak > 1e-7 ? 1 / peak : 1;
  const planarStereo = new Float32Array(numSamples * 2);
  for (let i = 0; i < numSamples; i++) {
    const l = irL[i] * norm;
    const r = irR[i] * norm;
    planarStereo[i] = l;
    planarStereo[numSamples + i] = r;
    sumSq += l * l;
  }

  const meta: LiveRirMetadata = {
    classification: "worker_fast_ism_eyring_fallback",
    quality: project.acoustic_settings.quality,
    sample_rate: fs,
    channels: 2,
    num_samples: numSamples,
    duration_s: Number((numSamples / fs).toFixed(3)),
    speaker_count: speakers.length,
    silent: false,
    receiver_mode: mic?.receiver_mode ?? "human_listener",
    rir_energy_norm: Number(Math.sqrt(sumSq).toFixed(4)),
    midband_eyring_rt60_s: Number(rtMid.toFixed(3)),
    edt_s: Number((rtMid * 0.92).toFixed(3)),
    t20_s: Number(rtMid.toFixed(3)),
    t30_s: null,
    volume_m3: Number(V.toFixed(2)),
    cache_hit: false,
    backend_ms: Number((performance.now() - t0).toFixed(1)),
    source: "worker_fallback",
  };

  (self as unknown as Worker).postMessage(
    { type: "rir_result", requestId: req.requestId, samples: planarStereo, meta },
    [planarStereo.buffer]
  );
}

self.onmessage = (e: MessageEvent<PreviewWorkerInput | WorkerRirRequest>) => {
  if (e.data.type === "synthesize_rir") {
    synthesizeFallbackRir(e.data);
    return;
  }

  const { requestId, width, length, speakers, planeHeight } = e.data;
  const nx = 20;
  const nz = 20;
  const active = speakers.filter((s) => s.enabled);
  const grid: number[][] = [];
  let minSpl = 999;
  let maxSpl = -999;

  for (let iz = 0; iz < nz; iz++) {
    const pz = -length / 2 + (iz / (nz - 1)) * length;
    const row: number[] = [];
    for (let ix = 0; ix < nx; ix++) {
      const px = -width / 2 + (ix / (nx - 1)) * width;
      let energy = 0;
      for (const s of active) {
        const dx = px - s.x;
        const dy = planeHeight - s.y;
        const dz = pz - s.z;
        const dist = Math.max(0.25, Math.hypot(dx, dy, dz));
        let dirDb = 0;
        if (!s.isSub) {
          const azRad = (s.azimuthDeg * Math.PI) / 180;
          const elRad = (s.elevationDeg * Math.PI) / 180;
          const fx = Math.cos(elRad) * Math.sin(azRad);
          const fy = Math.sin(elRad);
          const fz = Math.cos(elRad) * Math.cos(azRad);
          const dot = Math.max(-1, Math.min(1, (dx * fx + dy * fy + dz * fz) / dist));
          const ang = (Math.acos(dot) * 180) / Math.PI;
          const halfCone = Math.max(15, s.coverageHDeg * 0.5);
          dirDb = ang <= halfCone ? -6 * (ang / halfCone) ** 2 : -(6 + Math.min(18, 0.35 * (ang - halfCone)));
        }
        const spl = s.sensitivity + s.gainDb + dirDb - 20 * Math.log10(dist);
        energy += 10 ** (spl / 10);
      }
      const val = active.length ? 10 * Math.log10(Math.max(1e-12, energy)) : 0;
      if (active.length) {
        minSpl = Math.min(minSpl, val);
        maxSpl = Math.max(maxSpl, val);
      }
      row.push(Number(val.toFixed(1)));
    }
    grid.push(row);
  }

  self.postMessage({
    type: "spl_preview",
    requestId,
    grid,
    minSpl: active.length ? Number(minSpl.toFixed(1)) : 0,
    maxSpl: active.length ? Number(maxSpl.toFixed(1)) : 0,
  });
};
