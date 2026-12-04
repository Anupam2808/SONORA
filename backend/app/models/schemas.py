"""Unified Pydantic schemas for SONORA acoustic engineering platform.

Every room element, acoustic material, speaker, microphone, DSP chain,
and simulation result shares this canonical data model.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field, field_validator


OctaveBandKey = Literal["125", "250", "500", "1000", "2000", "4000", "8000"]
UnitSystem = Literal["metric", "imperial"]
RoomShape = Literal["rectangular", "square", "circular", "l_shaped", "polygonal", "irregular"]
CeilingShape = Literal["flat", "pitched", "vaulted", "coffered"]
SimulationQuality = Literal[
    "fast",
    "balanced",
    "accurate",
    "high_quality",
    "preview",
    "high_accuracy",
]
PolarPattern = Literal["omni", "cardioid", "supercardioid", "hypercardioid", "figure8"]
SpeakerType = Literal[
    "point_source",
    "pa",
    "line_array",
    "subwoofer",
    "coaxial",
    "stage_monitor",
    "ceiling",
]
MicType = Literal[
    "dynamic",
    "condenser",
    "lavalier",
    "shotgun",
    "boundary",
    "measurement",
]


class Point2D(BaseModel):
    x: float
    y: float


class Point3D(BaseModel):
    x: float
    y: float  # vertical height in meters (Y-up in Three.js, mapped cleanly to Z-up in physics)
    z: float


class OctaveCoefficients(BaseModel):
    """Frequency-dependent values at standard octave bands (125 Hz - 8 kHz)."""

    hz_125: float = Field(0.1, alias="125", ge=0.0, le=1.0)
    hz_250: float = Field(0.1, alias="250", ge=0.0, le=1.0)
    hz_500: float = Field(0.1, alias="500", ge=0.0, le=1.0)
    hz_1000: float = Field(0.1, alias="1000", ge=0.0, le=1.0)
    hz_2000: float = Field(0.1, alias="2000", ge=0.0, le=1.0)
    hz_4000: float = Field(0.1, alias="4000", ge=0.0, le=1.0)
    hz_8000: float = Field(0.1, alias="8000", ge=0.0, le=1.0)

    model_config = {"populate_by_name": True}

    def as_dict(self) -> Dict[int, float]:
        return {
            125: self.hz_125,
            250: self.hz_250,
            500: self.hz_500,
            1000: self.hz_1000,
            2000: self.hz_2000,
            4000: self.hz_4000,
            8000: self.hz_8000,
        }


class AcousticMaterial(BaseModel):
    """Documented acoustic material with frequency-dependent absorption and scattering."""

    id: str
    name: str
    category: Literal["hard", "soft", "treatment", "custom"]
    thickness_mm: float = Field(25.0, ge=0.1)
    absorption: OctaveCoefficients
    scattering: float = Field(0.1, ge=0.0, le=0.99)
    surface_density_kg_m2: Optional[float] = Field(default=None, ge=0.0)
    mounting: str = "Direct / rigid backing"
    description: str = ""
    reference: str = "Illustrative engineering estimate based on standard acoustic tables"
    is_illustrative: bool = True
    color_hex: str = "#64748b"


class WallSegment(BaseModel):
    id: str
    name: str = "Wall"
    start: Point2D
    end: Point2D
    height: float = Field(3.5, gt=0.5, le=50.0)
    thickness: float = Field(0.2, gt=0.02, le=2.0)
    material_id: str = "painted_concrete"
    scattering_override: Optional[float] = Field(default=None, ge=0.0, le=0.99)


class WallOpening(BaseModel):
    id: str
    kind: Literal["door", "window", "opening"]
    wall_id: str
    offset_along_wall: float = Field(0.5, ge=0.0, le=1.0)  # normalized 0..1 along wall
    width: float = Field(1.0, gt=0.2, le=20.0)
    height: float = Field(2.1, gt=0.2, le=20.0)
    sill_height: float = Field(0.0, ge=0.0, le=20.0)
    material_id: str = "wood_door_solid"
    is_open: bool = False
    glazing_type: Literal["single", "double", "acoustic_laminated", "solid_door", "open_portal"] = "double"
    thickness_mm: float = Field(24.0, ge=1.0, le=500.0)
    frame_type: str = "aluminum"
    transmission_loss_db: float = Field(28.0, ge=0.0, le=70.0)
    adjacent_space_rt60_s: Optional[float] = Field(default=None, ge=0.1, le=6.0)


class RoomGeometry(BaseModel):
    shape: RoomShape = "rectangular"
    width: float = Field(8.0, gt=1.0, le=200.0)   # X span (m)
    length: float = Field(10.0, gt=1.0, le=200.0) # Z span in 3D / Y in 2D floor plan (m)
    height: float = Field(3.5, gt=1.5, le=60.0)   # Y height (m)
    wall_thickness: float = Field(0.2, gt=0.02, le=2.0)
    ceiling_shape: CeilingShape = "flat"
    ceiling_peak_height: Optional[float] = Field(default=None, gt=1.5, le=70.0)
    floor_elevation: float = Field(0.0, ge=-10.0, le=20.0)
    polygon: List[Point2D] = Field(default_factory=list)
    walls: List[WallSegment] = Field(default_factory=list)
    openings: List[WallOpening] = Field(default_factory=list)
    floor_material_id: str = "hardwood_floor"
    ceiling_material_id: str = "gypsum_board"


class SceneObject(BaseModel):
    """Architectural element, furniture, audience group, or mounted acoustic treatment."""

    id: str
    name: str
    category: Literal[
        "structure",
        "furniture",
        "audience",
        "treatment",
        "console",
        "stand",
    ]
    kind: str  # e.g., pillar, beam, stage, platform, balcony, seating, table, curtain, carpet, acoustic_panel, bass_trap, diffuser, audience_row
    position: Point3D
    rotation_deg: Point3D = Field(default_factory=lambda: Point3D(x=0.0, y=0.0, z=0.0))
    dimensions: Point3D = Field(default_factory=lambda: Point3D(x=1.0, y=1.0, z=1.0))  # width, height, depth
    material_id: str = "upholstered_seating"
    participates_in_acoustics: bool = True
    surface_area_m2_override: Optional[float] = None
    count: int = Field(1, ge=1, le=2000)
    metadata: Dict[str, Any] = Field(default_factory=dict)


class SpeakerDevice(BaseModel):
    id: str
    name: str
    manufacturer: str = "Generic Acoustic"
    model: str = "PS-12"
    speaker_type: SpeakerType = "point_source"
    position: Point3D
    azimuth_deg: float = Field(0.0, ge=-360.0, le=360.0)  # 0 = +Z, 90 = +X
    elevation_deg: float = Field(0.0, ge=-90.0, le=90.0)
    roll_deg: float = Field(0.0, ge=-180.0, le=180.0)
    sensitivity_db_1w1m: float = Field(96.0, ge=60.0, le=130.0)
    max_spl_db: float = Field(124.0, ge=75.0, le=155.0)
    power_watts: float = Field(400.0, gt=1.0, le=20000.0)
    gain_db: float = Field(0.0, ge=-60.0, le=24.0)
    delay_ms: float = Field(0.0, ge=0.0, le=500.0)
    polarity_invert: bool = False
    muted: bool = False
    signal_bus: Literal["main_LR", "ch_1", "ch_2", "sub_lfe"] = "main_LR"
    coverage_h_deg: float = Field(90.0, gt=5.0, le=360.0)
    coverage_v_deg: float = Field(60.0, gt=5.0, le=360.0)
    freq_min_hz: float = Field(55.0, ge=15.0, le=5000.0)
    freq_max_hz: float = Field(18000.0, ge=80.0, le=24000.0)
    freq_response_db: Dict[str, float] = Field(
        default_factory=lambda: {
            "125": -2.0,
            "250": 0.0,
            "500": 0.0,
            "1000": 0.0,
            "2000": 0.5,
            "4000": 0.0,
            "8000": -1.5,
        }
    )
    directivity_model: str = "simplified_cardioid_cone"
    enabled: bool = True


class MicrophoneDevice(BaseModel):
    id: str
    name: str
    manufacturer: str = "Generic Transducer"
    model: str = "M-Cardioid"
    mic_type: MicType = "condenser"
    position: Point3D
    azimuth_deg: float = Field(180.0, ge=-360.0, le=360.0)
    elevation_deg: float = Field(0.0, ge=-90.0, le=90.0)
    polar_pattern: PolarPattern = "cardioid"
    sensitivity_mv_pa: float = Field(12.0, gt=0.1, le=200.0)
    gain_db: float = Field(0.0, ge=-40.0, le=60.0)
    freq_response_db: Dict[str, float] = Field(
        default_factory=lambda: {
            "125": -1.0,
            "250": 0.0,
            "500": 0.0,
            "1000": 0.5,
            "2000": 1.5,
            "4000": 2.0,
            "8000": 0.5,
        }
    )
    proximity_effect_enabled: bool = True
    receiver_mode: Literal["microphone", "human_listener"] = "human_listener"
    head_azimuth_offset_deg: float = Field(0.0, ge=-180.0, le=180.0)
    is_foh: bool = False
    locked: bool = False
    visible: bool = True
    muted: bool = False
    enabled: bool = True


class AcousticSettings(BaseModel):
    temperature_c: float = Field(20.0, ge=-20.0, le=50.0)
    humidity_pct: float = Field(50.0, ge=5.0, le=100.0)
    pressure_kpa: float = Field(101.325, ge=70.0, le=110.0)
    air_absorption_enabled: bool = True
    quality: SimulationQuality = "balanced"
    max_reflection_order: int = Field(2, ge=0, le=5)
    ray_count: int = Field(800, ge=50, le=5000)
    sample_rate: int = Field(44100)
    target_rt60_s: Optional[float] = Field(default=None, ge=0.05, le=10.0)
    receiver_plane_height_m: float = Field(1.2, ge=0.2, le=10.0)


class DSPEffectNode(BaseModel):
    id: str
    type: Literal[
        "highpass",
        "lowpass",
        "eq",
        "gate",
        "compressor",
        "reverb",
        "delay",
        "limiter",
        "expander",
        "saturation",
        "chorus",
        "flanger",
        "deesser",
    ]
    label: str
    enabled: bool = True
    params: Dict[str, Any] = Field(default_factory=dict)


class DSPChainConfig(BaseModel):
    routing_mode: Literal["dsp_then_room", "room_then_dsp", "dsp_room_dsp"] = "dsp_then_room"
    effects: List[DSPEffectNode] = Field(default_factory=list)


class AudioAssetRef(BaseModel):
    id: str
    name: str
    kind: Literal["source", "recording", "impulse_response"] = "source"
    filename: str
    sample_rate: int = 44100
    duration_s: float = 0.0
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class MeasurementRecord(BaseModel):
    id: str
    name: str
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    calibrated_spl: bool = False
    calibration_note: str = "Uncalibrated browser microphone capture (relative levels only)."
    sample_rate: int = 44100
    sweep_start_hz: float = 50.0
    sweep_end_hz: float = 12000.0
    sweep_duration_s: float = 3.0
    estimated_rt60_s: Optional[float] = None
    rt60_by_band: Dict[str, Optional[float]] = Field(default_factory=dict)
    noise_floor_dbfs: Optional[float] = None
    peak_dbfs: Optional[float] = None
    audio_asset_id: Optional[str] = None
    ir_asset_id: Optional[str] = None


class ProjectDocument(BaseModel):
    schema_version: str = "1.0.0"
    id: str
    name: str = "Untitled Acoustic Studio"
    description: str = ""
    preset_id: Optional[str] = None
    units: UnitSystem = "metric"
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    room: RoomGeometry
    objects: List[SceneObject] = Field(default_factory=list)
    speakers: List[SpeakerDevice] = Field(default_factory=list)
    microphones: List[MicrophoneDevice] = Field(default_factory=list)
    acoustic_settings: AcousticSettings = Field(default_factory=AcousticSettings)
    dsp_chain: DSPChainConfig = Field(default_factory=DSPChainConfig)
    audio_assets: List[AudioAssetRef] = Field(default_factory=list)
    measurements: List[MeasurementRecord] = Field(default_factory=list)


class SimulationRequest(BaseModel):
    project: ProjectDocument
    include_spl_map: bool = True
    include_modes: bool = True
    include_reflections: bool = True
    include_rir: bool = True
    selected_speaker_id: Optional[str] = None
    selected_microphone_id: Optional[str] = None
    frequency_hz: float = Field(1000.0, ge=20.0, le=20000.0)


class RoomGenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=2000)
    units: Optional[UnitSystem] = None


class OptimizeRequest(BaseModel):
    project: ProjectDocument
    objective: Literal["clear_speech", "music_warmth", "studio_control", "home_cinema"] = "clear_speech"
    target_rt60_s: Optional[float] = Field(default=None, ge=0.1, le=5.0)
    budget_tier: Literal["low", "medium", "high"] = "medium"
    listener_count: int = Field(20, ge=1, le=2000)
    allow_dimension_tuning: bool = False
