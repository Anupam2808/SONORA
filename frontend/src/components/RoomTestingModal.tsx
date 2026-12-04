import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, Mic, Play, Radio, Square, X } from "lucide-react";
import { Bar, BarChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { sonoraApi } from "../api/client";
import { runSweepMeasurementCapture, startLiveMicMonitor, type LiveMicCapture } from "../audio/roomTesting";
import { generateTestSignalSamples, type TestSignalKind } from "../audio/testSignals";
import { useSonoraStore } from "../store/useSonoraStore";

export const RoomTestingModal: React.FC = () => {
  const { showRoomTestingModal, setModal, addLog } = useSonoraStore();

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [monitoring, setMonitoring] = useState(false);
  const [liveRms, setLiveRms] = useState(-90);
  const [livePeak, setLivePeak] = useState(-90);
  const [liveSpectrum, setLiveSpectrum] = useState<Array<{ bin: number; db: number }>>([]);
  const captureRef = useRef<LiveMicCapture | null>(null);

  // Test signal generator
  const [sigKind, setSigKind] = useState<TestSignalKind>("pink_noise");
  const [sigFreq, setSigFreq] = useState(1000);
  const [sigAmp, setSigAmp] = useState(0.2);
  const [sigDur, setSigDur] = useState(2.5);
  const sigPlayerRef = useRef<{ ctx: AudioContext; src: AudioBufferSourceNode } | null>(null);

  // Guided sweep measurement
  const [sweepStartHz, setSweepStartHz] = useState(60);
  const [sweepEndHz, setSweepEndHz] = useState(10000);
  const [sweepDurS, setSweepDurS] = useState(3.0);
  const [measuring, setMeasuring] = useState(false);
  const [lastRecordingBlob, setLastRecordingBlob] = useState<Blob | null>(null);
  const [measResult, setMeasResult] = useState<{
    classification: string;
    disclaimer: string;
    peak_dbfs: number;
    noise_floor_dbfs: number;
    estimated_rt60_s: number | null;
    edt_s: number | null;
    t20_s: number | null;
    t30_s: number | null;
    rt60_by_band: Record<string, number | null>;
    freq_response: Array<{ frequency_hz: number; magnitude_db: number }>;
    waveform: Array<{ time_ms: number; amplitude: number }>;
  } | null>(null);

  useEffect(() => {
    if (!showRoomTestingModal) {
      captureRef.current?.stop();
      captureRef.current = null;
      setMonitoring(false);
      return;
    }
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => setDevices(list.filter((d) => d.kind === "audioinput")))
      .catch(() => {});
  }, [showRoomTestingModal]);

  useEffect(() => {
    if (!monitoring || !captureRef.current) return;
    const analyser = captureRef.current.analyser;
    const timeData = new Float32Array(analyser.fftSize);
    const freqData = new Float32Array(analyser.frequencyBinCount);

    const id = setInterval(() => {
      analyser.getFloatTimeDomainData(timeData);
      analyser.getFloatFrequencyData(freqData);
      let sum = 0;
      let pk = 0;
      for (let i = 0; i < timeData.length; i++) {
        sum += timeData[i] * timeData[i];
        if (Math.abs(timeData[i]) > pk) pk = Math.abs(timeData[i]);
      }
      setLiveRms(Number((20 * Math.log10(Math.max(1e-5, Math.sqrt(sum / timeData.length)))).toFixed(1)));
      setLivePeak(Number((20 * Math.log10(Math.max(1e-5, pk))).toFixed(1)));

      const step = Math.max(1, Math.floor(freqData.length / 40));
      const bins = [];
      for (let i = 0; i < 40; i++) {
        bins.push({ bin: i + 1, db: Number(Math.max(-96, freqData[i * step]).toFixed(1)) });
      }
      setLiveSpectrum(bins);
    }, 80);

    return () => clearInterval(id);
  }, [monitoring]);

  if (!showRoomTestingModal) return null;

  const toggleLiveMonitor = async () => {
    if (monitoring) {
      captureRef.current?.stop();
      captureRef.current = null;
      setMonitoring(false);
      return;
    }
    try {
      const cap = await startLiveMicMonitor(selectedDeviceId || undefined);
      captureRef.current = cap;
      setMonitoring(true);
      addLog("info", "Started real-world browser microphone live monitor (uncalibrated).");
    } catch (e) {
      addLog("error", `Microphone access failed: ${(e as Error).message}`);
    }
  };

  const playTestSignal = () => {
    if (sigPlayerRef.current) {
      try {
        sigPlayerRef.current.src.stop();
        void sigPlayerRef.current.ctx.close();
      } catch {}
      sigPlayerRef.current = null;
    }
    const ctx = new AudioContext();
    const samples = generateTestSignalSamples({
      kind: sigKind,
      sampleRate: ctx.sampleRate,
      durationS: sigDur,
      amplitude: sigAmp,
      frequencyHz: sigFreq,
      sweepStartHz,
      sweepEndHz,
    });
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start();
    sigPlayerRef.current = { ctx, src };
  };

  const handleRunSweepMeasurement = async () => {
    setMeasuring(true);
    try {
      if (monitoring) {
        captureRef.current?.stop();
        captureRef.current = null;
        setMonitoring(false);
      }
      const cap = await runSweepMeasurementCapture({
        deviceId: selectedDeviceId || undefined,
        sweepStartHz,
        sweepEndHz,
        sweepDurationS: sweepDurS,
        amplitude: sigAmp,
      });
      setLastRecordingBlob(cap.recordedWav);
      const analyzed = await sonoraApi.analyzeRecordedSweep({
        wavBlob: cap.recordedWav,
        sweepStartHz,
        sweepEndHz,
        sweepDurationS: sweepDurS,
      });
      setMeasResult(analyzed);
      addLog("info", `Real-world sweep measurement analyzed: Est RT60=${analyzed.estimated_rt60_s ?? "N/A"} s.`);
    } catch (e) {
      addLog("error", `Sweep measurement failed: ${(e as Error).message}`);
    } finally {
      setMeasuring(false);
    }
  };

  const exportCsv = () => {
    if (!measResult) return;
    const rows = [
      "metric,value",
      `classification,${measResult.classification}`,
      `estimated_rt60_s,${measResult.estimated_rt60_s ?? ""}`,
      `edt_s,${measResult.edt_s ?? ""}`,
      `t20_s,${measResult.t20_s ?? ""}`,
      `t30_s,${measResult.t30_s ?? ""}`,
      `noise_floor_dbfs,${measResult.noise_floor_dbfs}`,
      `peak_dbfs,${measResult.peak_dbfs}`,
      ...Object.entries(measResult.rt60_by_band).map(([b, v]) => `rt60_${b}hz_s,${v ?? ""}`),
    ];
    const blob = new Blob([rows.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sonora_room_measurement.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportHtmlReport = () => {
    if (!measResult) return;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>SONORA Measurement Report</title>
    <style>body{font-family:sans-serif;max-width:760px;margin:2rem auto;color:#111}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 10px;text-align:left}</style></head>
    <body><h1>SONORA Acoustic Measurement Report</h1>
    <p><strong>Classification:</strong> ${measResult.classification}</p>
    <p><strong>Disclaimer:</strong> ${measResult.disclaimer}</p>
    <table><tr><th>Metric</th><th>Value</th></tr>
    <tr><td>Estimated Broadband RT60 (s)</td><td>${measResult.estimated_rt60_s ?? "N/A"}</td></tr>
    <tr><td>EDT / T20 / T30 (s)</td><td>${measResult.edt_s ?? "-"} / ${measResult.t20_s ?? "-"} / ${measResult.t30_s ?? "-"}</td></tr>
    <tr><td>Noise Floor / Peak (dBFS)</td><td>${measResult.noise_floor_dbfs} / ${measResult.peak_dbfs}</td></tr>
    </table><h2>Octave-Band RT60 Estimates</h2><table><tr><th>Band (Hz)</th><th>RT60 (s)</th></tr>
    ${Object.entries(measResult.rt60_by_band).map(([b, v]) => `<tr><td>${b} Hz</td><td>${v ?? "N/A"}</td></tr>`).join("")}
    </table></body></html>`;
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sonora_measurement_report.html";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[620px] bg-[#12151c] border border-[#2a3142] rounded-lg shadow-2xl flex flex-col overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4 text-rose-400" />
            <span className="text-sm font-semibold text-slate-100">Real-World Room Acoustic Measurement Lab</span>
          </div>
          <button onClick={() => setModal("testing", false)} className="text-slate-400 hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Important Calibration & OS Warning Banner */}
        <div className="mx-4 mt-3 px-3 py-2 rounded bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <div>
            <strong>Uncalibrated Browser Measurement Notice:</strong> Browser microphone capture does not measure calibrated absolute dB SPL. Operating-system AGC, noise suppression, or laptop microphone frequency response may alter readings. For best accuracy, use an external USB audio interface / measurement microphone and disable OS audio enhancements.
          </div>
        </div>

        <div className="flex-1 grid grid-cols-12 gap-3 p-4 overflow-hidden">
          {/* Left Column: Mic Input + Signal Generator + Guided Sweep */}
          <div className="col-span-5 flex flex-col gap-3 overflow-y-auto pr-1">
            <div className="bg-[#161a24] border border-[#252c3d] rounded p-3 space-y-2">
              <div className="font-semibold text-slate-200">1. Measurement Microphone &amp; Live Monitor</div>
              <select
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="w-full bg-[#11141c] border border-[#283042] rounded px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="">Default System Microphone</option>
                {devices.map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Microphone ${i + 1}`}
                  </option>
                ))}
              </select>

              <div className="flex items-center justify-between gap-2">
                <button
                  onClick={() => void toggleLiveMonitor()}
                  className={`flex-1 py-1.5 rounded border font-medium flex items-center justify-center gap-1.5 ${
                    monitoring
                      ? "bg-rose-600/25 border-rose-500/50 text-rose-200"
                      : "bg-emerald-600/20 border-emerald-500/40 text-emerald-200"
                  }`}
                >
                  {monitoring ? <Square className="w-3.5 h-3.5 fill-current" /> : <Radio className="w-3.5 h-3.5" />}
                  <span>{monitoring ? "Stop Live Monitor" : "Start Live Mic Monitor"}</span>
                </button>
                <div className="font-mono text-[10px] text-slate-300 bg-[#10131a] px-2 py-1.5 rounded border border-[#222836]">
                  RMS {liveRms} / Pk {livePeak} dBFS
                </div>
              </div>
            </div>

            <div className="bg-[#161a24] border border-[#252c3d] rounded p-3 space-y-2">
              <div className="font-semibold text-slate-200">2. Test Signal Generator (Conservative Output Cap)</div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={sigKind}
                  onChange={(e) => setSigKind(e.target.value as TestSignalKind)}
                  className="bg-[#11141c] border border-[#283042] rounded px-2 py-1 text-xs"
                >
                  <option value="pink_noise">Pink Noise</option>
                  <option value="white_noise">White Noise</option>
                  <option value="brown_noise">Brown Noise</option>
                  <option value="sine">Sine Wave</option>
                  <option value="exp_sweep">Exponential Sweep</option>
                  <option value="impulse">Impulse Click</option>
                  <option value="tone_burst">Tone Bursts</option>
                </select>
                <input
                  type="number"
                  value={sigFreq}
                  min={20}
                  max={18000}
                  onChange={(e) => setSigFreq(Number(e.target.value))}
                  className="bg-[#11141c] border border-[#283042] rounded px-2 py-1 text-xs font-mono"
                  title="Frequency (Hz)"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-400">
                <label>
                  Level ({Math.round(sigAmp * 100)}% safe)
                  <input
                    type="range"
                    min={0.02}
                    max={0.6}
                    step={0.02}
                    value={sigAmp}
                    onChange={(e) => setSigAmp(Number(e.target.value))}
                    className="w-full accent-sky-400"
                  />
                </label>
                <label>
                  Duration ({sigDur} s)
                  <input
                    type="range"
                    min={0.5}
                    max={6}
                    step={0.5}
                    value={sigDur}
                    onChange={(e) => setSigDur(Number(e.target.value))}
                    className="w-full accent-sky-400"
                  />
                </label>
              </div>
              <button
                onClick={playTestSignal}
                className="w-full py-1.5 rounded bg-sky-600/25 hover:bg-sky-600/35 border border-sky-500/40 text-sky-200 flex items-center justify-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Play Test Signal</span>
              </button>
            </div>

            <div className="bg-[#161a24] border border-[#252c3d] rounded p-3 space-y-2">
              <div className="font-semibold text-slate-200">3. Guided Sweep → IR &amp; RT60 Measurement</div>
              <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                <label className="flex flex-col">
                  <span className="text-slate-400">Start Hz</span>
                  <input
                    type="number"
                    value={sweepStartHz}
                    onChange={(e) => setSweepStartHz(Number(e.target.value))}
                    className="bg-[#11141c] border border-[#283042] rounded px-1.5 py-1 font-mono"
                  />
                </label>
                <label className="flex flex-col">
                  <span className="text-slate-400">End Hz</span>
                  <input
                    type="number"
                    value={sweepEndHz}
                    onChange={(e) => setSweepEndHz(Number(e.target.value))}
                    className="bg-[#11141c] border border-[#283042] rounded px-1.5 py-1 font-mono"
                  />
                </label>
                <label className="flex flex-col">
                  <span className="text-slate-400">Sweep (s)</span>
                  <input
                    type="number"
                    step={0.5}
                    value={sweepDurS}
                    onChange={(e) => setSweepDurS(Number(e.target.value))}
                    className="bg-[#11141c] border border-[#283042] rounded px-1.5 py-1 font-mono"
                  />
                </label>
              </div>

              <button
                onClick={() => void handleRunSweepMeasurement()}
                disabled={measuring}
                className="w-full py-2 rounded bg-rose-600/25 hover:bg-rose-600/35 border border-rose-500/50 text-rose-100 font-semibold disabled:opacity-40"
              >
                {measuring ? "Playing Sweep & Recording Room..." : "Run Sweep Measurement & Deconvolve"}
              </button>
            </div>
          </div>

          {/* Right Column: Live Spectrum + Measured Results */}
          <div className="col-span-7 flex flex-col gap-3 overflow-hidden">
            <div className="h-44 bg-[#161a24] border border-[#252c3d] rounded p-2.5 flex flex-col">
              <div className="text-[11px] font-semibold text-slate-300 mb-1">
                Live Microphone FFT Spectrum (dBFS, uncalibrated)
              </div>
              <div className="flex-1 min-h-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={liveSpectrum}>
                    <XAxis dataKey="bin" stroke="#64748b" fontSize={9} />
                    <YAxis domain={[-96, 0]} stroke="#64748b" fontSize={9} />
                    <Bar dataKey="db" fill="#10b981" isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="flex-1 bg-[#161a24] border border-[#252c3d] rounded p-3 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold text-sky-300">Measured Room Impulse &amp; RT60 Results</span>
                {measResult && (
                  <div className="flex gap-1.5">
                    {lastRecordingBlob && (
                      <button
                        onClick={() => {
                          const url = URL.createObjectURL(lastRecordingBlob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = "recorded_room_sweep.wav";
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="px-2 py-1 rounded bg-[#1e2432] text-[10px] text-slate-200 flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" /> WAV
                      </button>
                    )}
                    <button onClick={exportCsv} className="px-2 py-1 rounded bg-[#1e2432] text-[10px] text-slate-200">
                      CSV
                    </button>
                    <button onClick={exportHtmlReport} className="px-2 py-1 rounded bg-[#1e2432] text-[10px] text-slate-200">
                      Report
                    </button>
                  </div>
                )}
              </div>

              {!measResult ? (
                <div className="flex-1 flex items-center justify-center text-slate-500">
                  Run a sweep measurement to extract room impulse response, frequency response, and RT60 estimates.
                </div>
              ) : (
                <div className="flex-1 flex flex-col gap-2 overflow-hidden">
                  <div className="grid grid-cols-4 gap-2 font-mono text-[11px]">
                    <div className="bg-[#10131a] p-1.5 rounded border border-[#222836]">
                      <div className="text-[9px] text-slate-400">Est RT60</div>
                      <div className="text-sky-300 font-semibold">{measResult.estimated_rt60_s ?? "N/A"} s</div>
                    </div>
                    <div className="bg-[#10131a] p-1.5 rounded border border-[#222836]">
                      <div className="text-[9px] text-slate-400">EDT / T20</div>
                      <div>{measResult.edt_s ?? "-"} / {measResult.t20_s ?? "-"} s</div>
                    </div>
                    <div className="bg-[#10131a] p-1.5 rounded border border-[#222836]">
                      <div className="text-[9px] text-slate-400">Noise Floor</div>
                      <div>{measResult.noise_floor_dbfs} dBFS</div>
                    </div>
                    <div className="bg-[#10131a] p-1.5 rounded border border-[#222836]">
                      <div className="text-[9px] text-slate-400">Peak</div>
                      <div>{measResult.peak_dbfs} dBFS</div>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={measResult.freq_response}>
                        <XAxis dataKey="frequency_hz" stroke="#64748b" fontSize={9} tickFormatter={(v) => `${Math.round(v)}`} />
                        <YAxis stroke="#64748b" fontSize={9} unit="dB" />
                        <Tooltip contentStyle={{ backgroundColor: "#11141c", borderColor: "#283042", fontSize: 11 }} />
                        <Line type="monotone" dataKey="magnitude_db" stroke="#38bdf8" strokeWidth={1.8} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
