import { sonoraApi } from "../api/client";
import type {
  AcousticMaterial,
  LiveRirMetadata,
  ProjectDocument,
  SimulationQuality,
} from "../types/sonora";
import { liveAuditionEngine } from "./liveAuditionEngine";

interface CachedRir {
  samples: Float32Array;
  meta: LiveRirMetadata;
}

const CLIENT_RIR_CACHE = new Map<string, CachedRir>();
const CACHE_LIMIT = 36;

let acousticWorker: Worker | null = null;
let workerReqSeq = 1;
const pendingWorkerRequests = new Map<
  number,
  { resolve: (val: CachedRir) => void; reject: (err: Error) => void }
>();

function getAcousticWorker(): Worker {
  if (!acousticWorker) {
    acousticWorker = new Worker(new URL("../workers/acousticWorker.ts", import.meta.url), {
      type: "module",
    });
    acousticWorker.onmessage = (ev) => {
      if (ev.data?.type === "rir_result") {
        const cb = pendingWorkerRequests.get(ev.data.requestId);
        if (cb) {
          pendingWorkerRequests.delete(ev.data.requestId);
          cb.resolve({ samples: ev.data.samples, meta: ev.data.meta });
        }
      }
    };
    acousticWorker.onerror = (err) => {
      pendingWorkerRequests.forEach((cb) => cb.reject(new Error(err.message)));
      pendingWorkerRequests.clear();
    };
  }
  return acousticWorker;
}

export function buildRirCacheKey(
  project: ProjectDocument,
  quality: SimulationQuality,
  materials: AcousticMaterial[]
): string {
  const customMats = materials.filter((m) => m.category === "custom");
  return JSON.stringify({
    q: quality,
    room: project.room,
    objects: project.objects.filter((o) => o.participates_in_acoustics),
    speakers: project.speakers.filter((s) => s.enabled),
    mics: project.microphones.filter((m) => m.enabled),
    env: {
      t: project.acoustic_settings.temperature_c,
      h: project.acoustic_settings.humidity_pct,
      air: project.acoustic_settings.air_absorption_enabled,
      ord: project.acoustic_settings.max_reflection_order,
    },
    customMats,
  });
}

export function synthesizeWorkerRir(
  project: ProjectDocument,
  materials: AcousticMaterial[],
  sampleRate: number
): Promise<CachedRir> {
  const worker = getAcousticWorker();
  const requestId = workerReqSeq++;
  return new Promise((resolve, reject) => {
    pendingWorkerRequests.set(requestId, { resolve, reject });
    worker.postMessage({
      type: "synthesize_rir",
      requestId,
      project,
      materials,
      sampleRate,
    });
  });
}

let refineTimer: ReturnType<typeof setTimeout> | null = null;

export async function requestLiveRirUpdate(opts: {
  project: ProjectDocument;
  materials: AcousticMaterial[];
  quality: SimulationQuality;
  autoQuality: boolean;
  isTransientDrag: boolean;
  activeSlot: "live" | "dry" | string;
  activeListenerId?: string | null;
  onStatus: (status: "idle" | "computing_fast" | "computing_python" | "fallback_active" | "ready", meta?: LiveRirMetadata) => void;
}): Promise<CachedRir | null> {
  const { project, materials, quality, autoQuality, isTransientDrag, activeSlot, activeListenerId, onStatus } = opts;

  // If user is currently auditioning a frozen A/B snapshot, still allow computing or skip overwriting active IR
  const targetQuality: SimulationQuality =
    isTransientDrag && autoQuality ? "fast" : quality;

  const projectForSim: ProjectDocument = {
    ...project,
    acoustic_settings: {
      ...project.acoustic_settings,
      quality: targetQuality,
      sample_rate: liveAuditionEngine.getSampleRate(),
    },
  };

  const cacheKey = buildRirCacheKey(projectForSim, targetQuality, materials);
  const cached = CLIENT_RIR_CACHE.get(cacheKey);
  if (cached) {
    if (activeSlot === "live") {
      liveAuditionEngine.updateImpulseResponse(cached.samples, {
        ...cached.meta,
        cache_hit: true,
      });
    }
    onStatus("ready", { ...cached.meta, cache_hit: true });
    return cached;
  }

  // FAST tier or transient drag -> off-thread Web Worker synthesis immediately (<25ms)
  if (targetQuality === "fast" || targetQuality === "preview") {
    onStatus("computing_fast");
    try {
      const res = await synthesizeWorkerRir(
        projectForSim,
        materials,
        liveAuditionEngine.getSampleRate()
      );
      CLIENT_RIR_CACHE.set(cacheKey, res);
      if (CLIENT_RIR_CACHE.size > CACHE_LIMIT) {
        const firstKey = CLIENT_RIR_CACHE.keys().next().value;
        if (firstKey) CLIENT_RIR_CACHE.delete(firstKey);
      }
      if (activeSlot === "live") {
        liveAuditionEngine.updateImpulseResponse(res.samples, res.meta);
      }
      onStatus("ready", res.meta);

      // Schedule refined Python simulation after drag settles when autoQuality is enabled
      if (isTransientDrag && autoQuality && quality !== "fast") {
        if (refineTimer) clearTimeout(refineTimer);
        refineTimer = setTimeout(() => {
          void requestLiveRirUpdate({
            ...opts,
            isTransientDrag: false,
          });
        }, 360);
      }
      return res;
    } catch {
      return null;
    }
  }

  // BALANCED / ACCURATE / HIGH QUALITY -> Python acoustics backend with Worker fallback
  onStatus("computing_python");
  try {
    const res = await sonoraApi.fetchLiveRir({
      project: projectForSim,
      selected_speaker_id: "all",
      selected_microphone_id:
        activeListenerId ?? project.microphones.find((m) => m.enabled && !m.muted)?.id ?? null,
    });
    CLIENT_RIR_CACHE.set(cacheKey, res);
    if (CLIENT_RIR_CACHE.size > CACHE_LIMIT) {
      const firstKey = CLIENT_RIR_CACHE.keys().next().value;
      if (firstKey) CLIENT_RIR_CACHE.delete(firstKey);
    }
    if (activeSlot === "live") {
      liveAuditionEngine.updateImpulseResponse(res.samples, res.meta);
    }
    onStatus("ready", res.meta);
    return res;
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return null;
    }
    // Python backend unavailable -> graceful fallback to Web Worker physics RIR
    onStatus("fallback_active");
    try {
      const fallback = await synthesizeWorkerRir(
        projectForSim,
        materials,
        liveAuditionEngine.getSampleRate()
      );
      if (activeSlot === "live") {
        liveAuditionEngine.updateImpulseResponse(fallback.samples, fallback.meta);
      }
      onStatus("fallback_active", fallback.meta);
      return fallback;
    } catch {
      return null;
    }
  }
}
