import React, { useEffect, useState } from "react";
import {
  AudioWaveform,
  Box,
  Camera,
  Download,
  FolderOpen,
  Mic,
  Play,
  Radio,
  Redo2,
  Save,
  Sliders,
  Sparkles,
  Square,
  Undo2,
} from "lucide-react";
import { sonoraApi } from "../api/client";
import { liveAuditionEngine, type TransportState } from "../audio/liveAuditionEngine";
import { useSonoraStore } from "../store/useSonoraStore";
import { exportRoomDesign } from "../utils/exportDesign";

export const TopNav: React.FC = () => {
  const {
    project,
    isDirty,
    saving,
    undoStack,
    redoStack,
    simRunning,
    simulation,
    liveSimStatus,
    mutateProject,
    saveProject,
    undo,
    redo,
    runSimulation,
    cancelSimulation,
    captureComparison,
    setActiveBottomTab,
    setModal,
    addLog,
  } = useSonoraStore();

  const [showExportMenu, setShowExportMenu] = useState(false);
  const [liveTransport, setLiveTransport] = useState<TransportState>(() =>
    liveAuditionEngine.getTransportState()
  );

  useEffect(() => {
    return liveAuditionEngine.subscribe(() => {
      setLiveTransport(liveAuditionEngine.getTransportState());
    });
  }, []);

  const handleExportJson = () => {
    if (!project) return;
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name.replace(/\s+/g, "_").toLowerCase()}.sonora.json`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
    addLog("info", "Exported versioned SONORA project JSON.");
  };

  const handleExportRirWav = async () => {
    if (!project) return;
    try {
      const blob = await sonoraApi.downloadRirWav(project);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${project.name.replace(/\s+/g, "_").toLowerCase()}_rir.wav`;
      a.click();
      URL.revokeObjectURL(url);
      addLog("info", "Exported simulated Room Impulse Response WAV.");
    } catch (e) {
      addLog("error", `RIR WAV export failed: ${(e as Error).message}`);
    }
    setShowExportMenu(false);
  };

  return (
    <header className="h-12 bg-[#11141c] border-b border-[#232938] px-3 flex items-center justify-between gap-2 shrink-0 z-30">
      {/* Brand + Project Name */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 pr-3 border-r border-[#232938]">
          <div className="w-7 h-7 rounded bg-sky-500/15 border border-sky-400/40 flex items-center justify-center text-sky-400">
            <AudioWaveform className="w-4 h-4" />
          </div>
          <div className="leading-tight">
            <div className="text-xs font-bold tracking-widest text-slate-100">SONORA</div>
            <div className="text-[9px] text-slate-400 tracking-wide hidden xl:block">
              ACOUSTIC STUDIO
            </div>
          </div>
        </div>

        {project && (
          <div className="flex items-center gap-2 min-w-0">
            <input
              type="text"
              value={project.name}
              onChange={(e) =>
                mutateProject((p) => {
                  p.name = e.target.value;
                }, false)
              }
              className="bg-[#181c26] border border-[#283042] focus:border-sky-500 rounded px-2 py-1 text-xs font-medium text-slate-100 w-48 truncate outline-none"
              title="Project Name"
            />
            {isDirty && (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30"
                title="Unsaved changes"
              >
                Modified
              </span>
            )}
          </div>
        )}
      </div>

      {/* Center Action Bar */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => setModal("project", true)}
          className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
          title="Open, New, Templates, Revision History"
        >
          <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
          <span>Projects</span>
        </button>

        <button
          onClick={() => void saveProject("Manual save")}
          disabled={!project || saving}
          className="px-2.5 py-1.5 rounded bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-xs text-sky-200 flex items-center gap-1.5 disabled:opacity-40"
          title="Save Project (SQLite)"
        >
          <Save className="w-3.5 h-3.5" />
          <span>{saving ? "Saving..." : "Save"}</span>
        </button>

        <div className="flex items-center border-l border-r border-[#232938] px-1.5 mx-0.5 gap-1">
          <button
            onClick={undo}
            disabled={!undoStack.length}
            className="p-1.5 rounded hover:bg-[#1e2431] text-slate-300 disabled:opacity-30"
            title="Undo"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={redo}
            disabled={!redoStack.length}
            className="p-1.5 rounded hover:bg-[#1e2431] text-slate-300 disabled:opacity-30"
            title="Redo"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          onClick={() => setModal("roomConfig", true)}
          className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
        >
          <Box className="w-3.5 h-3.5 text-emerald-400" />
          <span>Room Config</span>
        </button>

        <button
          onClick={() => setModal("generator", true)}
          className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          <span>Auto-Gen / Optimize</span>
        </button>

        <button
          onClick={() => setModal("testing", true)}
          className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
        >
          <Mic className="w-3.5 h-3.5 text-rose-400" />
          <span>Audio Testing</span>
        </button>

        <button
          onClick={() => setModal("simSettings", true)}
          className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
        >
          <Sliders className="w-3.5 h-3.5 text-slate-400" />
          <span>Sim Settings</span>
        </button>
      </div>

      {/* Right Simulation Status & Export */}
      <div className="flex items-center gap-2">
        {simulation && (
          <div className="hidden 2xl:flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-300 bg-[#181c26] border border-[#283042] px-2.5 py-1 rounded">
            <span>V={simulation.geometry.volume_m3}m³</span>
            <span className="text-slate-600">|</span>
            <span className="text-sky-300">Eyring RT60={simulation.reverberation.midband_eyring_rt60_s}s</span>
            <span className="text-slate-600">|</span>
            <span>c={simulation.reverberation.speed_of_sound_mps}m/s</span>
          </div>
        )}

        <button
          onClick={() => setActiveBottomTab("live_audition")}
          className={`px-2 py-1.5 rounded border text-xs flex items-center gap-1.5 ${
            liveTransport === "playing"
              ? "bg-emerald-600/25 border-emerald-400/60 text-emerald-200"
              : "bg-[#181c26] hover:bg-[#212735] border-[#283042] text-slate-300"
          }`}
          title="Open Live Room Auditioning Engine"
        >
          <Radio className={`w-3.5 h-3.5 ${liveTransport === "playing" ? "text-emerald-400 animate-pulse" : "text-sky-400"}`} />
          <span>{liveTransport === "playing" ? (liveSimStatus === "computing_python" || liveSimStatus === "computing_fast" ? "Live: Updating" : "Live: Playing") : "Live Audio"}</span>
        </button>

        {simRunning ? (
          <button
            onClick={cancelSimulation}
            className="px-2.5 py-1.5 rounded bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-1.5"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Cancel</span>
          </button>
        ) : (
          <button
            onClick={() => void runSimulation()}
            className="px-2.5 py-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-xs text-emerald-200 flex items-center gap-1.5"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>Simulate</span>
          </button>
        )}

        <button
          onClick={() => captureComparison()}
          disabled={!simulation}
          className="p-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-slate-300 disabled:opacity-40"
          title="Capture Snapshot for Room Comparison"
        >
          <Camera className="w-3.5 h-3.5" />
        </button>

        <div className="relative">
          <button
            onClick={() => setShowExportMenu((v) => !v)}
            className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#212735] border border-[#283042] text-xs text-slate-200 flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" />
            <span>Export</span>
          </button>
          {showExportMenu && (
            <div
              className="absolute right-0 mt-1 w-52 bg-[#161a24] border border-[#2b3245] rounded shadow-xl py-1 z-50 text-xs"
              onMouseLeave={() => setShowExportMenu(false)}
            >
              <button
                onClick={handleExportJson}
                className="w-full text-left px-3 py-2 hover:bg-[#222838] text-slate-200"
              >
                Export Project (.sonora.json)
              </button>
              <button
                onClick={() => void handleExportRirWav()}
                className="w-full text-left px-3 py-2 hover:bg-[#222838] text-slate-200 border-b border-[#232938]"
              >
                Export Simulated RIR (.wav)
              </button>
              {(
                [
                  ["2d", "png", "Export 2D Floor Plan (.png)"],
                  ["2d", "pdf", "Export 2D Floor Plan (.pdf)"],
                  ["3d", "png", "Export 3D Room View (.png)"],
                  ["3d", "pdf", "Export 3D Room View (.pdf)"],
                ] as const
              ).map(([target, format, label]) => (
                <button
                  key={`${target}_${format}`}
                  onClick={async () => {
                    if (!project) return;
                    try {
                      await exportRoomDesign({ target, format, project, simulation });
                      addLog("info", `Exported ${target.toUpperCase()} room design as ${format.toUpperCase()}.`);
                    } catch (e) {
                      addLog("error", `Export failed: ${(e as Error).message}`);
                    }
                    setShowExportMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-[#222838] text-slate-200"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
