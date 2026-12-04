import React, { useState } from "react";
import { Sparkles, Wand2, X } from "lucide-react";
import { sonoraApi } from "../api/client";
import { useSonoraStore } from "../store/useSonoraStore";

export const RoomGeneratorModal: React.FC = () => {
  const { showGeneratorModal, setModal, project, setProject, runSimulation, addLog } = useSonoraStore();
  const [tab, setTab] = useState<"generate" | "optimize">("generate");

  const [prompt, setPrompt] = useState(
    "Generate a 40 ft x 20 ft church hall with a 12 ft ceiling, a stage at the front, concrete walls, tiled flooring, a metal roof and seating for 100 people."
  );
  const [generating, setGenerating] = useState(false);
  const [genSummary, setGenSummary] = useState<any>(null);

  const [objective, setObjective] = useState<"clear_speech" | "music_warmth" | "studio_control" | "home_cinema">("clear_speech");
  const [targetRt, setTargetRt] = useState<number>(0.55);
  const [budgetTier, setBudgetTier] = useState<"low" | "medium" | "high">("medium");
  const [listenerCount, setListenerCount] = useState(60);
  const [allowDimTuning, setAllowDimTuning] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [optResult, setOptResult] = useState<any>(null);

  if (!showGeneratorModal) return null;

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await sonoraApi.generateRoomFromPrompt(prompt);
      setProject(res.project, true);
      setGenSummary(res.summary);
      addLog("info", `Generated editable room "${res.project.name}" from prompt.`);
    } catch (e) {
      addLog("error", `Room generation failed: ${(e as Error).message}`);
    } finally {
      setGenerating(false);
    }
  };

  const handleOptimize = async () => {
    if (!project) return;
    setOptimizing(true);
    try {
      const res = await sonoraApi.optimizeRoom({
        project,
        objective,
        target_rt60_s: targetRt,
        budget_tier: budgetTier,
        listener_count: listenerCount,
        allow_dimension_tuning: allowDimTuning,
      });
      setOptResult(res);
      addLog("info", `Evaluated ${res.candidates.length} acoustic optimization candidates.`);
    } catch (e) {
      addLog("error", `Optimization failed: ${(e as Error).message}`);
    } finally {
      setOptimizing(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[620px] bg-[#12151c] border border-[#2a3142] rounded-lg shadow-2xl flex flex-col overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span className="text-sm font-semibold text-slate-100">Automatic Room Generator &amp; Acoustic Optimizer</span>
            <div className="flex gap-1">
              <button
                onClick={() => setTab("generate")}
                className={`px-2.5 py-1 rounded ${tab === "generate" ? "bg-sky-600/25 text-sky-200 border border-sky-500/40" : "text-slate-400"}`}
              >
                Natural-Language Generator
              </button>
              <button
                onClick={() => setTab("optimize")}
                className={`px-2.5 py-1 rounded ${tab === "optimize" ? "bg-sky-600/25 text-sky-200 border border-sky-500/40" : "text-slate-400"}`}
              >
                Acoustic Optimizer
              </button>
            </div>
          </div>
          <button onClick={() => setModal("generator", false)} className="text-slate-400 hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === "generate" && (
            <>
              <div className="space-y-2">
                <label className="text-slate-300 font-medium block">Describe the room dimensions, shape, materials, stage, and seating:</label>
                <textarea
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="w-full bg-[#181c26] border border-[#283042] focus:border-sky-500 rounded p-2.5 text-xs text-slate-100 outline-none"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    Supports metric (m) and imperial (ft), stages, pillars, windows, seating counts, and materials.
                  </span>
                  <button
                    onClick={() => void handleGenerate()}
                    disabled={generating}
                    className="px-4 py-1.5 rounded bg-sky-600/30 hover:bg-sky-600/40 border border-sky-500/50 text-sky-100 font-semibold flex items-center gap-1.5"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>{generating ? "Generating..." : "Generate Editable 3D Room"}</span>
                  </button>
                </div>
              </div>

              {genSummary && (
                <div className="bg-[#161a24] border border-[#252c3d] rounded p-3 space-y-2">
                  <div className="font-semibold text-emerald-300">Room Generated &amp; Loaded into Editor</div>
                  <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                    <div>Dims: {genSummary.parsed_dimensions_m.width}×{genSummary.parsed_dimensions_m.length}×{genSummary.parsed_dimensions_m.height} m</div>
                    <div>Volume: {genSummary.volume_m3} m³</div>
                    <div>Predicted RT60: {genSummary.predicted_midband_eyring_rt60_s} s (Target {genSummary.target_rt60_s} s)</div>
                  </div>
                  {genSummary.identified_problems.length > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[11px] font-semibold text-amber-300">Identified Acoustic Issues:</div>
                      {genSummary.identified_problems.map((prob: string, i: number) => (
                        <div key={i} className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1">
                          {prob}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === "optimize" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 bg-[#161a24] border border-[#252c3d] rounded p-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-slate-400">Objective</span>
                  <select
                    value={objective}
                    onChange={(e) => setObjective(e.target.value as any)}
                    className="bg-[#11141c] border border-[#283042] rounded px-2 py-1.5 text-xs"
                  >
                    <option value="clear_speech">Clear Speech Intelligibility</option>
                    <option value="studio_control">Studio Control Room</option>
                    <option value="home_cinema">Home Cinema</option>
                    <option value="music_warmth">Music Warmth</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-slate-400">Target RT60 (s)</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0.15}
                    max={3.0}
                    value={targetRt}
                    onChange={(e) => setTargetRt(Number(e.target.value))}
                    className="bg-[#11141c] border border-[#283042] rounded px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-slate-400">Budget Constraint</span>
                  <select
                    value={budgetTier}
                    onChange={(e) => setBudgetTier(e.target.value as any)}
                    className="bg-[#11141c] border border-[#283042] rounded px-2 py-1.5 text-xs"
                  >
                    <option value="low">Low Budget</option>
                    <option value="medium">Medium Budget</option>
                    <option value="high">High Budget</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-slate-400">Listeners</span>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={listenerCount}
                    onChange={(e) => setListenerCount(Number(e.target.value))}
                    className="bg-[#11141c] border border-[#283042] rounded px-2 py-1.5 font-mono"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowDimTuning}
                    onChange={(e) => setAllowDimTuning(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Allow room proportion tuning for modal separation</span>
                </label>
                <button
                  onClick={() => void handleOptimize()}
                  disabled={optimizing || !project}
                  className="px-4 py-1.5 rounded bg-emerald-600/25 hover:bg-emerald-600/35 border border-emerald-500/50 text-emerald-100 font-semibold"
                >
                  {optimizing ? "Evaluating Candidates..." : "Explore Treatment & Placement Candidates"}
                </button>
              </div>

              {optResult && (
                <div className="space-y-2.5">
                  <div className="text-[10px] font-mono text-slate-400 bg-[#10131a] p-2 rounded border border-[#222836]">
                    Objective: {optResult.objective_definition.formula} | Baseline RT60: {optResult.baseline.midband_eyring_rt60_s}s, SPL Span: {optResult.baseline.spl_uniformity_span_db}dB
                  </div>
                  {optResult.candidates.map((c: any, idx: number) => (
                    <div key={idx} className="bg-[#161a24] border border-[#252c3d] rounded p-3 flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sky-300">{c.title}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono">
                            Score {c.objective_score}/100
                          </span>
                        </div>
                        <div className="text-slate-300">{c.summary}</div>
                        <div className="text-[11px] text-amber-300/90">Trade-off: {c.tradeoff}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          RT60(mid): {c.metrics.midband_eyring_rt60_s}s | RT60(125Hz): {c.metrics.rt60_125hz_s}s | SPL Span: {c.metrics.spl_uniformity_span_db}dB | Feedback Risk: {c.metrics.peak_feedback_risk_score}/100
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setProject(c.project, true);
                          void runSimulation();
                          setModal("generator", false);
                        }}
                        className="px-3 py-1.5 rounded bg-sky-600/25 hover:bg-sky-600/40 border border-sky-500/40 text-sky-200 shrink-0"
                      >
                        Apply Design
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
