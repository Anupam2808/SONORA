/**
 * Acoustic test signal generators + WAV PCM encoder for browser-based testing.
 */

export type TestSignalKind =
  | "sine"
  | "white_noise"
  | "pink_noise"
  | "brown_noise"
  | "exp_sweep"
  | "impulse"
  | "tone_burst";

export interface TestSignalOptions {
  kind: TestSignalKind;
  sampleRate: number;
  durationS: number;
  amplitude: number; // 0.0 - 0.8 conservative cap
  frequencyHz: number;
  sweepStartHz: number;
  sweepEndHz: number;
}

export function generateTestSignalSamples(opts: TestSignalOptions): Float32Array {
  const fs = opts.sampleRate;
  const n = Math.max(256, Math.floor(opts.durationS * fs));
  const amp = Math.max(0.01, Math.min(0.85, opts.amplitude));
  const out = new Float32Array(n);

  if (opts.kind === "sine") {
    for (let i = 0; i < n; i++) {
      out[i] = amp * Math.sin((2 * Math.PI * opts.frequencyHz * i) / fs);
    }
  } else if (opts.kind === "white_noise") {
    for (let i = 0; i < n; i++) {
      out[i] = amp * (Math.random() * 2 - 1);
    }
  } else if (opts.kind === "pink_noise") {
    // Paul Kellet's refined Voss-McCartney pink noise filter
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      out[i] = Math.max(-1, Math.min(1, amp * pink));
    }
  } else if (opts.kind === "brown_noise") {
    let last = 0;
    for (let i = 0; i < n; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      out[i] = Math.max(-1, Math.min(1, amp * last * 3.5));
    }
  } else if (opts.kind === "exp_sweep") {
    const f1 = Math.max(20, opts.sweepStartHz);
    const f2 = Math.min(fs * 0.45, Math.max(f1 + 10, opts.sweepEndHz));
    const T = opts.durationS;
    const w1 = 2 * Math.PI * f1;
    const L = Math.log(f2 / f1);
    const k = (w1 * T) / L;
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      const phase = k * (Math.exp((t / T) * L) - 1);
      out[i] = amp * Math.sin(phase);
    }
  } else if (opts.kind === "impulse") {
    const idx = Math.floor(0.05 * fs);
    if (idx < n) out[idx] = amp;
  } else if (opts.kind === "tone_burst") {
    const burstLen = Math.floor(0.08 * fs);
    const period = Math.floor(0.4 * fs);
    for (let i = 0; i < n; i++) {
      const mod = i % period;
      if (mod < burstLen) {
        const win = 0.5 * (1 - Math.cos((2 * Math.PI * mod) / burstLen));
        out[i] = amp * win * Math.sin((2 * Math.PI * opts.frequencyHz * i) / fs);
      }
    }
  }

  // Smooth 15ms fade-in/out except impulse
  if (opts.kind !== "impulse") {
    const fade = Math.min(Math.floor(0.015 * fs), Math.floor(n / 8));
    for (let i = 0; i < fade; i++) {
      const g = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
      out[i] *= g;
      out[n - 1 - i] *= g;
    }
  }
  return out;
}

export function encodeFloat32ToWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // mono
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}
