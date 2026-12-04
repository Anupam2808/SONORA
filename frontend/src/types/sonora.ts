export type UnitSystem = "metric" | "imperial";
export type RoomShape = "rectangular" | "square" | "circular" | "l_shaped" | "polygonal" | "irregular";
export type CeilingShape = "flat" | "pitched" | "vaulted" | "coffered";
export type SimulationQuality =
  | "fast"
  | "balanced"
  | "accurate"
  | "high_quality"
  | "preview"
  | "high_accuracy";
export type PolarPattern = "omni" | "cardioid" | "supercardioid" | "hypercardioid" | "figure8";
export type SpeakerType = "point_source" | "pa" | "line_array" | "subwoofer" | "coaxial" | "stage_monitor" | "ceiling";
export type MicType = "dynamic" | "condenser" | "lavalier" | "shotgun" | "boundary" | "measurement";

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface OctaveCoefficients {
  "125": number;
  "250": number;
  "500": number;
  "1000": number;
  "2000": number;
  "4000": number;
  "8000": number;
}

export interface AcousticMaterial {
  id: string;
  name: string;
  category: "hard" | "soft" | "treatment" | "custom";
  thickness_mm: number;
  absorption: OctaveCoefficients;
  scattering: number;
  surface_density_kg_m2?: number | null;
  mounting: string;
  description: string;
  reference: string;
  is_illustrative: boolean;
  color_hex: string;
}

export interface WallSegment {
  id: string;
  name: string;
  start: Point2D;
  end: Point2D;
  height: number;
  thickness: number;
  material_id: string;
  scattering_override?: number | null;
}

export interface WallOpening {
  id: string;
  kind: "door" | "window" | "opening";
  wall_id: string;
  offset_along_wall: number;
  width: number;
  height: number;
  sill_height: number;
  material_id: string;
  is_open?: boolean;
  glazing_type?: "single" | "double" | "acoustic_laminated" | "solid_door" | "open_portal";
  thickness_mm?: number;
  frame_type?: string;
  transmission_loss_db?: number;
  adjacent_space_rt60_s?: number | null;
}

export interface RoomGeometry {
  shape: RoomShape;
  width: number;
  length: number;
  height: number;
  wall_thickness: number;
  ceiling_shape: CeilingShape;
  ceiling_peak_height?: number | null;
  floor_elevation: number;
  polygon: Point2D[];
  walls: WallSegment[];
  openings: WallOpening[];
  floor_material_id: string;
  ceiling_material_id: string;
}

export interface SceneObject {
  id: string;
  name: string;
  category: "structure" | "furniture" | "audience" | "treatment" | "console" | "stand";
  kind: string;
  position: Point3D;
  rotation_deg: Point3D;
  dimensions: Point3D;
  material_id: string;
  participates_in_acoustics: boolean;
  surface_area_m2_override?: number | null;
  count: number;
  metadata?: Record<string, unknown>;
}

export interface SpeakerDevice {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  speaker_type: SpeakerType;
  position: Point3D;
  azimuth_deg: number;
  elevation_deg: number;
  roll_deg: number;
  sensitivity_db_1w1m: number;
  max_spl_db: number;
  power_watts: number;
  gain_db: number;
  delay_ms?: number;
  polarity_invert?: boolean;
  muted?: boolean;
  signal_bus?: "main_LR" | "ch_1" | "ch_2" | "sub_lfe";
  coverage_h_deg: number;
  coverage_v_deg: number;
  freq_min_hz: number;
  freq_max_hz: number;
  freq_response_db: Record<string, number>;
  directivity_model: string;
  enabled: boolean;
}

export interface MicrophoneDevice {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  mic_type: MicType;
  position: Point3D;
  azimuth_deg: number;
  elevation_deg: number;
  polar_pattern: PolarPattern;
  sensitivity_mv_pa: number;
  gain_db: number;
  freq_response_db: Record<string, number>;
  proximity_effect_enabled: boolean;
  receiver_mode?: "microphone" | "human_listener";
  head_azimuth_offset_deg?: number;
  is_foh?: boolean;
  locked?: boolean;
  visible?: boolean;
  muted?: boolean;
  enabled: boolean;
}

export interface AcousticSettings {
  temperature_c: number;
  humidity_pct: number;
  pressure_kpa: number;
  air_absorption_enabled: boolean;
  quality: SimulationQuality;
  max_reflection_order: number;
  ray_count: number;
  sample_rate: number;
  target_rt60_s?: number | null;
  receiver_plane_height_m: number;
}

export type DSPEffectType =
  | "highpass"
  | "lowpass"
  | "eq"
  | "gate"
  | "compressor"
  | "reverb"
  | "delay"
  | "limiter"
  | "expander"
  | "saturation"
  | "chorus"
  | "flanger"
  | "deesser";

export interface DSPEffectNode {
  id: string;
  type: DSPEffectType;
  label: string;
  enabled: boolean;
  params: Record<string, number | string | boolean>;
}

export interface DSPChainConfig {
  routing_mode: "dsp_then_room" | "room_then_dsp" | "dsp_room_dsp";
  effects: DSPEffectNode[];
}

export interface AudioAssetRef {
  id: string;
  name: string;
  kind: "source" | "recording" | "impulse_response";
  filename: string;
  sample_rate: number;
  duration_s: number;
  created_at: string;
}

export interface MeasurementRecord {
  id: string;
  name: string;
  created_at: string;
  calibrated_spl: boolean;
  calibration_note: string;
  sample_rate: number;
  sweep_start_hz: number;
  sweep_end_hz: number;
  sweep_duration_s: number;
  estimated_rt60_s?: number | null;
  rt60_by_band: Record<string, number | null>;
  noise_floor_dbfs?: number | null;
  peak_dbfs?: number | null;
  audio_asset_id?: string | null;
  ir_asset_id?: string | null;
}

