import React, { useState } from "react";
import {
  Eye,
  Grid,
  Layers,
  Magnet,
  Maximize2,
  Move,
  RotateCw,
  Ruler,
  Trash2,
} from "lucide-react";
import { useSonoraStore, type CameraPreset, type LayerVisibility, type ViewMode } from "../store/useSonoraStore";
import { FloorPlan2D } from "./FloorPlan2D";
import { Room3DScene } from "./Room3DScene";

export const ViewportWorkspace: React.FC = () => {
  const {
    viewMode,
    setViewMode,
    cameraPreset,
    setCameraPreset,
    transformMode,
    setTransformMode,
    snapToGrid,
    setSnapToGrid,
    measureToolActive,
    setMeasureToolActive,
    layers,
    toggleLayer,
    selection,
    deleteSelected,
    simulation,
  } = useSonoraStore();

  const [showLayers, setShowLayers] = useState(false);

  const canDelete =
    selection.kind === "object" ||
    selection.kind === "speaker" ||
    selection.kind === "microphone" ||
    selection.kind === "opening";

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0b0d11]">
      {/* Viewport Toolbar */}
      <div className="h-9 bg-[#141821] border-b border-[#232938] px-2.5 flex items-center justify-between gap-2 shrink-0">
        {/* View Mode + Camera Presets */}
        <div className="flex items-center gap-1.5">
          <div className="flex rounded bg-[#0e1118] border border-[#232938] p-0.5 text-[11px]">
            {(["3d", "2d", "split"] as ViewMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={`px-2 py-0.5 rounded uppercase font-medium ${
                  viewMode === m ? "bg-sky-600/30 text-sky-200" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          {viewMode !== "2d" && (
            <div className="flex items-center gap-0.5 border-l border-[#232938] pl-2 text-[11px]">
              {(
                [
                  ["perspective", "Persp"],
                  ["top", "Top"],
                  ["front", "Front"],
                  ["side", "Side"],
                  ["ortho", "Ortho"],
                ] as Array<[CameraPreset, string]>
              ).map(([preset, label]) => (
                <button
                  key={preset}
                  onClick={() => setCameraPreset(preset)}
                  className={`px-2 py-0.5 rounded ${
                    cameraPreset === preset
                      ? "bg-[#232b3d] text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Manipulation & Tools */}
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-0.5 bg-[#0e1118] border border-[#232938] rounded p-0.5">
            <button
              onClick={() => setTransformMode("translate")}
              className={`p-1 rounded ${transformMode === "translate" ? "bg-sky-600/30 text-sky-200" : "text-slate-400"}`}
              title="Move Tool"
            >
              <Move className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setTransformMode("rotate")}
              className={`p-1 rounded ${transformMode === "rotate" ? "bg-sky-600/30 text-sky-200" : "text-slate-400"}`}
              title="Rotate Tool"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setTransformMode("scale")}
              className={`p-1 rounded ${transformMode === "scale" ? "bg-sky-600/30 text-sky-200" : "text-slate-400"}`}
              title="Scale Tool"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={() => setSnapToGrid(!snapToGrid)}
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 ${
              snapToGrid
                ? "bg-sky-600/20 border-sky-500/40 text-sky-200"
                : "bg-[#181c26] border-[#283042] text-slate-400"
            }`}
            title="Snap to Grid (0.25m)"
          >
            <Magnet className="w-3 h-3" />
            <span>Snap</span>
          </button>

          <button
            onClick={() => setMeasureToolActive(!measureToolActive)}
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 ${
              measureToolActive
                ? "bg-amber-600/25 border-amber-500/50 text-amber-200"
                : "bg-[#181c26] border-[#283042] text-slate-400"
            }`}
            title="2-Point Distance & Time-of-Flight Measurement Tool (2D)"
          >
            <Ruler className="w-3 h-3" />
            <span>Measure</span>
          </button>

          {canDelete && (
            <button
              onClick={deleteSelected}
              className="px-2 py-1 rounded bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 text-[11px] flex items-center gap-1"
              title="Delete Selected Item"
            >
              <Trash2 className="w-3 h-3" />
              <span>Delete</span>
            </button>
          )}

          <div className="relative">
            <button
              onClick={() => setShowLayers((v) => !v)}
              className="px-2 py-1 rounded bg-[#181c26] border border-[#283042] text-slate-300 text-[11px] flex items-center gap-1"
            >
              <Layers className="w-3 h-3 text-sky-400" />
              <span>Layers</span>
            </button>
            {showLayers && (
              <div
                className="absolute right-0 mt-1 w-48 bg-[#161a24] border border-[#2b3245] rounded shadow-xl p-2 z-40 space-y-1 text-xs"
                onMouseLeave={() => setShowLayers(false)}
              >
                {(
                  [
                    ["walls", "Walls & Ceiling"],
                    ["furniture", "Objects & Treatment"],
                    ["equipment", "Speakers & Mics"],
                    ["directivityCones", "Polar / Coverage Cones"],
                    ["rays", "Reflection Rays"],
                    ["splHeatmap", "SPL Heatmap"],
                    ["roomModes", "3D Mode Lattice"],
                    ["grid", "Reference Grid"],
                  ] as Array<[keyof LayerVisibility, string]>
                ).map(([k, lbl]) => (
                  <label key={k} className="flex items-center gap-2 px-1 py-0.5 hover:bg-[#1f2533] rounded cursor-pointer">
                    <input
                      type="checkbox"
                      checked={layers[k]}
                      onChange={() => toggleLayer(k)}
                      className="accent-sky-500"
                    />
                    <span className="text-slate-200">{lbl}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Viewport Area */}
      <div className="flex-1 flex min-h-0 relative">
        {viewMode === "3d" && <Room3DScene />}
        {viewMode === "2d" && <FloorPlan2D />}
        {viewMode === "split" && (
          <div className="flex-1 flex min-h-0">
            <div className="w-1/2 border-r border-[#232938] relative">
              <FloorPlan2D />
            </div>
            <div className="w-1/2 relative">
              <Room3DScene />
            </div>
          </div>
        )}

        {/* SPL Heatmap Legend */}
        {layers.splHeatmap && simulation?.spl_map && (
          <div className="absolute top-2 right-2 bg-[#11141c]/90 border border-[#252c3d] rounded px-2.5 py-1.5 text-[10px] font-mono pointer-events-none">
            <div className="text-slate-400 mb-1">
              SPL @ {simulation.spl_map.frequency_hz} Hz (y={simulation.spl_map.plane_height_m}m)
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-sky-300">{simulation.spl_map.min_spl_db}</span>
              <div
                className="w-24 h-2 rounded"
                style={{
                  background: "linear-gradient(90deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444)",
                }}
              />
              <span className="text-rose-300">{simulation.spl_map.max_spl_db} dB</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
