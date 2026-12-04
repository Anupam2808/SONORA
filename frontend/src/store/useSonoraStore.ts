import { create } from "zustand";
import { sonoraApi } from "../api/client";
import { liveAuditionEngine } from "../audio/liveAuditionEngine";
import { requestLiveRirUpdate } from "../audio/liveRirCoordinator";
import type {
  AcousticMaterial,
  DSPEffectNode,
  LiveRirMetadata,
  MicrophoneDevice,
  ProjectDocument,
  RoomShape,
  SceneObject,
  SelectionTarget,
  SimulationQuality,
  SimulationResult,
  SpeakerDevice,
  UnitSystem,
} from "../types/sonora";

export type ViewMode = "3d" | "2d" | "split";
export type CameraPreset = "perspective" | "top" | "front" | "side" | "ortho";
export type TransformMode = "translate" | "rotate" | "scale";
export type AnalysisTab =
  | "live_audition"
  | "freq_response"
  | "rt60"
  | "impulse"
  | "spectrogram"
  | "spl_map"
  | "reflections"
  | "room_modes"
  | "dsp"
  | "audio_monitor"
  | "logs";

export type LiveSimStatus =
  | "idle"
  | "computing_fast"
  | "computing_python"
  | "fallback_active"
  | "ready";

export interface AuditionSnapshot {
  id: string;
  label: string;
  timestamp: string;
  project: ProjectDocument;
  rirSamples: Float32Array;
  meta: LiveRirMetadata;
}

export interface LayerVisibility {
  walls: boolean;
  furniture: boolean;
  equipment: boolean;
  rays: boolean;
  splHeatmap: boolean;
  roomModes: boolean;
  directivityCones: boolean;
  grid: boolean;
}

export interface ComparisonSnapshot {
  id: string;
  label: string;
  timestamp: string;
  rt60_mid_s: number;
  rt60_125_s: number;
  spl_span_db: number;
  volume_m3: number;
  bands: Array<{ frequency_hz: number; eyring_rt60_s: number; sabine_rt60_s: number }>;
}

export interface SimLogEntry {
  id: string;
  time: string;
  level: "info" | "warn" | "error";
  message: string;
}

interface SonoraState {
  project: ProjectDocument | null;
  undoStack: ProjectDocument[];
  redoStack: ProjectDocument[];
  isDirty: boolean;
  saving: boolean;

  materials: AcousticMaterial[];
  presets: Array<{ id: string; name: string; summary: string }>;
  projectsList: Array<{ id: string; name: string; preset_id?: string | null; updated_at: string }>;

  selection: SelectionTarget;
  viewMode: ViewMode;
  cameraPreset: CameraPreset;
  transformMode: TransformMode;
  snapToGrid: boolean;
  gridStepM: number;
  measureToolActive: boolean;
  layers: LayerVisibility;

  simulation: SimulationResult | null;
  simRunning: boolean;
  simFrequencyHz: number;
  selectedModeIndex: number;
  activeBottomTab: AnalysisTab;
  logs: SimLogEntry[];
  comparisons: ComparisonSnapshot[];

  // Live Acoustic Auditioning State
  liveQuality: SimulationQuality;
  autoQuality: boolean;
  liveSimStatus: LiveSimStatus;
  liveRirMeta: LiveRirMetadata | null;
  liveRirSamples: Float32Array | null;
  activeAuditionSlot: string; // "live" | "dry" | snapshot.id
  auditionSnapshots: AuditionSnapshot[];
  activeListenerId: string | null;
  playbackLocked: boolean;

  // Modals
  showProjectModal: boolean;
  showRoomTestingModal: boolean;
  showGeneratorModal: boolean;
  showRoomConfigModal: boolean;
  showSimSettingsModal: boolean;

