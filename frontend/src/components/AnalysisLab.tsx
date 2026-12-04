import React, { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, Download, Info } from "lucide-react";
import { sonoraApi } from "../api/client";
import { sharedDspEngine, type DspMeterSnapshot } from "../audio/dspEngine";
import { useSonoraStore, type AnalysisTab } from "../store/useSonoraStore";
import { DspLabPanel } from "./DspLabPanel";
import { LiveAuditionPanel } from "./LiveAuditionPanel";

const TABS: Array<{ id: AnalysisTab; label: string }> = [
  { id: "live_audition", label: "Live Room Audition" },
  { id: "freq_response", label: "Frequency Response" },
  { id: "rt60", label: "RT60" },
  { id: "impulse", label: "Impulse Response" },
  { id: "spectrogram", label: "Spectrogram / Waterfall" },
  { id: "spl_map", label: "SPL Map" },
  { id: "reflections", label: "Reflection & Feedback" },
  { id: "room_modes", label: "Room Modes" },
  { id: "dsp", label: "Signal Processing" },
  { id: "audio_monitor", label: "Audio Monitor" },
  { id: "logs", label: "Simulation Logs" },
];

export const AnalysisLab: React.FC = () => {
  const {
    project,
    simulation,
    simRunning,
    activeBottomTab,
    setActiveBottomTab,
    simFrequencyHz,
    setSimFrequencyHz,
    selectedModeIndex,
    setSelectedModeIndex,
    comparisons,
    removeComparison,
    logs,
    addLog,
  } = useSonoraStore();

  const [collapsed, setCollapsed] = useState(false);
  const [liveMeters, setLiveMeters] = useState<DspMeterSnapshot>(() => sharedDspEngine.getMeterSnapshot());
  const [renderingWav, setRenderingWav] = useState(false);

  useEffect(() => {
    if (activeBottomTab !== "audio_monitor") return;
    const id = setInterval(() => {
      setLiveMeters(sharedDspEngine.getMeterSnapshot());
    }, 80);
    return () => clearInterval(id);
  }, [activeBottomTab]);

  const handleDownloadRoomConvolved = async () => {
    if (!project) return;
    setRenderingWav(true);
    try {
      const arr = await sonoraApi.convolveAudio({
        project,
        sampleId: "speech_formants",
        wetMix: 1.0,
      });
      const blob = new Blob([arr], { type: "audio/wav" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${project.name.replace(/\s+/g, "_").toLowerCase()}_simulated_room.wav`;
      a.click();
      URL.revokeObjectURL(url);
      addLog("info", "Rendered & downloaded convolved room simulation WAV.");
    } catch (e) {
      addLog("error", `Convolution render failed: ${(e as Error).message}`);
    } finally {
      setRenderingWav(false);
    }
  };

  const renderTabBody = () => {
    if (activeBottomTab === "live_audition") {
      return <LiveAuditionPanel />;
    }

    if (activeBottomTab === "dsp") {
      return <DspLabPanel />;
    }

    if (activeBottomTab === "logs") {
      return (
        <div className="h-full p-2.5 overflow-y-auto font-mono text-[11px] space-y-1">
          {logs.length === 0 ? (
            <div className="text-slate-500">No simulation logs yet.</div>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="flex gap-2 border-b border-[#1c2230] pb-1">
                <span className="text-slate-500 shrink-0">[{l.time}]</span>
                <span
                  className={
                    l.level === "error"
                      ? "text-rose-400"
                      : l.level === "warn"
                      ? "text-amber-300"
                      : "text-sky-300"
                  }
                >
                  {l.level.toUpperCase()}
                </span>
                <span className="text-slate-200">{l.message}</span>
              </div>
            ))
          )}
        </div>
      );
    }

    if (activeBottomTab === "audio_monitor") {
      return (
        <div className="h-full p-3 flex gap-4 overflow-hidden text-xs">
          <div className="w-64 bg-[#141821] border border-[#232938] rounded p-3 space-y-2.5 shrink-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
              Live Output Monitor
            </div>
            <div className="font-mono text-[11px] space-y-1 bg-[#10131a] p-2 rounded border border-[#232938]">
              <div className="flex justify-between">
                <span className="text-slate-400">Input RMS:</span>
                <span>{liveMeters.inputRmsDb} dBFS</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Output RMS:</span>
                <span className="text-emerald-300">{liveMeters.outputRmsDb} dBFS</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Peak:</span>
                <span className="text-amber-300">{liveMeters.peakDb} dBFS</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Gate:</span>
                <span>{liveMeters.gateOpen ? "OPEN" : "CLOSED"}</span>
              </div>
            </div>

            <button
              onClick={() => void handleDownloadRoomConvolved()}
              disabled={renderingWav || !project}
              className="w-full py-1.5 px-2 rounded bg-sky-600/25 hover:bg-sky-600/35 border border-sky-500/40 text-sky-200 flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{renderingWav ? "Rendering..." : "Render Room Speech WAV"}</span>
            </button>
            <div className="text-[10px] text-slate-500 leading-snug">
              Start playback in Signal Processing to view real-time Web Audio FFT spectrum &amp; waveform.
            </div>
          </div>

          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col">
            <div className="text-[11px] text-slate-400 mb-1">Real-Time Output Spectrum (dBFS)</div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={liveMeters.spectrumDb.map((v, i) => ({ bin: i + 1, db: v }))}>
                  <XAxis dataKey="bin" stroke="#64748b" fontSize={9} />
                  <YAxis domain={[-96, 0]} stroke="#64748b" fontSize={10} />
                  <Bar dataKey="db" fill="#38bdf8" isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      );
    }

    if (!simulation) {
      return (
        <div className="h-full flex items-center justify-center text-xs text-slate-400">
          {simRunning ? "Running acoustic physics simulation..." : "Run a simulation to view analytical results."}
        </div>
      );
    }

    if (activeBottomTab === "rt60") {
      const bands = simulation.reverberation.bands;
      return (
        <div className="h-full p-2.5 flex gap-3 overflow-hidden text-xs">
          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col min-w-0">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold text-slate-200">
                Frequency-Dependent RT60 (Analytical Prediction: Sabine vs Eyring)
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                {simulation.reverberation.classification}
              </span>
            </div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={bands} margin={{ top: 6, right: 16, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1e2432" strokeDasharray="3 3" />
                  <XAxis dataKey="frequency_hz" stroke="#64748b" fontSize={10} tickFormatter={(v) => `${v}Hz`} />
                  <YAxis stroke="#64748b" fontSize={10} unit="s" />
                  <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  {simulation.reverberation.target_rt60_s && (
                    <ReferenceLine
                      y={simulation.reverberation.target_rt60_s}
                      stroke="#10b981"
                      strokeDasharray="4 4"
                      label={{ value: `Target ${simulation.reverberation.target_rt60_s}s`, fill: "#10b981", fontSize: 10 }}
                    />
                  )}
                  <Line type="monotone" dataKey="sabine_rt60_s" name="Sabine RT60 (s)" stroke="#f59e0b" strokeWidth={2} />
                  <Line type="monotone" dataKey="eyring_rt60_s" name="Eyring RT60 (s)" stroke="#38bdf8" strokeWidth={2.2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="w-80 bg-[#141821] border border-[#232938] rounded p-2.5 overflow-y-auto space-y-2 shrink-0">
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="bg-[#10131a] p-2 rounded border border-[#222836]">
                <div className="text-[10px] text-slate-400">Sabine (500–1k)</div>
                <div className="text-sm font-semibold text-amber-300">{simulation.reverberation.midband_sabine_rt60_s} s</div>
              </div>
              <div className="bg-[#10131a] p-2 rounded border border-[#222836]">
                <div className="text-[10px] text-slate-400">Eyring (500–1k)</div>
                <div className="text-sm font-semibold text-sky-300">{simulation.reverberation.midband_eyring_rt60_s} s</div>
              </div>
            </div>

            <div className="text-[10px] text-slate-400 bg-[#10131a] p-2 rounded border border-[#222836] flex gap-1.5">
              <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
              <span>{simulation.reverberation.disclaimer}</span>
            </div>

            {simulation.reverberation.warnings.map((w, i) => (
              <div key={i} className="text-[10px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded p-1.5 flex gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{w}</span>
              </div>
            ))}

            {comparisons.length > 0 && (
              <div className="border-t border-[#232938] pt-2">
                <div className="text-[10px] font-semibold uppercase text-slate-400 mb-1">
                  Captured Snapshots ({comparisons.length})
                </div>
                <div className="space-y-1">
                  {comparisons.map((c) => (
                    <div key={c.id} className="flex items-center justify-between bg-[#10131a] px-2 py-1 rounded text-[10px]">
                      <span className="truncate max-w-[140px] text-slate-200">{c.label}</span>
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-sky-300">{c.rt60_mid_s}s</span>
                        <button onClick={() => removeComparison(c.id)} className="text-slate-500 hover:text-rose-400">×</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (activeBottomTab === "freq_response") {
      // Combine room absorption, speaker sensitivity offset, and mic coupling across octave bands
      const spk = project?.speakers.find((s) => s.enabled);
      const data = simulation.reverberation.bands.map((b) => {
        const spkOff = spk ? Number(spk.freq_response_db[String(b.frequency_hz)] ?? 0) : 0;
        const baseSpl = spk ? spk.sensitivity_db_1w1m + spk.gain_db + spkOff : 90;
        // Diffuse steady-state room gain relative to absorption area A
        const roomGain = 10 * Math.log10(4 / Math.max(0.5, b.equivalent_absorption_m2));
        return {
          freq: `${b.frequency_hz} Hz`,
          free_field_1m_db: Number(baseSpl.toFixed(1)),
          diffuse_room_boost_db: Number((roomGain + 11).toFixed(1)),
          avg_absorption: Number((b.avg_absorption_coeff * 100).toFixed(1)),
        };
      });

      return (
        <div className="h-full p-2.5 flex gap-3 overflow-hidden text-xs">
          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col">
            <div className="text-[11px] font-semibold text-slate-200 mb-1">
              Octave-Band Speaker Response &amp; Room Absorption (%)
            </div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data} margin={{ top: 6, right: 16, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1e2432" strokeDasharray="3 3" />
                  <XAxis dataKey="freq" stroke="#64748b" fontSize={10} />
                  <YAxis yAxisId="left" stroke="#38bdf8" fontSize={10} domain={[60, 120]} unit="dB" />
                  <YAxis yAxisId="right" orientation="right" stroke="#10b981" fontSize={10} domain={[0, 100]} unit="%" />
                  <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <Line yAxisId="left" type="monotone" dataKey="free_field_1m_db" name="Speaker 1m Free-Field (dB)" stroke="#38bdf8" strokeWidth={2} />
                  <Line yAxisId="right" type="monotone" dataKey="avg_absorption" name="Room Avg Absorption (%)" stroke="#10b981" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      );
    }

    if (activeBottomTab === "impulse") {
      const rir = simulation.rir;
      return (
        <div className="h-full p-2.5 flex gap-3 overflow-hidden text-xs">
          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold text-slate-200">
                Room Impulse Response Waveform ({rir.classification})
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                EDT={rir.edt_s ?? "—"}s | T20={rir.t20_s ?? "—"}s | T30={rir.t30_s ?? "—"}s
              </span>
            </div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={rir.waveform} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                  <XAxis dataKey="time_ms" stroke="#64748b" fontSize={9} tickFormatter={(v) => `${Math.round(v)}ms`} />
                  <YAxis domain={[-1, 1]} stroke="#64748b" fontSize={9} />
                  <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                  <Line type="monotone" dataKey="amplitude" stroke="#38bdf8" strokeWidth={1.2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col">
            <div className="text-[11px] font-semibold text-slate-200 mb-1">
              Schroeder Energy Decay Curve (EDC, dB)
            </div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={rir.edc} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke="#1e2432" strokeDasharray="3 3" />
                  <XAxis dataKey="time_ms" stroke="#64748b" fontSize={9} tickFormatter={(v) => `${Math.round(v)}ms`} />
                  <YAxis domain={[-70, 0]} stroke="#64748b" fontSize={9} unit="dB" />
                  <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                  <ReferenceLine y={-60} stroke="#f59e0b" strokeDasharray="3 3" />
                  <Line type="monotone" dataKey="db" stroke="#10b981" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      );
    }

    if (activeBottomTab === "spectrogram") {
      const wf = simulation.rir.waterfall;
      return (
        <div className="h-full p-2.5 flex flex-col bg-[#141821] m-2 rounded border border-[#232938]">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-200">
              RIR Spectral Decay / Waterfall Slice (dB vs Time across Octave Bands)
            </span>
            <span className="text-[10px] text-slate-400">STFT Magnitude (dB)</span>
          </div>
          <div className="flex-1 min-h-0">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={wf} margin={{ top: 6, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#1e2432" strokeDasharray="3 3" />
                <XAxis dataKey="time_ms" stroke="#64748b" fontSize={10} tickFormatter={(v) => `${v}ms`} />
                <YAxis domain={[-90, 0]} stroke="#64748b" fontSize={10} unit="dB" />
                <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Line type="monotone" dataKey="hz_125" name="125 Hz" stroke="#ef4444" dot={false} />
                <Line type="monotone" dataKey="hz_500" name="500 Hz" stroke="#f59e0b" dot={false} />
                <Line type="monotone" dataKey="hz_1000" name="1 kHz" stroke="#10b981" dot={false} />
                <Line type="monotone" dataKey="hz_4000" name="4 kHz" stroke="#38bdf8" dot={false} />
                <Line type="monotone" dataKey="hz_8000" name="8 kHz" stroke="#a855f7" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      );
    }

    if (activeBottomTab === "spl_map") {
      const spl = simulation.spl_map;
      return (
        <div className="h-full p-2.5 flex gap-3 overflow-hidden text-xs">
          <div className="w-64 bg-[#141821] border border-[#232938] rounded p-2.5 space-y-2 shrink-0">
            <div className="text-[11px] font-semibold text-slate-200">SPL Coverage Analysis</div>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-400">Evaluation Frequency</span>
              <select
                value={simFrequencyHz}
                onChange={(e) => setSimFrequencyHz(Number(e.target.value))}
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs"
              >
                {[125, 250, 500, 1000, 2000, 4000, 8000].map((f) => (
                  <option key={f} value={f}>{f} Hz</option>
                ))}
              </select>
            </label>
            <div className="font-mono text-[11px] space-y-1 bg-[#10131a] p-2 rounded border border-[#222836]">
              <div className="flex justify-between"><span className="text-slate-400">Min SPL:</span><span>{spl.min_spl_db} dB</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Max SPL:</span><span>{spl.max_spl_db} dB</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Uniformity Span:</span><span className="text-amber-300">{spl.uniformity_span_db} dB</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Room Constant R:</span><span>{spl.room_constant_m2} m²</span></div>
            </div>
          </div>

          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col items-center justify-center overflow-hidden">
            <div className="text-[10px] text-slate-400 mb-1">
              Total SPL Field (Direct + Diffuse Reverberant @ {spl.frequency_hz} Hz, y={spl.plane_height_m}m)
            </div>
            <div
              className="grid gap-0.5 border border-[#252c3d] p-1 bg-[#0b0d11]"
              style={{
                gridTemplateColumns: `repeat(${spl.total_spl_grid[0]?.length ?? 1}, minmax(0, 1fr))`,
                width: "260px",
                height: "155px",
              }}
            >
              {spl.total_spl_grid.flatMap((row, rz) =>
                row.map((val, rx) => {
                  const t = Math.max(0, Math.min(1, (val - spl.min_spl_db) / Math.max(4, spl.max_spl_db - spl.min_spl_db)));
                  return (
                    <div
                      key={`${rx}_${rz}`}
                      title={`SPL: ${val} dB`}
                      style={{ backgroundColor: `hsl(${(1 - t) * 230}, 85%, 50%)` }}
                    />
                  );
                })
              )}
            </div>
          </div>
        </div>
      );
    }

    if (activeBottomTab === "reflections") {
      const refl = simulation.reflections;
      const fb = simulation.feedback_risk;
      return (
        <div className="h-full p-2.5 grid grid-cols-3 gap-2.5 overflow-hidden text-xs">
          {/* Reflection Arrivals Table */}
          <div className="bg-[#141821] border border-[#232938] rounded p-2 flex flex-col overflow-hidden">
            <div className="text-[11px] font-semibold text-sky-300 mb-1">
              ISM Arrival Paths ({refl.paths.length})
            </div>
            <div className="flex-1 overflow-y-auto space-y-1 font-mono text-[10px]">
              {refl.paths.slice(0, 20).map((p) => (
                <div key={p.id} className="flex items-center justify-between bg-[#10131a] px-2 py-1 rounded border border-[#1d2331]">
                  <span className="truncate max-w-[140px] text-slate-200" title={p.surface_names.join(" → ")}>
                    [{p.order}] {p.surface_names.join("→")}
                  </span>
                  <span className={p.category === "discrete_echo" ? "text-rose-400" : "text-amber-300"}>
                    +{p.relative_delay_ms}ms ({p.relative_db}dB)
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Flutter & Echo Diagnostics */}
          <div className="bg-[#141821] border border-[#232938] rounded p-2 flex flex-col overflow-y-auto space-y-1.5">
            <div className="text-[11px] font-semibold text-amber-300">
              Flutter Echo &amp; Discrete Echoes
            </div>
            <div className="text-[10px] text-slate-400">
              Early reflections (&lt;50 ms): {refl.early_reflection_count} | Discrete echoes: {refl.discrete_echo_candidates.length}
            </div>
            {refl.flutter_echo_risks.length === 0 ? (
              <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded p-2">
                No severe parallel-wall flutter echo pairs detected at {refl.frequency_hz} Hz.
              </div>
            ) : (
              refl.flutter_echo_risks.map((f, idx) => (
                <div key={idx} className="bg-amber-500/10 border border-amber-500/30 rounded p-1.5 text-[10px]">
                  <div className="font-semibold text-amber-200">
                    {f.pair.join(" ↔ ")} ({f.spacing_m}m / {f.repetition_hz} Hz)
                  </div>
                  <div className="text-slate-300">{f.recommendation}</div>
                </div>
              ))
            )}
          </div>

          {/* Feedback Risk Matrix */}
          <div className="bg-[#141821] border border-[#232938] rounded p-2 flex flex-col overflow-y-auto space-y-1.5">
            <div className="text-[11px] font-semibold text-rose-300">
              Speaker–Mic Feedback Risk
            </div>
            {fb.pairs.length === 0 ? (
              <div className="text-[10px] text-slate-500">Add a speaker and microphone to analyze acoustic coupling.</div>
            ) : (
              fb.pairs.map((p, idx) => (
                <div key={idx} className="bg-[#10131a] border border-[#232938] rounded p-1.5 text-[10px]">
                  <div className="flex justify-between font-semibold">
                    <span className="truncate max-w-[150px] text-slate-200">
                      {p.speaker_name} → {p.microphone_name}
                    </span>
                    <span
                      className={
                        p.risk_level === "high"
                          ? "text-rose-400"
                          : p.risk_level === "moderate"
                          ? "text-amber-300"
                          : "text-emerald-400"
                      }
                    >
                      {p.risk_level.toUpperCase()} ({p.risk_score}/100)
                    </span>
                  </div>
                  <div className="text-slate-400 font-mono">
                    Dist {p.distance_m}m | Peak @ {p.worst_octave_band_hz} Hz ({p.peak_relative_loop_db} dB)
                  </div>
                </div>
              ))
            )}
            <div className="text-[9px] text-slate-500">{fb.disclaimer}</div>
          </div>
        </div>
      );
    }

    if (activeBottomTab === "room_modes") {
      const modes = simulation.modes;
      return (
        <div className="h-full p-2.5 flex gap-3 overflow-hidden text-xs">
          <div className="w-72 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col overflow-hidden shrink-0">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold text-slate-200">
                Room Modes ({modes.total_modes_under_300hz} &le; 300 Hz)
              </span>
              <span className="text-[9px] text-slate-400">{modes.clusters.length} clusters</span>
            </div>
            <div className="flex-1 overflow-y-auto space-y-1 font-mono text-[10px]">
              {modes.modes.slice(0, 45).map((m, idx) => (
                <button
                  key={`${m.nx}_${m.ny}_${m.nz}`}
                  onClick={() => setSelectedModeIndex(idx)}
                  className={`w-full flex justify-between px-2 py-1 rounded border text-left ${
                    selectedModeIndex === idx
                      ? "bg-sky-600/25 border-sky-500/50 text-sky-200"
                      : "bg-[#10131a] border-[#1f2534] text-slate-300"
                  }`}
                >
                  <span>({m.nx},{m.ny},{m.nz}) {m.kind}</span>
                  <span>{m.frequency_hz} Hz</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 bg-[#141821] border border-[#232938] rounded p-2 flex flex-col min-w-0">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold text-slate-200">
                Source–Listener Modal Excitation Coupling
              </span>
              <span className="text-[10px] text-slate-400">{modes.disclaimer}</span>
            </div>
            <div className="flex-1 min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={modes.listener_coupling.slice(0, 28)} margin={{ top: 4, right: 12, left: -16, bottom: 0 }}>
                  <XAxis dataKey="frequency_hz" stroke="#64748b" fontSize={9} tickFormatter={(v) => `${Math.round(v)}`} />
                  <YAxis domain={[0, 1]} stroke="#64748b" fontSize={9} />
                  <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                  <Bar dataKey="coupled_excitation" name="Coupled Excitation">
                    {modes.listener_coupling.slice(0, 28).map((entry, index) => (
                      <Cell
                        key={`c_${index}`}
                        fill={entry.kind === "axial" ? "#f59e0b" : entry.kind === "tangential" ? "#38bdf8" : "#64748b"}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <section
      className={`bg-[#11141c] border-t border-[#232938] flex flex-col shrink-0 transition-all ${
        collapsed ? "h-9" : "h-64"
      }`}
    >
      <div className="h-9 px-2 bg-[#151923] border-b border-[#232938] flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setActiveBottomTab(t.id);
                if (collapsed) setCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap ${
                activeBottomTab === t.id && !collapsed
                  ? "bg-sky-600/25 text-sky-200 border border-sky-500/40"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="text-[10px] px-2 py-0.5 rounded bg-[#1c2230] text-slate-300 shrink-0"
        >
          {collapsed ? "Expand Lab" : "Collapse"}
        </button>
      </div>
      {!collapsed && <div className="flex-1 min-h-0">{renderTabBody()}</div>}
    </section>
  );
};