export interface ProjectDocument {
  schema_version: string;
  id: string;
  name: string;
  description: string;
  preset_id?: string | null;
  units: UnitSystem;
  created_at: string;
  updated_at: string;
  room: RoomGeometry;
  objects: SceneObject[];
  speakers: SpeakerDevice[];
  microphones: MicrophoneDevice[];
  acoustic_settings: AcousticSettings;
  dsp_chain: DSPChainConfig;
  audio_assets: AudioAssetRef[];
  measurements: MeasurementRecord[];
}

export interface SimulationResult {
  computed_in_ms: number;
  quality: SimulationQuality;
  geometry: {
    floor_area_m2: number;
    ceiling_area_m2: number;
    net_wall_area_m2: number;
    total_surface_area_m2: number;
    volume_m3: number;
    perimeter_m: number;
    mean_free_path_m: number;
    bounding_box_m: [number, number, number];
  };
  reverberation: {
    classification: string;
    disclaimer: string;
    speed_of_sound_mps: number;
    volume_m3: number;
    total_surface_area_m2: number;
    mean_free_path_m: number;
    midband_sabine_rt60_s: number;
    midband_eyring_rt60_s: number;
    target_rt60_s?: number | null;
    schroeder_frequency_hz: number;
    critical_distance_omni_m: number;
    bands: Array<{
      frequency_hz: number;
      sabine_rt60_s: number;
      eyring_rt60_s: number;
      equivalent_absorption_m2: number;
      avg_absorption_coeff: number;
      avg_scattering_coeff: number;
      air_absorption_term_m2: number;
    }>;
    warnings: string[];
  };
  modes: {
    classification: string;
    disclaimer: string;
    dimensions_m: { lx: number; ly: number; lz: number };
    speed_of_sound_mps: number;
    total_modes_under_300hz: number;
    modes: Array<{ nx: number; ny: number; nz: number; frequency_hz: number; kind: string; relative_energy: number }>;
    clusters: Array<{ center_hz: number; span_hz: [number, number]; mode_count: number; severity: string }>;
    listener_coupling: Array<{
      frequency_hz: number;
      label: string;
      kind: string;
      source_pressure: number;
      listener_pressure: number;
      coupled_excitation: number;
    }>;
    visualized_mode: { nx: number; ny: number; nz: number; frequency_hz: number; kind: string };
    pressure_slice: {
      x_min: number;
      x_max: number;
      z_min: number;
      z_max: number;
      y_height: number;
      grid: number[][];
    };
    lattice_3d: Array<{ x: number; y: number; z: number; pressure: number }>;
  };
  reflections: {
    classification: string;
    speaker_id?: string;
    microphone_id?: string;
    frequency_hz?: number;
    speed_of_sound_mps?: number;
    direct_delay_ms?: number | null;
    direct_spl_db?: number;
    early_reflection_count: number;
    strong_early_reflections: Array<ReflectionPath>;
    discrete_echo_candidates: Array<ReflectionPath>;
    flutter_echo_risks: Array<{
      pair: [string, string];
      spacing_m: number;
      repetition_hz: number;
      severity: string;
      recommendation: string;
    }>;
    paths: Array<ReflectionPath>;
    note?: string;
  };
  spl_map: {
    classification: string;
    frequency_hz: number;
    plane_height_m: number;
    x_min: number;
    x_max: number;
    z_min: number;
    z_max: number;
    min_spl_db: number;
    max_spl_db: number;
    uniformity_span_db: number;
    room_constant_m2: number;
    total_spl_grid: number[][];
    direct_only_spl_grid: number[][];
  };
  feedback_risk: {
    classification: string;
    disclaimer: string;
    pairs: Array<{
      speaker_id: string;
      speaker_name: string;
      microphone_id: string;
      microphone_name: string;
      distance_m: number;
      worst_octave_band_hz: number;
      peak_relative_loop_db: number;
      risk_score: number;
      risk_level: "low" | "moderate" | "high";
      band_risks: Array<{ frequency_hz: number; relative_loop_gain_db: number }>;
    }>;
  };
  rir: {
    classification: string;
    sample_rate: number;
    duration_s: number;
    edt_s?: number | null;
    t20_s?: number | null;
    t30_s?: number | null;
    waveform: Array<{ time_ms: number; amplitude: number }>;
    edc: Array<{ time_ms: number; db: number }>;
    waterfall: Array<Record<string, number>>;
  };
}

export interface ReflectionPath {
  id: string;
  order: number;
  category: string;
  surface_names: string[];
  points: [number, number, number][];
  distance_m: number;
  arrival_ms: number;
  relative_delay_ms: number;
  spl_db: number;
  received_db: number;
  relative_db: number;
}

export interface LiveRirMetadata {
  classification: string;
  quality: SimulationQuality;
  sample_rate: number;
  channels?: number;
  num_samples: number;
  duration_s: number;
  speaker_count: number;
  silent?: boolean;
  receiver_mode?: "microphone" | "human_listener";
  rir_energy_norm: number;
  midband_eyring_rt60_s: number;
  edt_s?: number | null;
  t20_s?: number | null;
  t30_s?: number | null;
  volume_m3: number;
  cache_hit: boolean;
  backend_ms: number;
  source: "python_backend" | "worker_fallback";
}

export type SelectionTarget =
  | { kind: "room" }
  | { kind: "wall"; id: string }
  | { kind: "floor" }
  | { kind: "ceiling" }
  | { kind: "object"; id: string }
  | { kind: "speaker"; id: string }
  | { kind: "microphone"; id: string }
  | { kind: "opening"; id: string };
