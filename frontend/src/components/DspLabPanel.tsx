import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Play,
  Plus,
  Square,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import {
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { sonoraApi } from "../api/client";
import {
  computeCombinedEqResponse,
  sharedDspEngine,
  type DspMeterSnapshot,
  type ListeningMode,
} from "../audio/dspEngine";
import { useSonoraStore } from "../store/useSonoraStore";
import type { DSPEffectNode, DSPEffectType } from "../types/sonora";

const AVAILABLE_EFFECTS: Array<{ type: DSPEffectType; label: string; defaults: Record<string, number | string> }> = [
  { type: "highpass", label: "High-Pass Filter", defaults: { frequency: 80, q: 0.707 } },
  { type: "lowpass", label: "Low-Pass Filter", defaults: { frequency: 12000, q: 0.707 } },
  {
    type: "eq",
    label: "Parametric EQ",
    defaults: { low_shelf_freq: 120, low_shelf_gain: 0, mid_freq: 1000, mid_gain: 0, mid_q: 1.2, high_shelf_freq: 6000, high_shelf_gain: 0, notch_freq: 400, notch_gain: 0, notch_q: 4.0 },
  },
  { type: "gate", label: "Noise Gate (Worklet)", defaults: { threshold: -42, attack_ms: 5, hold_ms: 80, release_ms: 180, range_db: -35, hysteresis_db: 4 } },
  { type: "compressor", label: "Compressor", defaults: { threshold: -18, ratio: 3.5, attack_ms: 12, release_ms: 140, knee_db: 6, makeup_db: 2 } },
  { type: "reverb", label: "Artificial DSP Reverb", defaults: { style: "room", decay_s: 1.2, pre_delay_ms: 18, damping: 0.45, mix: 0.2 } },
  { type: "delay", label: "Delay / Echo", defaults: { time_ms: 180, feedback: 0.25, mix: 0.18 } },
  { type: "limiter", label: "Brickwall Limiter", defaults: { threshold: -2, ratio: 20, attack_ms: 1, release_ms: 80, makeup_db: 0 } },
  { type: "deesser", label: "De-Esser", defaults: { frequency: 6500, reduction_db: 4.5 } },
  { type: "saturation", label: "Harmonic Saturation", defaults: { drive: 2.5 } },
  { type: "chorus", label: "Chorus", defaults: { rate_hz: 0.8 } },
  { type: "flanger", label: "Flanger", defaults: { rate_hz: 0.35 } },
];

export const DspLabPanel: React.FC = () => {
  const { project, updateDspEffects, mutateProject, addLog } = useSonoraStore();
  const [selectedFxId, setSelectedFxId] = useState<string | null>(null);
  const [listeningMode, setListeningMode] = useState<ListeningMode>("processed_room");
  const [sampleChoice, setSampleChoice] = useState("speech_formants");
  const [audioLoadedLabel, setAudioLoadedLabel] = useState<string>("None loaded");
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [meters, setMeters] = useState<DspMeterSnapshot>(() => sharedDspEngine.getMeterSnapshot());
  const [newFxType, setNewFxType] = useState<DSPEffectType>("eq");

  const effects = project?.dsp_chain.effects ?? [];
  const routingMode = project?.dsp_chain.routing_mode ?? "dsp_then_room";
  const selectedFx = effects.find((e) => e.id === selectedFxId) ?? effects[0] ?? null;

  const eqCurve = useMemo(() => computeCombinedEqResponse(effects), [effects]);

  useEffect(() => {
    const id = setInterval(() => {
      setIsPlaying(sharedDspEngine.getIsPlaying());
      if (sharedDspEngine.getIsPlaying()) {
        setMeters(sharedDspEngine.getMeterSnapshot());
      }
    }, 90);
    return () => clearInterval(id);
  }, []);

  const loadSampleAndRoomRir = async (sampleId: string) => {
    if (!project) return;
    setLoadingAudio(true);
    try {
      const [dryArr, rirBlob] = await Promise.all([
        sonoraApi.fetchSampleAudio(sampleId),
        sonoraApi.downloadRirWav(project),
      ]);
      const rirArr = await rirBlob.arrayBuffer();
      await sharedDspEngine.loadDryAudioArrayBuffer(dryArr);
      await sharedDspEngine.loadRoomRirArrayBuffer(rirArr);
      setAudioLoadedLabel(`Sample: ${sampleId} + Physical Room RIR`);
      addLog("info", `Loaded dry sample "${sampleId}" and room RIR for real-time Room+DSP audition.`);
    } catch (err) {
      addLog("error", `Audio load failed: ${(err as Error).message}`);
    } finally {
      setLoadingAudio(false);
    }
  };

  const handleUploadWav = async (file: File) => {
    if (!project) return;
    setLoadingAudio(true);
    try {
      const arr = await file.arrayBuffer();
      await sharedDspEngine.loadDryAudioArrayBuffer(arr);
      const rirBlob = await sonoraApi.downloadRirWav(project);
      await sharedDspEngine.loadRoomRirArrayBuffer(await rirBlob.arrayBuffer());
      setAudioLoadedLabel(`Uploaded: ${file.name} + Room RIR`);
      addLog("info", `Loaded "${file.name}" into Web Audio Room+DSP processor.`);
    } catch (err) {
      addLog("error", `WAV upload failed: ${(err as Error).message}`);
    } finally {
      setLoadingAudio(false);
    }
  };

  const handlePlayToggle = async () => {
    if (isPlaying) {
      sharedDspEngine.stop();
      setIsPlaying(false);
      return;
    }
    if (!sharedDspEngine.hasDryBuffer()) {
      await loadSampleAndRoomRir(sampleChoice);
    }
    await sharedDspEngine.play(effects, routingMode, listeningMode);
    setIsPlaying(true);
  };

  const syncChain = (nextEffects: DSPEffectNode[]) => {
    updateDspEffects(nextEffects);
    void sharedDspEngine.rebuildGraphIfPlaying(nextEffects, routingMode, listeningMode);
  };

  const moveEffect = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= effects.length) return;
    const copy = [...effects];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    syncChain(copy);
  };

  const addEffect = () => {
    const tmpl = AVAILABLE_EFFECTS.find((a) => a.type === newFxType);
    if (!tmpl) return;
    const node: DSPEffectNode = {
      id: `fx_${Date.now().toString(36)}`,
      type: tmpl.type,
      label: tmpl.label,
      enabled: true,
      params: { ...tmpl.defaults },
    };
    const next = [...effects, node];
    syncChain(next);
    setSelectedFxId(node.id);
  };

  const updateParam = (fxId: string, key: string, val: number | string) => {
    const next = effects.map((e) =>
      e.id === fxId ? { ...e, params: { ...e.params, [key]: val } } : e
    );
    syncChain(next);
  };

  return (
    <div className="h-full flex gap-3 p-2.5 overflow-hidden text-xs">
      {/* Left: Transport + Room+DSP Routing + A/B Switcher */}
      <div className="w-72 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col gap-2 shrink-0 overflow-y-auto">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
            Room + DSP Audition
          </span>
          <span className="text-[10px] text-slate-400 truncate max-w-[130px]">{audioLoadedLabel}</span>
        </div>

        <div className="flex gap-1.5">
          <select
            value={sampleChoice}
            onChange={(e) => setSampleChoice(e.target.value)}
            className="flex-1 bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
          >
            <option value="speech_formants">Anechoic Speech + Floor Noise</option>
            <option value="acoustic_pluck">Acoustic Plucked Arpeggio</option>
            <option value="clap_burst">Dry Transient Clap Burst</option>
          </select>
          <button
            onClick={() => void loadSampleAndRoomRir(sampleChoice)}
            disabled={loadingAudio}
            className="px-2 py-1 rounded bg-[#1e2432] hover:bg-[#273044] border border-[#2e374b] text-[11px] text-slate-200"
          >
            {loadingAudio ? "..." : "Load"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handlePlayToggle()}
            className={`flex-1 py-1.5 rounded font-medium flex items-center justify-center gap-1.5 border ${
              isPlaying
                ? "bg-rose-600/25 border-rose-500/50 text-rose-200"
                : "bg-emerald-600/25 border-emerald-500/50 text-emerald-200"
            }`}
          >
            {isPlaying ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>{isPlaying ? "Stop Audio" : "Play Room + DSP"}</span>
          </button>

          <label className="px-2 py-1.5 rounded bg-[#181c26] hover:bg-[#222838] border border-[#283042] text-[11px] text-slate-200 cursor-pointer flex items-center gap-1">
            <Upload className="w-3.5 h-3.5 text-sky-400" />
            <span>WAV</span>
            <input
              type="file"
              accept=".wav,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadWav(f);
              }}
            />
          </label>
        </div>

        {/* Synchronized A/B Listening Modes */}
        <div>
          <div className="text-[10px] text-slate-400 mb-1">A/B Comparison Mode (Live Switch)</div>
          <div className="grid grid-cols-2 gap-1 text-[10px]">
            {(
              [
                ["processed_room", "A: DSP + Physical Room"],
                ["dry_bypass", "B: Dry Original"],
                ["room_only", "C: Room Only (No DSP)"],
                ["dsp_only", "D: DSP Only (Anechoic)"],
              ] as Array<[ListeningMode, string]>
            ).map(([mode, lbl]) => (
              <button
                key={mode}
                onClick={() => {
                  setListeningMode(mode);
                  sharedDspEngine.setListeningMode(mode);
                  void sharedDspEngine.rebuildGraphIfPlaying(effects, routingMode, mode);
                }}
                className={`px-1.5 py-1 rounded border text-left truncate ${
                  listeningMode === mode
                    ? "bg-sky-600/25 border-sky-500/50 text-sky-200"
                    : "bg-[#181c26] border-[#252c3d] text-slate-400"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Signal Path Order */}
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-slate-400">Physical vs Electronic Signal Path</span>
          <select
            value={routingMode}
            onChange={(e) => {
              const mode = e.target.value as "dsp_then_room" | "room_then_dsp";
              mutateProject((p) => {
                p.dsp_chain.routing_mode = mode;
              }, false);
              void sharedDspEngine.rebuildGraphIfPlaying(effects, mode, listeningMode);
            }}
            className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-[11px] text-slate-200"
          >
            <option value="dsp_then_room">Source → DSP → Speaker/Room → Mic</option>
            <option value="room_then_dsp">Source → Speaker/Room → Mic → Post-DSP</option>
          </select>
        </label>

        {/* Live Dynamics & Level Meters */}
        <div className="bg-[#10131a] border border-[#232938] rounded p-2 font-mono text-[10px] space-y-1">
          <div className="flex justify-between">
            <span className="text-slate-400">In / Out RMS:</span>
            <span className="text-slate-200">{meters.inputRmsDb} / {meters.outputRmsDb} dBFS</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Gate State:</span>
            <span className={meters.gateOpen ? "text-emerald-400" : "text-amber-400"}>
              {meters.gateOpen ? "OPEN" : "CLOSED"} ({meters.gateGainDb} dB)
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Comp GR:</span>
            <span className="text-sky-300">{meters.compReductionDb} dB</span>
          </div>
        </div>
      </div>

      {/* Middle: Reorderable Signal Chain */}
      <div className="w-64 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col gap-2 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Signal Chain ({effects.length})
          </span>
        </div>

        <div className="flex-1 overflow-y-auto space-y-1">
          {effects.map((fx, idx) => (
            <div
              key={fx.id}
              onClick={() => setSelectedFxId(fx.id)}
              className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded border cursor-pointer ${
                selectedFx?.id === fx.id
                  ? "bg-[#1e2738] border-sky-500/50"
                  : "bg-[#181c26] border-[#252c3d] hover:border-slate-600"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <input
                  type="checkbox"
                  checked={fx.enabled}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    syncChain(
                      effects.map((x) => (x.id === fx.id ? { ...x, enabled: e.target.checked } : x))
                    )
                  }
                  className="accent-sky-500"
                />
                <span className={`truncate text-[11px] ${fx.enabled ? "text-slate-100" : "text-slate-500 line-through"}`}>
                  {fx.label}
                </span>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    moveEffect(idx, -1);
                  }}
                  className="p-0.5 text-slate-400 hover:text-slate-200"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    moveEffect(idx, 1);
                  }}
                  className="p-0.5 text-slate-400 hover:text-slate-200"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    syncChain(effects.filter((x) => x.id !== fx.id));
                  }}
                  className="p-0.5 text-rose-400 hover:text-rose-300"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="flex gap-1 pt-1 border-t border-[#232938]">
          <select
            value={newFxType}
            onChange={(e) => setNewFxType(e.target.value as DSPEffectType)}
            className="flex-1 bg-[#181c26] border border-[#283042] rounded px-1.5 py-1 text-[11px] text-slate-200"
          >
            {AVAILABLE_EFFECTS.map((a) => (
              <option key={a.type} value={a.type}>
                {a.label}
              </option>
            ))}
          </select>
          <button
            onClick={addEffect}
            className="px-2 py-1 rounded bg-sky-600/25 hover:bg-sky-600/35 border border-sky-500/40 text-sky-200 flex items-center gap-1"
          >
            <Plus className="w-3 h-3" />
            <span>Add</span>
          </button>
        </div>
      </div>

      {/* Right: Effect Parameters + Combined EQ Frequency Response Curve */}
      <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2.5 flex gap-3 min-w-0">
        <div className="w-64 overflow-y-auto pr-1 space-y-2 border-r border-[#232938]">
          {selectedFx ? (
            <>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sky-300">{selectedFx.label}</span>
                <span className="text-[10px] font-mono text-slate-500 uppercase">{selectedFx.type}</span>
              </div>
              {selectedFx.type === "reverb" && (
                <div className="text-[10px] text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded p-1.5">
                  Electronic DSP Reverb (distinct from physical room RIR convolution).
                </div>
              )}
              <div className="space-y-2">
                {Object.entries(selectedFx.params).map(([k, v]) => (
                  <div key={k} className="space-y-0.5">
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>{k}</span>
                      <span className="font-mono text-slate-200">{String(v)}</span>
                    </div>
                    {typeof v === "number" ? (
                      <input
                        type="range"
                        min={
                          k.includes("freq")
                            ? 20
                            : k.includes("gain") || k.includes("threshold") || k.includes("range")
                            ? -60
                            : k === "ratio"
                            ? 1
                            : 0
                        }
                        max={
                          k.includes("freq")
                            ? 16000
                            : k.includes("gain")
                            ? 18
                            : k.includes("threshold") || k.includes("range")
                            ? 0
                            : k.includes("ms")
                            ? 600
                            : k === "ratio"
                            ? 20
                            : 10
                        }
                        step={k.includes("freq") ? 10 : k === "mix" || k === "feedback" || k === "damping" ? 0.02 : 0.5}
                        value={v}
                        onChange={(e) => updateParam(selectedFx.id, k, parseFloat(e.target.value))}
                        className="w-full accent-sky-400"
                      />
                    ) : (
                      <select
                        value={String(v)}
                        onChange={(e) => updateParam(selectedFx.id, k, e.target.value)}
                        className="w-full bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs"
                      >
                        <option value="room">Room</option>
                        <option value="hall">Hall</option>
                        <option value="plate">Plate</option>
                        <option value="spring">Spring</option>
                      </select>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="text-slate-500 text-xs">Select an effect from the signal chain.</div>
          )}
        </div>

        {/* Combined Filter / EQ Frequency Response */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-sky-400" />
              <span>Combined Filter &amp; EQ Frequency Response (20 Hz – 20 kHz)</span>
            </span>
            <span className="text-[10px] font-mono text-slate-400">Analytical Biquad Sum</span>
          </div>
          <div className="flex-1 min-h-0">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={eqCurve} margin={{ top: 6, right: 12, left: -16, bottom: 0 }}>
                <XAxis
                  dataKey="freq"
                  scale="log"
                  domain={[20, 20000]}
                  type="number"
                  tickFormatter={(v) => (v >= 1000 ? `${v / 1000}k` : String(v))}
                  ticks={[30, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]}
                  stroke="#64748b"
                  fontSize={10}
                />
                <YAxis domain={[-24, 18]} stroke="#64748b" fontSize={10} unit="dB" />
                <Tooltip
                  contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }}
                  labelFormatter={(v) => `${v} Hz`}
                />
                <ReferenceLine y={0} stroke="#334155" strokeDasharray="3 3" />
                <Line type="monotone" dataKey="db" stroke="#38bdf8" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};