  // Actions
  initializeApp: () => Promise<void>;
  setProject: (proj: ProjectDocument, pushHistory?: boolean) => void;
  mutateProject: (mutator: (draft: ProjectDocument) => void, pushHistory?: boolean) => void;
  undo: () => void;
  redo: () => void;
  saveProject: (note?: string) => Promise<void>;
  loadProject: (id: string) => Promise<void>;
  loadPreset: (presetId: string) => Promise<void>;
  refreshProjectsList: () => Promise<void>;

  setSelection: (sel: SelectionTarget) => void;
  setViewMode: (m: ViewMode) => void;
  setCameraPreset: (p: CameraPreset) => void;
  setTransformMode: (m: TransformMode) => void;
  setSnapToGrid: (v: boolean) => void;
  setMeasureToolActive: (v: boolean) => void;
  toggleLayer: (key: keyof LayerVisibility) => void;
  setActiveBottomTab: (tab: AnalysisTab) => void;
  setSimFrequencyHz: (hz: number) => void;
  setSelectedModeIndex: (idx: number) => void;
  setUnits: (u: UnitSystem) => void;

  runSimulation: () => Promise<void>;
  cancelSimulation: () => void;
  addLog: (level: SimLogEntry["level"], message: string) => void;
  captureComparison: (label?: string) => void;
  removeComparison: (id: string) => void;

  rebuildRoomShape: (shape: RoomShape, width: number, length: number, height: number) => void;
  addSceneObject: (obj: SceneObject) => void;
  addSpeaker: (spk: SpeakerDevice) => void;
  addMicrophone: (mic: MicrophoneDevice) => void;
  deleteSelected: () => void;
  updateDspEffects: (effects: DSPEffectNode[]) => void;

  setModal: (
    modal: "project" | "testing" | "generator" | "roomConfig" | "simSettings",
    open: boolean
  ) => void;
  upsertCustomMaterial: (mat: AcousticMaterial) => Promise<void>;

  // Live Acoustic Auditioning Actions
  setLiveQuality: (q: SimulationQuality) => void;
  setAutoQuality: (v: boolean) => void;
  syncLiveRir: (isTransientDrag?: boolean) => Promise<void>;
  saveAuditionSnapshot: (label?: string) => void;
  selectAuditionSlot: (slotId: string) => void;
  removeAuditionSnapshot: (id: string) => void;
  setActiveListenerId: (id: string | null) => void;
  setPlaybackLocked: (locked: boolean) => void;
}

function cloneProject(p: ProjectDocument): ProjectDocument {
  return JSON.parse(JSON.stringify(p)) as ProjectDocument;
}

export function buildPolygonAndWalls(
  shape: RoomShape,
  width: number,
  length: number,
  height: number,
  wallMaterialId = "painted_concrete",
  thickness = 0.2
) {
  const hw = width / 2;
  const hl = length / 2;
  let pts: Array<{ x: number; y: number }> = [];

  if (shape === "square") {
    const s = Math.max(width, length) / 2;
    pts = [
      { x: -s, y: -s },
      { x: s, y: -s },
      { x: s, y: s },
      { x: -s, y: s },
    ];
  } else if (shape === "circular") {
    const segs = 24;
    for (let i = 0; i < segs; i++) {
      const a = (2 * Math.PI * i) / segs;
      pts.push({ x: Number((hw * Math.cos(a)).toFixed(3)), y: Number((hl * Math.sin(a)).toFixed(3)) });
    }
  } else if (shape === "l_shaped") {
    pts = [
      { x: -hw, y: -hl },
      { x: hw, y: -hl },
      { x: hw, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: hl },
      { x: -hw, y: hl },
    ];
  } else if (shape === "polygonal") {
    pts = [
      { x: -hw * 0.85, y: -hl },
      { x: hw * 0.85, y: -hl },
      { x: hw, y: 0 },
      { x: hw * 0.78, y: hl },
      { x: -hw * 0.78, y: hl },
      { x: -hw, y: 0 },
    ];
  } else {
    pts = [
      { x: -hw, y: -hl },
      { x: hw, y: -hl },
      { x: hw, y: hl },
      { x: -hw, y: hl },
    ];
  }

  const walls = pts.map((p1, i) => {
    const p2 = pts[(i + 1) % pts.length];
    const defaultNames = ["Front Wall", "Right Wall", "Rear Wall", "Left Wall"];
    return {
      id: `wall_${i + 1}`,
      name: pts.length === 4 ? defaultNames[i] : `Wall ${i + 1}`,
      start: p1,
      end: p2,
      height,
      thickness,
      material_id: wallMaterialId,
    };
  });

  return { polygon: pts, walls };
}

