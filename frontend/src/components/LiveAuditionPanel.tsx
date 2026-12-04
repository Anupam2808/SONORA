import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertOctagon,
  Camera,
  Mic,
  Pause,
  Play,
  Radio,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { sonoraApi } from "../api/client";
import {
  liveAuditionEngine,
  type LiveEngineConfig,
  type LiveTelemetry,
  type TransportState,
} from "../audio/liveAuditionEngine";
import type { TestSignalKind } from "../audio/testSignals";
import { useSonoraStore } from "../store/useSonoraStore";
import type { SimulationQuality } from "../types/sonora";

export const LiveAuditionPanel: React.FC = () => {
  const {
    project,
    mutateProject,
    liveQuality,
    setLiveQuality,
    autoQuality,
    setAutoQuality,
    liveSimStatus,
    liveRirMeta,
    activeAuditionSlot,
    auditionSnapshots,
    saveAuditionSnapshot,
    selectAuditionSlot,
    removeAuditionSnapshot,
    activeListenerId,
    setActiveListenerId,
    playbackLocked,
    setPlaybackLocked,
    syncLiveRir,
    addLog,
  } = useSonoraStore();

  const [transport, setTransport] = useState<TransportState>(() =>
    liveAuditionEngine.getTransportState()
  );
  const [cfg, setCfg] = useState<LiveEngineConfig>(() => liveAuditionEngine.getConfig());
  const [telemetry, setTelemetry] = useState<LiveTelemetry>(() =>
    liveAuditionEngine.getTelemetry()
  );
  const [srcInfo, setSrcInfo] = useState(() => liveAuditionEngine.getSourceInfo());
  const [errorMsg, setErrorMsg] = useState<string | null>(() => liveAuditionEngine.getLastError());

  const [sourceMode, setSourceMode] = useState<"sample" | "file" | "mic" | "generator">("sample");
  const [sampleId, setSampleId] = useState("speech_sentence");
  const [genKind, setGenKind] = useState<TestSignalKind>("pink_noise");
  const [genFreq, setGenFreq] = useState(440);
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [outId, setOutId] = useState("");
  const [walkAround, setWalkAround] = useState(false);

  useEffect(() => {
    if (!walkAround || !project) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      const targetId = activeListenerId ?? project.microphones[0]?.id;
      if (!targetId) return;
      const step = 0.35;
      let dx = 0;
      let dz = 0;
      let daz = 0;
      if (e.key === "w" || e.key === "W" || e.key === "ArrowUp") dz = -step;
      else if (e.key === "s" || e.key === "S" || e.key === "ArrowDown") dz = step;
      else if (e.key === "a" || e.key === "A" || e.key === "ArrowLeft") dx = -step;
      else if (e.key === "d" || e.key === "D" || e.key === "ArrowRight") dx = step;
      else if (e.key === "q" || e.key === "Q") daz = 15;
      else if (e.key === "e" || e.key === "E") daz = -15;
      else return;

      e.preventDefault();
      mutateProject((p) => {
        const m = p.microphones.find((x) => x.id === targetId);
        if (m && !m.locked) {
          m.position.x = Number((m.position.x + dx).toFixed(2));
          m.position.z = Number((m.position.z + dz).toFixed(2));
          m.azimuth_deg = (m.azimuth_deg + daz + 360) % 360;
        }
      }, false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [walkAround, project, activeListenerId, mutateProject]);

  useEffect(() => {
    const unsub = liveAuditionEngine.subscribe(() => {
      setTransport(liveAuditionEngine.getTransportState());
      setCfg(liveAuditionEngine.getConfig());
      setTelemetry(liveAuditionEngine.getTelemetry());
      setSrcInfo(liveAuditionEngine.getSourceInfo());
      setErrorMsg(liveAuditionEngine.getLastError());
    });
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => {
        setInputDevices(list.filter((d) => d.kind === "audioinput"));
        setOutputDevices(list.filter((d) => d.kind === "audiooutput"));
      })
      .catch(() => {});
    return unsub;
  }, []);

  const updateCfg = (partial: Partial<LiveEngineConfig>) => {
    liveAuditionEngine.updateConfig(partial);
    setCfg(liveAuditionEngine.getConfig());
  };

  const handleLoadSample = async (id: string) => {
    setSampleId(id);
    setSourceMode("sample");
    await liveAuditionEngine.loadBuiltInSample(id, sonoraApi.fetchSampleAudio);
    addLog("info", `Loaded built-in source "${id}" for live room auditioning.`);
  };

  const handleUploadFile = async (file: File) => {
    try {
      setSourceMode("file");
      await liveAuditionEngine.loadAudioFile(file, true);
      if (!liveRirMeta) {
        void syncLiveRir(false);
      }
      addLog("info", `Loaded & playing "${file.name}" through live room RIR.`);
    } catch (e) {
      addLog("error", `Audio decode failed: ${(e as Error).message}`);
    }
  };

  const handleSelectGenerator = async (kind: TestSignalKind, freq = genFreq) => {
    setGenKind(kind);
    setSourceMode("generator");
    await liveAuditionEngine.loadTestGenerator(kind, freq, 3.0);
  };

  const handlePlay = async () => {
    try {
      // Must unlock AudioContext synchronously inside user click gesture BEFORE any network awaits
      await liveAuditionEngine.ensureReady();
      if (!liveRirMeta) {
        void syncLiveRir(false);
      }
      if (!srcInfo.hasBuffer && sourceMode === "sample") {
        await liveAuditionEngine.loadBuiltInSample(sampleId, sonoraApi.fetchSampleAudio);
      }
      await liveAuditionEngine.play();
    } catch (e) {
      addLog("error", `Live audio start failed: ${(e as Error).message}`);
    }
  };

  const dbToPercent = (db: number) => Math.max(0, Math.min(100, ((db + 72) / 72) * 100));

  const wavePath = (pts: number[], yMid: number, amp: number) =>
    pts
      .map((v, i) => `${i === 0 ? "M" : "L"}${(i / Math.max(1, pts.length - 1)) * 260},${(yMid - v * amp).toFixed(1)}`)
      .join(" ");

  const statusBadge = {
    idle: { text: "IDLE", cls: "bg-slate-700/40 text-slate-300 border-slate-600" },
    computing_fast: { text: "WORKER FAST SIM", cls: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
    computing_python: { text: "PYTHON RIR SIM", cls: "bg-sky-500/15 text-sky-300 border-sky-500/40" },
    fallback_active: { text: "WORKER FALLBACK", cls: "bg-orange-500/15 text-orange-300 border-orange-500/40" },
    ready: { text: liveRirMeta?.source === "worker_fallback" ? "WORKER RIR ACTIVE" : "LIVE RIR ACTIVE", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" },
  }[liveSimStatus];

  return (
    <div className="h-full p-2.5 grid grid-cols-12 gap-2.5 overflow-hidden text-xs">
      {/* Col 1: Audio Source + Devices + Transport */}
      <div className="col-span-4 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col gap-2 overflow-y-auto">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
            <Radio className="w-3.5 h-3.5" />
            <span>Live Input &amp; Transport</span>
          </span>
          <span className={`text-[9px] px-1.5 py-0.5 rounded border font-mono ${statusBadge.cls}`}>
            {statusBadge.text}
          </span>
        </div>

        {/* Transport Controls */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handlePlay()}
            className={`flex-1 py-1.5 rounded border font-semibold flex items-center justify-center gap-1 ${
              transport === "playing"
                ? "bg-emerald-600/35 border-emerald-400 text-emerald-100"
                : "bg-emerald-600/20 hover:bg-emerald-600/30 border-emerald-500/40 text-emerald-200"
            }`}
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{transport === "paused" ? "Resume" : "Play"}</span>
          </button>
          <button
            onClick={() => liveAuditionEngine.pause()}
            disabled={transport !== "playing"}
            className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#222838] border border-[#283042] text-slate-200 disabled:opacity-35"
            title="Pause"
          >
            <Pause className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => liveAuditionEngine.stop()}
            disabled={transport === "stopped"}
            className="px-2.5 py-1.5 rounded bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 disabled:opacity-35"
            title="Stop"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
          <button
            onClick={() => updateCfg({ mute: !cfg.mute })}
            className={`px-2 py-1.5 rounded border ${
              cfg.mute
                ? "bg-rose-600/30 border-rose-500 text-rose-200"
                : "bg-[#181c26] border-[#283042] text-slate-300"
            }`}
            title="Mute Output"
          >
            {cfg.mute ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => updateCfg({ bypass: !cfg.bypass })}
            className={`px-2 py-1.5 rounded border text-[10px] font-semibold ${
              cfg.bypass
                ? "bg-amber-600/30 border-amber-500 text-amber-200"
                : "bg-[#181c26] border-[#283042] text-slate-300"
            }`}
            title="Bypass Room Processing (Direct Dry)"
          >
            BYPASS
          </button>
        </div>

        {/* Source Type Tabs */}
        <div className="grid grid-cols-4 gap-1 text-[10px]">
          {(
            [
              ["sample", "Speech"],
              ["file", "Upload"],
              ["mic", "Live Mic"],
              ["generator", "Signal"],
            ] as const
          ).map(([m, lbl]) => (
            <button
              key={m}
              onClick={() => {
                setSourceMode(m);
                if (m === "mic") void liveAuditionEngine.selectMicInput(micId);
                if (m === "generator") void handleSelectGenerator(genKind);
              }}
              className={`py-1 rounded border ${
                sourceMode === m
                  ? "bg-sky-600/25 border-sky-500/50 text-sky-200"
                  : "bg-[#181c26] border-[#252c3d] text-slate-400"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {sourceMode === "sample" && (
          <div className="flex gap-1.5">
            <select
              value={sampleId}
              onChange={(e) => void handleLoadSample(e.target.value)}
              className="flex-1 bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
            >
              <option value="speech_sentence">Speech Sentence (Phrases + Consonants)</option>
              <option value="speech_formants">Speech Formants + Room Floor</option>
              <option value="acoustic_pluck">Acoustic Plucked Arpeggio</option>
              <option value="clap_burst">Dry Transient Clap Burst</option>
            </select>
            <button
              onClick={() => void handleLoadSample(sampleId)}
              className="px-2 py-1 rounded bg-[#1e2432] border border-[#2e374b] text-[11px]"
            >
              Load
            </button>
          </div>
        )}

        {sourceMode === "file" && (
          <label className="w-full py-2 px-3 rounded bg-[#181c26] hover:bg-[#202736] border border-dashed border-sky-500/40 text-center cursor-pointer flex items-center justify-center gap-2 text-slate-200">
            <Upload className="w-3.5 h-3.5 text-sky-400" />
            <span>Upload WAV / MP3 / OGG / FLAC / M4A</span>
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                if (f) void handleUploadFile(f);
              }}
            />
          </label>
        )}

        {errorMsg && (
          <div className="bg-rose-500/15 border border-rose-500/40 rounded px-2 py-1 text-[10px] text-rose-200">
            {errorMsg}
          </div>
        )}

        {sourceMode === "mic" && (
          <div className="flex items-center gap-1.5">
            <Mic className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <select
              value={micId}
              onChange={(e) => {
                setMicId(e.target.value);
                void liveAuditionEngine.selectMicInput(e.target.value);
              }}
              className="flex-1 bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
            >
              <option value="">Default Input Microphone</option>
              {inputDevices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Mic ${i + 1}`}
                </option>
              ))}
            </select>
          </div>
        )}

        {sourceMode === "generator" && (
          <div className="flex gap-1.5">
            <select
              value={genKind}
              onChange={(e) => void handleSelectGenerator(e.target.value as TestSignalKind)}
              className="flex-1 bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs"
            >
              <option value="pink_noise">Pink Noise</option>
              <option value="white_noise">White Noise</option>
              <option value="sine">Sine Wave</option>
              <option value="exp_sweep">Frequency Sweep</option>
            </select>
            {genKind === "sine" && (
              <input
                type="number"
                value={genFreq}
                min={30}
                max={16000}
                onChange={(e) => {
                  const f = Number(e.target.value);
                  setGenFreq(f);
                  void handleSelectGenerator("sine", f);
                }}
                className="w-20 bg-[#181c26] border border-[#283042] rounded px-2 py-1 font-mono"
              />
            )}
          </div>
        )}

        {/* Output Device Selector */}
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-slate-400 shrink-0">Output:</span>
          <select
            value={outId}
            onChange={(e) => {
              setOutId(e.target.value);
              void liveAuditionEngine.setOutputDevice(e.target.value);
            }}
            className="flex-1 bg-[#181c26] border border-[#283042] rounded px-1.5 py-1 text-[11px] text-slate-200 truncate"
          >
            <option value="">System Default Output</option>
            {outputDevices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Output ${i + 1}`}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span className="truncate max-w-[200px]">
            Source: <span className="text-slate-200">{srcInfo.label}</span>
          </span>
          <label className="flex items-center gap-1 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={walkAround}
              onChange={(e) => setWalkAround(e.target.checked)}
              className="accent-amber-500"
            />
            <span>Walk (WASD/QE)</span>
          </label>
          <label className="flex items-center gap-1 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={playbackLocked}
              onChange={(e) => setPlaybackLocked(e.target.checked)}
              className="accent-sky-500"
            />
            <span>Lock Play</span>
          </label>
        </div>

        {/* Active Listener / Receiver & Speaker Bus Summary */}
        {project && (
          <div className="border-t border-[#232938] pt-1.5 space-y-1.5 text-[10px]">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-slate-400 shrink-0">Listener:</span>
              <select
                value={activeListenerId ?? project.microphones[0]?.id ?? ""}
                onChange={(e) => setActiveListenerId(e.target.value || null)}
                className="flex-1 bg-[#181c26] border border-[#283042] rounded px-1.5 py-0.5 text-[10px] text-emerald-200"
              >
                {project.microphones.length === 0 ? (
                  <option value="">Default Center Listener</option>
                ) : (
                  project.microphones.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.receiver_mode === "microphone" ? m.polar_pattern : "Binaural"})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="space-y-1 max-h-16 overflow-y-auto">
              <div className="flex justify-between text-slate-400">
                <span>Active Speakers ({project.speakers.filter((s) => s.enabled && !s.muted).length}/{project.speakers.length})</span>
                {liveRirMeta?.silent && <span className="text-rose-400 font-semibold">SILENT (0 active)</span>}
              </div>
              {project.speakers.map((spk) => (
                <div key={spk.id} className="flex items-center justify-between bg-[#10131a] px-1.5 py-0.5 rounded border border-[#222836]">
                  <span className={`truncate max-w-[115px] ${spk.enabled && !spk.muted ? "text-sky-200" : "text-slate-500 line-through"}`}>
                    {spk.name}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() =>
                        mutateProject((p) => {
                          const s = p.speakers.find((x) => x.id === spk.id);
                          if (s) s.muted = !s.muted;
                        })
                      }
                      className={`px-1 rounded text-[9px] border ${spk.muted ? "bg-rose-600/30 border-rose-500 text-rose-200" : "bg-[#181c26] border-[#283042] text-slate-300"}`}
                    >
                      M
                    </button>
                    <button
                      onClick={() =>
                        mutateProject((p) => {
                          const s = p.speakers.find((x) => x.id === spk.id);
                          if (s) s.polarity_invert = !s.polarity_invert;
                        })
                      }
                      className={`px-1 rounded text-[9px] border ${spk.polarity_invert ? "bg-amber-600/30 border-amber-500 text-amber-200" : "bg-[#181c26] border-[#283042] text-slate-300"}`}
                      title="Polarity Invert"
                    >
                      Ø
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Col 2: Gain Staging + Adaptive Quality + Acoustic A/B Snapshots */}
      <div className="col-span-4 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col gap-2 overflow-y-auto">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-200">
            Mix, Gain &amp; Adaptive Quality
          </span>
          <label className="flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.loudnessMatch}
              onChange={(e) => updateCfg({ loudnessMatch: e.target.checked })}
              className="accent-emerald-500"
            />
            <span>RMS Comp</span>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px]">
          <label>
            <div className="flex justify-between text-slate-400">
              <span>Dry / Wet</span>
              <span className="font-mono text-sky-300">{Math.round(cfg.dryWet * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={cfg.dryWet}
              onChange={(e) => updateCfg({ dryWet: Number(e.target.value) })}
              className="w-full accent-sky-400"
            />
          </label>
          <label>
            <div className="flex justify-between text-slate-400">
              <span>Master Vol</span>
              <span className="font-mono text-slate-200">{Math.round(cfg.masterVolume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.4}
              step={0.02}
              value={cfg.masterVolume}
              onChange={(e) => updateCfg({ masterVolume: Number(e.target.value) })}
              className="w-full accent-emerald-400"
            />
          </label>
          <label>
            <div className="flex justify-between text-slate-400">
              <span>Input Gain</span>
              <span className="font-mono text-slate-200">{cfg.inputGainDb} dB</span>
            </div>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.5}
              value={cfg.inputGainDb}
              onChange={(e) => updateCfg({ inputGainDb: Number(e.target.value) })}
              className="w-full accent-sky-400"
            />
          </label>
          <label>
            <div className="flex justify-between text-slate-400">
              <span>Output Trim</span>
              <span className="font-mono text-slate-200">{cfg.outputGainDb} dB</span>
            </div>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.5}
              value={cfg.outputGainDb}
              onChange={(e) => updateCfg({ outputGainDb: Number(e.target.value) })}
              className="w-full accent-sky-400"
            />
          </label>
        </div>

        {/* 4 Adaptive Quality Tiers */}
        <div className="border-t border-[#232938] pt-1.5 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-slate-400">Simulation Quality</span>
            <label className="flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoQuality}
                onChange={(e) => setAutoQuality(e.target.checked)}
                className="accent-sky-500"
              />
              <span>Auto-Adapt on Drag</span>
            </label>
          </div>
          <div className="grid grid-cols-4 gap-1 text-[10px]">
            {(
              [
                ["fast", "FAST"],
                ["balanced", "BALANCED"],
                ["accurate", "ACCURATE"],
                ["high_quality", "HIGH QUAL"],
              ] as Array<[SimulationQuality, string]>
            ).map(([q, lbl]) => (
              <button
                key={q}
                onClick={() => setLiveQuality(q)}
                className={`py-1 rounded border font-medium ${
                  liveQuality === q
                    ? "bg-sky-600/25 border-sky-500/50 text-sky-200"
                    : "bg-[#181c26] border-[#252c3d] text-slate-400"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Synchronized Loudness-Matched A/B Snapshots */}
        <div className="border-t border-[#232938] pt-1.5 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold text-amber-300">
              Synchronized A/B Room Comparison
            </span>
            <button
              onClick={() => saveAuditionSnapshot()}
              className="px-2 py-0.5 rounded bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-[10px] text-amber-200 flex items-center gap-1"
            >
              <Camera className="w-3 h-3" />
              <span>Save Snapshot</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-1 text-[10px]">
            <button
              onClick={() => selectAuditionSlot("live")}
              className={`px-2 py-1 rounded border ${
                activeAuditionSlot === "live"
                  ? "bg-emerald-600/25 border-emerald-500 text-emerald-200"
                  : "bg-[#181c26] border-[#252c3d] text-slate-300"
              }`}
            >
              Live Room
            </button>
            <button
              onClick={() => selectAuditionSlot("dry")}
              className={`px-2 py-1 rounded border ${
                activeAuditionSlot === "dry"
                  ? "bg-amber-600/25 border-amber-500 text-amber-200"
                  : "bg-[#181c26] border-[#252c3d] text-slate-300"
              }`}
            >
              Original Dry
            </button>
            {auditionSnapshots.map((snap, idx) => (
              <div key={snap.id} className="flex items-center">
                <button
                  onClick={() => selectAuditionSlot(snap.id)}
                  className={`px-2 py-1 rounded-l border ${
                    activeAuditionSlot === snap.id
                      ? "bg-sky-600/25 border-sky-500 text-sky-200"
                      : "bg-[#181c26] border-[#252c3d] text-slate-300"
                  }`}
                  title={snap.label}
                >
                  Snap {String.fromCharCode(65 + idx)} ({snap.meta.midband_eyring_rt60_s}s)
                </button>
                <button
                  onClick={() => removeAuditionSnapshot(snap.id)}
                  className="px-1 py-1 rounded-r border border-l-0 border-[#252c3d] bg-[#181c26] text-slate-500 hover:text-rose-400"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Col 3: Live Waveform, RMS/Peak Meters, Clipping, Latency & Active IR Telemetry */}
      <div className="col-span-4 bg-[#141821] border border-[#232938] rounded p-2.5 flex flex-col gap-2 overflow-hidden">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-emerald-400" />
            <span>Meters, Waveform &amp; Active IR</span>
          </span>
          <div className="flex items-center gap-1.5">
            {telemetry.isCrossfading && (
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/40 font-mono">
                XFADING
              </span>
            )}
            <span
              className={`text-[9px] px-1.5 py-0.5 rounded border font-mono flex items-center gap-1 ${
                telemetry.clipped
                  ? "bg-rose-600/30 text-rose-200 border-rose-500"
                  : "bg-[#10131a] text-slate-500 border-[#232938]"
              }`}
            >
              <AlertOctagon className="w-2.5 h-2.5" />
              {telemetry.clipped ? "CLIP" : "SAFE"}
            </span>
          </div>
        </div>

        {/* Live Waveform (Dry In cyan vs Room Out emerald) */}
        <svg viewBox="0 0 260 66" className="w-full h-16 bg-[#0d1017] border border-[#222836] rounded">
          <line x1="0" y1="33" x2="260" y2="33" stroke="#1e2536" strokeWidth="1" />
          <path d={wavePath(telemetry.waveformIn, 33, 28)} fill="none" stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="1.2" />
          <path d={wavePath(telemetry.waveformOut, 33, 28)} fill="none" stroke="#10b981" strokeWidth="1.5" />
        </svg>

        {/* Input / Output RMS & Peak Bars */}
        <div className="space-y-1 font-mono text-[10px]">
          <div>
            <div className="flex justify-between text-slate-400">
              <span>IN (RMS / Peak)</span>
              <span className="text-sky-300">{telemetry.inputRmsDb.toFixed(1)} / {telemetry.inputPeakDb.toFixed(1)} dBFS</span>
            </div>
            <div className="h-1.5 bg-[#0d1017] rounded overflow-hidden">
              <div className="h-full bg-sky-500 transition-all duration-75" style={{ width: `${dbToPercent(telemetry.inputRmsDb)}%` }} />
            </div>
          </div>
          <div>
            <div className="flex justify-between text-slate-400">
              <span>OUT (L / R RMS | Corr)</span>
              <span className="text-emerald-300">
                {telemetry.leftRmsDb.toFixed(1)} / {telemetry.rightRmsDb.toFixed(1)} dB | r={telemetry.stereoCorrelation.toFixed(2)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <div className="h-1.5 bg-[#0d1017] rounded overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${telemetry.clipped ? "bg-rose-500" : "bg-emerald-500"}`}
                  style={{ width: `${dbToPercent(telemetry.leftRmsDb)}%` }}
                />
              </div>
              <div className="h-1.5 bg-[#0d1017] rounded overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${telemetry.clipped ? "bg-rose-500" : "bg-teal-400"}`}
                  style={{ width: `${dbToPercent(telemetry.rightRmsDb)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Active IR & Partitioned FFT Latency Telemetry */}
        <div className="bg-[#10131a] border border-[#222836] rounded p-2 font-mono text-[10px] space-y-0.5 text-slate-300">
          <div className="flex justify-between">
            <span className="text-slate-500">IR Bank / Partitions:</span>
            <span>Bank {telemetry.activeBank} ({telemetry.numPartitions} × 128)</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">IR Length / Eyring RT60:</span>
            <span className="text-sky-300">
              {liveRirMeta ? `${liveRirMeta.duration_s}s / ${liveRirMeta.midband_eyring_rt60_s}s` : "Pending"}
            </span>
          </div>
          {(liveRirMeta as any)?.binaural_telemetry && (
            <div className="flex justify-between">
              <span className="text-slate-500">Binaural ILD / Dist:</span>
              <span className="text-amber-300">
                ILD {(liveRirMeta as any).binaural_telemetry.ild_db} dB |{" "}
                {(liveRirMeta as any).binaural_telemetry.speakers?.[0]?.distance_m ?? "—"} m
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-slate-500">Latency (Audio / Sim):</span>
            <span>
              {telemetry.contextLatencyMs} ms / {liveRirMeta ? `${liveRirMeta.backend_ms} ms` : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Engine / Cache:</span>
            <span className="truncate max-w-[160px]">
              {liveRirMeta ? `${liveRirMeta.source}${liveRirMeta.cache_hit ? " (cached)" : ""}` : "—"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
