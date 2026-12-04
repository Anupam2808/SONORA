import React from "react";
import { X } from "lucide-react";
import { useSonoraStore } from "../store/useSonoraStore";
import type { RoomShape, SimulationQuality } from "../types/sonora";
import { fromDisplayLength, lengthUnitLabel, toDisplayLength } from "../utils/units";

export const ConfigModals: React.FC = () => {
  const {
    project,
    showRoomConfigModal,
    showSimSettingsModal,
    setModal,
    mutateProject,
    rebuildRoomShape,
    setUnits,
    runSimulation,
  } = useSonoraStore();

  if (!project) return null;
  const uLabel = lengthUnitLabel(project.units);

  return (
    <>
      {showRoomConfigModal && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12151c] border border-[#2a3142] rounded-lg shadow-2xl p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-[#232938] pb-2">
              <span className="text-sm font-semibold text-slate-100">Room Geometry Configuration</span>
              <button onClick={() => setModal("roomConfig", false)} className="text-slate-400 hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Units</span>
                <select
                  value={project.units}
                  onChange={(e) => setUnits(e.target.value as any)}
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5"
                >
                  <option value="metric">Metric (m, m², m³)</option>
                  <option value="imperial">Imperial (ft, ft², ft³)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Room Shape</span>
                <select
                  value={project.room.shape}
                  onChange={(e) =>
                    rebuildRoomShape(
                      e.target.value as RoomShape,
                      project.room.width,
                      project.room.length,
                      project.room.height
                    )
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5"
                >
                  <option value="rectangular">Rectangular</option>
                  <option value="square">Square</option>
                  <option value="l_shaped">L-Shaped</option>
                  <option value="polygonal">Polygonal (Splayed)</option>
                  <option value="circular">Circular</option>
                  <option value="irregular">Irregular</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Width ({uLabel})</span>
                <input
                  type="number"
                  step={0.5}
                  value={toDisplayLength(project.room.width, project.units)}
                  onChange={(e) =>
                    rebuildRoomShape(
                      project.room.shape,
                      Math.max(1.5, fromDisplayLength(Number(e.target.value), project.units)),
                      project.room.length,
                      project.room.height
                    )
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Length ({uLabel})</span>
                <input
                  type="number"
                  step={0.5}
                  value={toDisplayLength(project.room.length, project.units)}
                  onChange={(e) =>
                    rebuildRoomShape(
                      project.room.shape,
                      project.room.width,
                      Math.max(1.5, fromDisplayLength(Number(e.target.value), project.units)),
                      project.room.height
                    )
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Height ({uLabel})</span>
                <input
                  type="number"
                  step={0.25}
                  value={toDisplayLength(project.room.height, project.units)}
                  onChange={(e) =>
                    rebuildRoomShape(
                      project.room.shape,
                      project.room.width,
                      project.room.length,
                      Math.max(1.8, fromDisplayLength(Number(e.target.value), project.units))
                    )
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Ceiling Profile</span>
                <select
                  value={project.room.ceiling_shape}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.room.ceiling_shape = e.target.value as any;
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5"
                >
                  <option value="flat">Flat</option>
                  <option value="pitched">Pitched</option>
                  <option value="vaulted">Vaulted</option>
                  <option value="coffered">Coffered</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Floor Elevation ({uLabel})</span>
                <input
                  type="number"
                  step={0.1}
                  value={toDisplayLength(project.room.floor_elevation, project.units)}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.room.floor_elevation = fromDisplayLength(Number(e.target.value), project.units);
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setModal("roomConfig", false)}
                className="px-4 py-1.5 rounded bg-sky-600/30 border border-sky-500/50 text-sky-100"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showSimSettingsModal && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12151c] border border-[#2a3142] rounded-lg shadow-2xl p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-[#232938] pb-2">
              <span className="text-sm font-semibold text-slate-100">Acoustic Simulation Settings</span>
              <button onClick={() => setModal("simSettings", false)} className="text-slate-400 hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Simulation Accuracy Tier</span>
              <select
                value={project.acoustic_settings.quality}
                onChange={(e) =>
                  mutateProject((p) => {
                    p.acoustic_settings.quality = e.target.value as SimulationQuality;
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5"
              >
                <option value="fast">FAST (Direct sound + simplified early reflections)</option>
                <option value="balanced">BALANCED (Early reflections + approx absorption + late tail)</option>
                <option value="accurate">ACCURATE (Detailed ISM + frequency-dependent materials)</option>
                <option value="high_quality">HIGH QUALITY (Refined long RIR + dense ray tracing)</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Air Temperature (°C)</span>
                <input
                  type="number"
                  step={1}
                  min={-10}
                  max={45}
                  value={project.acoustic_settings.temperature_c}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.acoustic_settings.temperature_c = Number(e.target.value);
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Relative Humidity (%)</span>
                <input
                  type="number"
                  step={5}
                  min={5}
                  max={100}
                  value={project.acoustic_settings.humidity_pct}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.acoustic_settings.humidity_pct = Number(e.target.value);
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Max Reflection Order</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={project.acoustic_settings.max_reflection_order}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.acoustic_settings.max_reflection_order = Math.max(0, Math.min(5, Number(e.target.value)));
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Receiver Plane Height (m)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.3}
                  max={6}
                  value={project.acoustic_settings.receiver_plane_height_m}
                  onChange={(e) =>
                    mutateProject((p) => {
                      p.acoustic_settings.receiver_plane_height_m = Number(e.target.value);
                    })
                  }
                  className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
                />
              </label>
            </div>

            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={project.acoustic_settings.air_absorption_enabled}
                onChange={(e) =>
                  mutateProject((p) => {
                    p.acoustic_settings.air_absorption_enabled = e.target.checked;
                  })
                }
                className="accent-sky-500"
              />
              <span>Enable ISO 9613-1 frequency-dependent air absorption</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => {
                  setModal("simSettings", false);
                  void runSimulation();
                }}
                className="px-4 py-1.5 rounded bg-emerald-600/30 border border-emerald-500/50 text-emerald-100"
              >
                Apply &amp; Re-Simulate
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
