import { encodeFloat32ToWavBlob, generateTestSignalSamples } from "./testSignals";

export interface LiveMicCapture {
  ctx: AudioContext;
  stream: MediaStream;
  analyser: AnalyserNode;
  stop: () => void;
}

export async function startLiveMicMonitor(deviceId?: string): Promise<LiveMicCapture> {
  const constraints: MediaStreamConstraints = {
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      // Request raw measurement-like capture where supported by browser
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  src.connect(analyser);

  return {
    ctx,
    stream,
    analyser,
    stop: () => {
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}

/**
 * Guided sweep playback + simultaneous microphone recording into a PCM WAV Blob.
 * Uses ScriptProcessorNode fallback cleanly inside AudioContext for reliable cross-browser PCM capture.
 */
export async function runSweepMeasurementCapture(opts: {
  deviceId?: string;
  sweepStartHz: number;
  sweepEndHz: number;
  sweepDurationS: number;
  amplitude: number;
}): Promise<{ recordedWav: Blob; sampleRate: number; peakDbfs: number; rmsDbfs: number }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const ctx = new AudioContext();
  const fs = ctx.sampleRate;
  const sweep = generateTestSignalSamples({
    kind: "exp_sweep",
    sampleRate: fs,
    durationS: opts.sweepDurationS,
    amplitude: opts.amplitude,
    frequencyHz: 1000,
    sweepStartHz: opts.sweepStartHz,
    sweepEndHz: opts.sweepEndHz,
  });

  const totalRecordS = opts.sweepDurationS + 1.5; // capture reverberant tail
  const recordedChunks: Float32Array[] = [];

  const micSrc = ctx.createMediaStreamSource(stream);
  const recorder = ctx.createScriptProcessor(4096, 1, 1);
  const silentSink = ctx.createGain();
  silentSink.gain.value = 0;

  recorder.onaudioprocess = (ev) => {
    const ch = ev.inputBuffer.getChannelData(0);
    recordedChunks.push(new Float32Array(ch));
  };

  micSrc.connect(recorder);
  recorder.connect(silentSink);
  silentSink.connect(ctx.destination);

  // Play sweep through speakers
  const sweepBuf = ctx.createBuffer(1, sweep.length, fs);
  sweepBuf.getChannelData(0).set(sweep);
  const player = ctx.createBufferSource();
  player.buffer = sweepBuf;
  player.connect(ctx.destination);
  player.start(ctx.currentTime + 0.15);

  await new Promise((resolve) => setTimeout(resolve, (totalRecordS + 0.25) * 1000));

  player.stop();
  micSrc.disconnect();
  recorder.disconnect();
  silentSink.disconnect();
  stream.getTracks().forEach((t) => t.stop());
  await ctx.close();

  const totalLen = recordedChunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Float32Array(totalLen);
  let pos = 0;
  let sumSq = 0;
  let peak = 0;
  for (const c of recordedChunks) {
    merged.set(c, pos);
    pos += c.length;
    for (let i = 0; i < c.length; i++) {
      sumSq += c[i] * c[i];
      if (Math.abs(c[i]) > peak) peak = Math.abs(c[i]);
    }
  }

  const rmsDbfs = 20 * Math.log10(Math.max(1e-6, Math.sqrt(sumSq / Math.max(1, totalLen))));
  const peakDbfs = 20 * Math.log10(Math.max(1e-6, peak));
  const recordedWav = encodeFloat32ToWavBlob(merged, fs);

  return {
    recordedWav,
    sampleRate: fs,
    peakDbfs: Number(peakDbfs.toFixed(1)),
    rmsDbfs: Number(rmsDbfs.toFixed(1)),
  };
}