let simDebounceTimer: ReturnType<typeof setTimeout> | null = null;

export const useSonoraStore = create<SonoraState>((set, get) => ({
  project: null,
  undoStack: [],
  redoStack: [],
  isDirty: false,
  saving: false,

  materials: [],
  presets: [],
  projectsList: [],

  selection: { kind: "room" },
  viewMode: "split",
  cameraPreset: "perspective",
  transformMode: "translate",
  snapToGrid: true,
  gridStepM: 0.25,
  measureToolActive: false,
  layers: {
    walls: true,
    furniture: true,
    equipment: true,
    rays: true,
    splHeatmap: true,
    roomModes: false,
    directivityCones: true,
    grid: true,
  },

  simulation: null,
  simRunning: false,
  simFrequencyHz: 1000,
  selectedModeIndex: 0,
  activeBottomTab: "live_audition",
  logs: [],
  comparisons: [],

  liveQuality: "balanced",
  autoQuality: true,
  liveSimStatus: "idle",
  liveRirMeta: null,
  liveRirSamples: null,
  activeAuditionSlot: "live",
  auditionSnapshots: [],
  activeListenerId: null,
  playbackLocked: false,

  showProjectModal: false,
  showRoomTestingModal: false,
  showGeneratorModal: false,
  showRoomConfigModal: false,
  showSimSettingsModal: false,

  addLog: (level, message) =>
    set((s) => ({
      logs: [
        {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          time: new Date().toLocaleTimeString(),
          level,
          message,
        },
        ...s.logs.slice(0, 99),
      ],
    })),

  initializeApp: async () => {
    try {
      const [matsRes, presetsRes, projsRes] = await Promise.all([
        sonoraApi.listMaterials(),
        sonoraApi.listPresets(),
        sonoraApi.listProjects(),
      ]);
      set({
        materials: matsRes.materials,
        presets: presetsRes.presets,
        projectsList: projsRes.projects,
      });

      const firstId = projsRes.projects[0]?.id;
      const proj = firstId
        ? await sonoraApi.getProject(firstId)
        : await sonoraApi.instantiatePreset("recording_studio");

      set({ project: proj, undoStack: [], redoStack: [], isDirty: false });
      liveAuditionEngine.updateDspChain(proj.dsp_chain.effects);
      get().addLog("info", `Loaded project "${proj.name}" (${proj.room.width}×${proj.room.length}×${proj.room.height} m).`);
      void get().syncLiveRir(false);
      await get().runSimulation();
    } catch (err) {
      get().addLog("error", `Initialization error: ${(err as Error).message}`);
    }
  },

  setProject: (proj, pushHistory = true) => {
    const cur = get().project;
    set((s) => ({
      project: proj,
      undoStack: pushHistory && cur ? [...s.undoStack.slice(-39), cloneProject(cur)] : s.undoStack,
      redoStack: pushHistory ? [] : s.redoStack,
      isDirty: true,
    }));
    // Trigger live acoustic auditioning update immediately (fast worker during drag, Python backend on commit)
    void get().syncLiveRir(!pushHistory);
    if (simDebounceTimer) clearTimeout(simDebounceTimer);
    simDebounceTimer = setTimeout(() => {
      void get().runSimulation();
    }, 320);
  },

  mutateProject: (mutator, pushHistory = true) => {
    const cur = get().project;
    if (!cur) return;
    const next = cloneProject(cur);
    mutator(next);
    get().setProject(next, pushHistory);
  },

  undo: () => {
    const { undoStack, project } = get();
    if (!undoStack.length || !project) return;
    const prev = undoStack[undoStack.length - 1];
      set((s) => ({ project: prev, undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, cloneProject(project)], isDirty: true }));
      liveAuditionEngine.updateDspChain(prev.dsp_chain.effects);
      void get().syncLiveRir(false);
    void get().runSimulation();
  },

  redo: () => {
    const { redoStack, project } = get();
    if (!redoStack.length || !project) return;
    const next = redoStack[redoStack.length - 1];
    set((s) => ({
      project: next,
      redoStack: s.redoStack.slice(0, -1),
      undoStack: [...s.undoStack, cloneProject(project)],
      isDirty: true,
    }));
    liveAuditionEngine.updateDspChain(next.dsp_chain.effects);
    void get().syncLiveRir(false);
    void get().runSimulation();
  },

  saveProject: async (note = "Manual save") => {
    const proj = get().project;
    if (!proj) return;
    set({ saving: true });
    try {
      const saved = await sonoraApi.saveProject(proj, note);
      const listRes = await sonoraApi.listProjects();
      set({ project: saved, isDirty: false, saving: false, projectsList: listRes.projects });
      get().addLog("info", `Saved "${saved.name}" to SQLite project database.`);
    } catch (err) {
      set({ saving: false });
      get().addLog("error", `Save failed: ${(err as Error).message}`);
    }
  },

  loadProject: async (id) => {
    try {
      const proj = await sonoraApi.getProject(id);
      set({ project: proj, undoStack: [], redoStack: [], isDirty: false, selection: { kind: "room" } });
      get().addLog("info", `Opened project "${proj.name}".`);
      void get().syncLiveRir(false);
      await get().runSimulation();
    } catch (err) {
      get().addLog("error", `Failed to open project: ${(err as Error).message}`);
    }
  },

  loadPreset: async (presetId) => {
    try {
      const proj = await sonoraApi.instantiatePreset(presetId);
      set({ project: proj, undoStack: [], redoStack: [], isDirty: true, selection: { kind: "room" } });
      get().addLog("info", `Loaded editable template "${proj.name}".`);
      void get().syncLiveRir(false);
      await get().runSimulation();
    } catch (err) {
      get().addLog("error", `Preset load failed: ${(err as Error).message}`);
    }
  },

  refreshProjectsList: async () => {
    const res = await sonoraApi.listProjects();
    set({ projectsList: res.projects });
  },

  setSelection: (selection) => set({ selection }),
  setViewMode: (viewMode) => set({ viewMode }),
  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  setTransformMode: (transformMode) => set({ transformMode }),
  setSnapToGrid: (snapToGrid) => set({ snapToGrid }),
  setMeasureToolActive: (measureToolActive) => set({ measureToolActive }),
  toggleLayer: (key) => set((s) => ({ layers: { ...s.layers, [key]: !s.layers[key] } })),
  setActiveBottomTab: (activeBottomTab) => set({ activeBottomTab }),
  setSimFrequencyHz: (simFrequencyHz) => {
    set({ simFrequencyHz });
    void get().runSimulation();
  },
  setSelectedModeIndex: (selectedModeIndex) => set({ selectedModeIndex }),
  setUnits: (u) => {
    get().mutateProject((p) => {
      p.units = u;
    });
  },

  runSimulation: async () => {
    const { project, selection, simFrequencyHz } = get();
    if (!project) return;
    set({ simRunning: true });
    try {
      const spkId = selection.kind === "speaker" ? selection.id : project.speakers[0]?.id;
      const micId = selection.kind === "microphone" ? selection.id : project.microphones[0]?.id;
      const res = await sonoraApi.runFullSimulation({
        project,
        selected_speaker_id: spkId,
        selected_microphone_id: micId,
        frequency_hz: simFrequencyHz,
      });
      set({ simulation: res, simRunning: false });
      get().addLog(
        "info",
        `Simulation (${res.quality}) completed in ${res.computed_in_ms} ms | Vol ${res.geometry.volume_m3} m³ | Eyring RT60=${res.reverberation.midband_eyring_rt60_s} s.`
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        set({ simRunning: false });
        get().addLog("error", `Simulation error: ${(err as Error).message}`);
      }
    }
  },

  cancelSimulation: () => {
    sonoraApi.cancelSimulation();
    set({ simRunning: false });
    get().addLog("warn", "Simulation request cancelled by user.");
  },

  captureComparison: (label) => {
    const { project, simulation } = get();
    if (!project || !simulation) return;
    const snap: ComparisonSnapshot = {
      id: `cmp_${Date.now()}`,
      label: label || `${project.name} (${new Date().toLocaleTimeString()})`,
      timestamp: new Date().toLocaleTimeString(),
      rt60_mid_s: simulation.reverberation.midband_eyring_rt60_s,
      rt60_125_s: simulation.reverberation.bands[0]?.eyring_rt60_s ?? 0,
      spl_span_db: simulation.spl_map.uniformity_span_db,
      volume_m3: simulation.geometry.volume_m3,
      bands: simulation.reverberation.bands.map((b) => ({
        frequency_hz: b.frequency_hz,
        eyring_rt60_s: b.eyring_rt60_s,
        sabine_rt60_s: b.sabine_rt60_s,
      })),
    };
    set((s) => ({ comparisons: [snap, ...s.comparisons.slice(0, 7)] }));
    get().addLog("info", `Captured comparison snapshot "${snap.label}".`);
  },

  removeComparison: (id) =>
    set((s) => ({ comparisons: s.comparisons.filter((c) => c.id !== id) })),

  rebuildRoomShape: (shape, width, length, height) => {
    get().mutateProject((p) => {
      const matId = p.room.walls[0]?.material_id || "painted_concrete";
      const { polygon, walls } = buildPolygonAndWalls(
        shape,
        width,
        length,
        height,
        matId,
        p.room.wall_thickness
      );
      p.room.shape = shape;
      p.room.width = width;
      p.room.length = length;
      p.room.height = height;
      p.room.polygon = polygon;
      p.room.walls = walls;
      // Remap openings onto valid wall IDs
      p.room.openings = p.room.openings.filter((o) => walls.some((w) => w.id === o.wall_id));
    });
  },

  addSceneObject: (obj) => {
    get().mutateProject((p) => {
      p.objects.push(obj);
    });
    set({ selection: { kind: "object", id: obj.id } });
  },

  addSpeaker: (spk) => {
    get().mutateProject((p) => {
      p.speakers.push(spk);
    });
    set({ selection: { kind: "speaker", id: spk.id } });
  },

  addMicrophone: (mic) => {
    get().mutateProject((p) => {
      p.microphones.push(mic);
    });
    set({ selection: { kind: "microphone", id: mic.id } });
  },

  deleteSelected: () => {
    const sel = get().selection;
    if (sel.kind === "object") {
      get().mutateProject((p) => {
        p.objects = p.objects.filter((o) => o.id !== sel.id);
      });
      set({ selection: { kind: "room" } });
    } else if (sel.kind === "speaker") {
      get().mutateProject((p) => {
        p.speakers = p.speakers.filter((s) => s.id !== sel.id);
      });
      set({ selection: { kind: "room" } });
    } else if (sel.kind === "microphone") {
      get().mutateProject((p) => {
        p.microphones = p.microphones.filter((m) => m.id !== sel.id);
      });
      set({ selection: { kind: "room" } });
    } else if (sel.kind === "opening") {
      get().mutateProject((p) => {
        p.room.openings = p.room.openings.filter((o) => o.id !== sel.id);
      });
      set({ selection: { kind: "room" } });
    }
  },

  updateDspEffects: (effects) => {
    const cur = get().project;
    if (!cur) return;
    const next = cloneProject(cur);
    next.dsp_chain.effects = effects;
    set({ project: next, isDirty: true });
    liveAuditionEngine.updateDspChain(effects);
  },

  setModal: (modal, open) =>
    set(() => {
      if (modal === "project") return { showProjectModal: open };
      if (modal === "testing") return { showRoomTestingModal: open };
      if (modal === "generator") return { showGeneratorModal: open };
      if (modal === "roomConfig") return { showRoomConfigModal: open };
      return { showSimSettingsModal: open };
    }),

  upsertCustomMaterial: async (mat) => {
    const saved = await sonoraApi.upsertMaterial(mat);
    set((s) => {
      const idx = s.materials.findIndex((m) => m.id === saved.id);
      const next = [...s.materials];
      if (idx >= 0) next[idx] = saved;
      else next.push(saved);
      return { materials: next };
    });
    void get().syncLiveRir(false);
    void get().runSimulation();
  },

  setLiveQuality: (liveQuality) => {
    set({ liveQuality });
    get().mutateProject((p) => {
      p.acoustic_settings.quality = liveQuality;
    }, false);
  },

  setAutoQuality: (autoQuality) => set({ autoQuality }),

  syncLiveRir: async (isTransientDrag = false) => {
    const { project, materials, liveQuality, autoQuality, activeAuditionSlot, activeListenerId } = get();
    if (!project) return;
    const res = await requestLiveRirUpdate({
      project,
      materials,
      quality: liveQuality,
      autoQuality,
      isTransientDrag,
      activeSlot: activeAuditionSlot,
      activeListenerId,
      onStatus: (status, meta) => {
        set((s) => ({
          liveSimStatus: status,
          liveRirMeta: meta ?? s.liveRirMeta,
        }));
      },
    });
    if (res) {
      set({ liveRirSamples: res.samples, liveRirMeta: res.meta });
    }
  },

  saveAuditionSnapshot: (label) => {
    const { project, liveRirSamples, liveRirMeta } = get();
    if (!project || !liveRirSamples || !liveRirMeta) return;
    const snap: AuditionSnapshot = {
      id: `snap_${Date.now()}`,
      label: label || `${project.name} (${liveRirMeta.midband_eyring_rt60_s}s)`,
      timestamp: new Date().toLocaleTimeString(),
      project: cloneProject(project),
      rirSamples: new Float32Array(liveRirSamples),
      meta: { ...liveRirMeta },
    };
    set((s) => ({ auditionSnapshots: [...s.auditionSnapshots.slice(-5), snap] }));
    get().addLog("info", `Saved live audition A/B snapshot "${snap.label}".`);
  },

  selectAuditionSlot: (slotId) => {
    const { auditionSnapshots, liveRirSamples, liveRirMeta } = get();
    set({ activeAuditionSlot: slotId });
    if (slotId === "dry") {
      liveAuditionEngine.updateConfig({ bypass: true });
      return;
    }
    liveAuditionEngine.updateConfig({ bypass: false });
    if (slotId === "live") {
      if (liveRirSamples && liveRirMeta) {
        liveAuditionEngine.updateImpulseResponse(liveRirSamples, liveRirMeta);
      }
      return;
    }
    const snap = auditionSnapshots.find((s) => s.id === slotId);
    if (snap) {
      liveAuditionEngine.updateImpulseResponse(snap.rirSamples, snap.meta);
      get().addLog("info", `Switched live A/B auditioning to "${snap.label}" (loudness-matched).`);
    }
  },

  removeAuditionSnapshot: (id) =>
    set((s) => ({
      auditionSnapshots: s.auditionSnapshots.filter((x) => x.id !== id),
      activeAuditionSlot: s.activeAuditionSlot === id ? "live" : s.activeAuditionSlot,
    })),

  setActiveListenerId: (activeListenerId) => {
    set({ activeListenerId });
    void get().syncLiveRir(false);
    void get().runSimulation();
  },

  setPlaybackLocked: (playbackLocked) => set({ playbackLocked }),
}));
