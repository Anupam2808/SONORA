import type {
  AcousticMaterial,
  LiveRirMetadata,
  ProjectDocument,
  SimulationResult,
  UnitSystem,
} from "../types/sonora";

const API_BASE = "/api";

let simAbortController: AbortController | null = null;
let liveRirAbortController: AbortController | null = null;

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${url}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

export const sonoraApi = {
  health: () => jsonFetch<{ status: string }>("/health"),

  listPresets: () =>
    jsonFetch<{ presets: Array<{ id: string; name: string; summary: string }> }>("/presets"),

  instantiatePreset: (presetId: string) =>
    jsonFetch<ProjectDocument>(`/presets/${encodeURIComponent(presetId)}`, { method: "POST" }),

  listMaterials: () => jsonFetch<{ materials: AcousticMaterial[] }>("/materials"),

  upsertMaterial: (mat: AcousticMaterial) =>
    jsonFetch<AcousticMaterial>("/materials", { method: "POST", body: JSON.stringify(mat) }),

  listProjects: () =>
    jsonFetch<{
      projects: Array<{
        id: string;
        name: string;
        preset_id?: string | null;
        schema_version: string;
        created_at: string;
        updated_at: string;
      }>;
    }>("/projects"),

  getProject: (id: string) => jsonFetch<ProjectDocument>(`/projects/${encodeURIComponent(id)}`),

  saveProject: (project: ProjectDocument, note = "Manual save") =>
    jsonFetch<ProjectDocument>(`/projects?note=${encodeURIComponent(note)}`, {
      method: "POST",
      body: JSON.stringify(project),
    }),

  duplicateProject: (id: string) =>
    jsonFetch<ProjectDocument>(`/projects/${encodeURIComponent(id)}/duplicate`, { method: "POST" }),

  deleteProject: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listRevisions: (id: string) =>
    jsonFetch<{ revisions: Array<{ id: number; project_id: string; note: string; created_at: string }> }>(
      `/projects/${encodeURIComponent(id)}/revisions`
    ),

  restoreRevision: (projectId: string, revisionId: number) =>
    jsonFetch<ProjectDocument>(`/projects/${encodeURIComponent(projectId)}/revisions/${revisionId}/restore`, {
      method: "POST",
    }),

  cancelSimulation: () => {
    if (simAbortController) {
      simAbortController.abort();
      simAbortController = null;
    }
  },

  runFullSimulation: async (params: {
    project: ProjectDocument;
    selected_speaker_id?: string;
    selected_microphone_id?: string;
    frequency_hz?: number;
  }): Promise<SimulationResult> => {
    if (simAbortController) {
      simAbortController.abort();
    }
    simAbortController = new AbortController();
    return jsonFetch<SimulationResult>("/simulate/full", {
      method: "POST",
      signal: simAbortController.signal,
      body: JSON.stringify({
        project: params.project,
        include_spl_map: true,
        include_modes: true,
        include_reflections: true,
        include_rir: true,
        selected_speaker_id: params.selected_speaker_id ?? null,
        selected_microphone_id: params.selected_microphone_id ?? null,
        frequency_hz: params.frequency_hz ?? 1000,
      }),
    });
  },

  downloadRirWav: async (project: ProjectDocument, speakerId?: string, micId?: string): Promise<Blob> => {
    const res = await fetch(`${API_BASE}/simulate/rir/wav`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project,
        selected_speaker_id: speakerId ?? null,
        selected_microphone_id: micId ?? null,
      }),
    });
    if (!res.ok) throw new Error(`RIR WAV export failed (${res.status})`);
    return res.blob();
  },

  fetchLiveRir: async (params: {
    project: ProjectDocument;
    selected_speaker_id?: string | null;
    selected_microphone_id?: string | null;
  }): Promise<{ samples: Float32Array; meta: LiveRirMetadata }> => {
    if (liveRirAbortController) {
      liveRirAbortController.abort();
    }
    liveRirAbortController = new AbortController();
    const res = await fetch(`${API_BASE}/simulate/rir/live`, {
      method: "POST",
      signal: liveRirAbortController.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project: params.project,
        include_spl_map: false,
        include_modes: false,
        include_reflections: false,
        include_rir: true,
        selected_speaker_id: params.selected_speaker_id ?? "all",
        selected_microphone_id: params.selected_microphone_id ?? null,
      }),
    });
    if (!res.ok) {
      throw new Error(`Live RIR fetch failed (${res.status})`);
    }
    const metaHeader = res.headers.get("X-Sonora-Rir-Meta");
    const rawMeta = metaHeader ? JSON.parse(metaHeader) : {};
    const buf = await res.arrayBuffer();
    const samples = new Float32Array(buf);
    const meta: LiveRirMetadata = {
      classification: rawMeta.classification ?? "pyroomacoustics_ism_raytracing_rir",
      quality: rawMeta.quality ?? params.project.acoustic_settings.quality,
      sample_rate: rawMeta.sample_rate ?? 44100,
      channels: rawMeta.channels ?? 1,
      num_samples: rawMeta.num_samples ?? samples.length,
      duration_s: rawMeta.duration_s ?? Number((samples.length / 44100).toFixed(3)),
      speaker_count: rawMeta.speaker_count ?? 1,
      silent: Boolean(rawMeta.silent),
      receiver_mode: rawMeta.receiver_mode ?? "human_listener",
      rir_energy_norm: rawMeta.rir_energy_norm ?? 1.0,
      midband_eyring_rt60_s: rawMeta.midband_eyring_rt60_s ?? 0.5,
      edt_s: rawMeta.edt_s ?? null,
      t20_s: rawMeta.t20_s ?? null,
      t30_s: rawMeta.t30_s ?? null,
      volume_m3: rawMeta.volume_m3 ?? 100,
      cache_hit: Boolean(rawMeta.cache_hit),
      backend_ms: Number(rawMeta.backend_ms ?? 0),
      source: "python_backend",
    };
    return { samples, meta };
  },

  convolveAudio: async (opts: {
    project: ProjectDocument;
    file?: File | Blob;
    sampleId?: string;
    speakerId?: string;
    micId?: string;
    wetMix?: number;
  }): Promise<ArrayBuffer> => {
    const fd = new FormData();
    fd.append("project_json", JSON.stringify(opts.project));
    if (opts.sampleId) fd.append("sample_id", opts.sampleId);
    if (opts.speakerId) fd.append("speaker_id", opts.speakerId);
    if (opts.micId) fd.append("mic_id", opts.micId);
    fd.append("wet_mix", String(opts.wetMix ?? 1.0));
    if (opts.file) fd.append("file", opts.file, "input.wav");

    const res = await fetch(`${API_BASE}/simulate/convolve`, {
      method: "POST",
      body: fd,
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => res.statusText);
      throw new Error(`Convolution failed: ${msg}`);
    }
    return res.arrayBuffer();
  },

  fetchSampleAudio: async (sampleId: string): Promise<ArrayBuffer> => {
    const res = await fetch(`${API_BASE}/projects/sample-audio/${encodeURIComponent(sampleId)}`);
    if (!res.ok) throw new Error(`Failed to fetch sample ${sampleId}`);
    return res.arrayBuffer();
  },

  generateRoomFromPrompt: (prompt: string, units?: UnitSystem) =>
    jsonFetch<{
      project: ProjectDocument;
      summary: {
        parsed_dimensions_m: { width: number; length: number; height: number };
        materials_selected: { walls: string; floor: string; ceiling: string };
        volume_m3: number;
        total_surface_area_m2: number;
        predicted_midband_eyring_rt60_s: number;
        target_rt60_s: number;
        identified_problems: string[];
      };
    }>("/simulate/generate-room", {
      method: "POST",
      body: JSON.stringify({ prompt, units: units ?? null }),
    }),

  optimizeRoom: (payload: {
    project: ProjectDocument;
    objective: "clear_speech" | "music_warmth" | "studio_control" | "home_cinema";
    target_rt60_s?: number | null;
    budget_tier: "low" | "medium" | "high";
    listener_count: number;
    allow_dimension_tuning: boolean;
  }) =>
    jsonFetch<{
      objective_definition: {
        objective: string;
        target_rt60_s: number;
        budget_tier: string;
        listener_count: number;
        formula: string;
        note: string;
      };
      baseline: {
        midband_eyring_rt60_s: number;
        rt60_125hz_s: number;
        spl_uniformity_span_db: number;
        peak_feedback_risk_score: number;
      };
      candidates: Array<{
        title: string;
        summary: string;
        tradeoff: string;
        objective_score: number;
        metrics: {
          midband_eyring_rt60_s: number;
          rt60_125hz_s: number;
          spl_uniformity_span_db: number;
          peak_feedback_risk_score: number;
        };
        project: ProjectDocument;
      }>;
    }>("/simulate/optimize", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  analyzeRecordedSweep: async (params: {
    wavBlob: Blob;
    sweepStartHz: number;
    sweepEndHz: number;
    sweepDurationS: number;
  }) => {
    const fd = new FormData();
    fd.append("file", params.wavBlob, "sweep_recording.wav");
    fd.append("sweep_start_hz", String(params.sweepStartHz));
    fd.append("sweep_end_hz", String(params.sweepEndHz));
    fd.append("sweep_duration_s", String(params.sweepDurationS));
    const res = await fetch(`${API_BASE}/simulate/measure/analyze`, {
      method: "POST",
      body: fd,
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => res.statusText);
      throw new Error(`Sweep analysis failed: ${msg}`);
    }
    return res.json() as Promise<{
      classification: string;
      disclaimer: string;
      sample_rate: number;
      peak_dbfs: number;
      noise_floor_dbfs: number;
      estimated_rt60_s: number | null;
      edt_s: number | null;
      t20_s: number | null;
      t30_s: number | null;
      rt60_by_band: Record<string, number | null>;
      freq_response: Array<{ frequency_hz: number; magnitude_db: number }>;
      waveform: Array<{ time_ms: number; amplitude: number }>;
    }>;
  },
};
