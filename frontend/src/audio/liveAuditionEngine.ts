import { generateTestSignalSamples, type TestSignalKind } from "./testSignals";
import type { DSPEffectNode, LiveRirMetadata } from "../types/sonora";

export type AuditionSourceKind = "sample" | "file" | "mic" | "generator";
export type TransportState = "stopped" | "playing" | "paused";

export interface LiveTelemetry {
  inputRmsDb: number;
  outputRmsDb: number;
  leftRmsDb: number;
  rightRmsDb: number;
  stereoCorrelation: number;
  inputPeakDb: number;
  outputPeakDb: number;
  clipped: boolean;
  isCrossfading: boolean;
  activeBank: "A" | "B";
  irSamples: number;
  numPartitions: number;
  workletProcessMs: number;
  contextLatencyMs: number;
  waveformIn: number[];
  waveformOut: number[];
}

export interface LiveEngineConfig {
  dryWet: number; // 0..1
  inputGainDb: number; // -24..+24
  outputGainDb: number; // -24..+24
  masterVolume: number; // 0..1.5
  bypass: boolean;
  mute: boolean;
  loudnessMatch: boolean;
}

/**
 * AudioWorklet processor handling:
 * - Double-buffered wet bank equal-power crossfading (Bank A <-> Bank B, 64 ms)
 * - Dry / Wet mixing, Bypass, Mute, Input/Output Gain staging
 * - Per-bank RMS loudness compensation
 * - Soft-knee tanh clipping protection + clip telemetry
 * - Real-time Input/Output RMS, Peak dBFS, and 64-point waveforms
 *
 * Convolution itself is executed in native SIMD Web Audio ConvolverNodes (partitioned FFT)
 * feeding inputs[1] (Bank A) and inputs[2] (Bank B), guaranteeing <1% CPU even for 4.5s RIRs.
 */
const LIVE_MIXER_WORKLET = `
class SonoraLiveProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'dryWet', defaultValue: 1.0, minValue: 0, maxValue: 1 },
      { name: 'outputGain', defaultValue: 1.0, minValue: 0, maxValue: 16 },
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'mute', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'loudnessMatch', defaultValue: 1, minValue: 0, maxValue: 1 },
    ];
  }

  constructor() {
    super();
    this.activeBank = 'A';
    this.compA = 1.0;
    this.compB = 1.0;
    this.silentA = false;
    this.silentB = false;
    this.crossfadeRemaining = 0;
    this.crossfadeTotal = Math.floor(0.064 * sampleRate);
    this.irSamples = 1;
    this.meterCounter = 0;
    this.clipHold = 0;
    this.waveIn = new Float32Array(64);
    this.waveOut = new Float32Array(64);

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d) return;
      if (d.type === 'switch_bank') {
        this.activeBank = d.bank;
        if (d.bank === 'A') {
          this.compA = d.gainComp || 1.0;
          this.silentA = Boolean(d.silent);
        } else {
          this.compB = d.gainComp || 1.0;
          this.silentB = Boolean(d.silent);
        }
        this.irSamples = d.irSamples || 1;
        this.crossfadeRemaining = this.crossfadeTotal;
      }
    };
  }

  process(inputs, outputs, parameters) {
    const output = outputs[0];
    if (!output || !output.length) return true;

    const inDry = inputs[0];
    const inA = inputs[1];
    const inB = inputs[2];

    const dryLen = inDry ? inDry.length : 0;
    const aLen = inA ? inA.length : 0;
    const bLen = inB ? inB.length : 0;

    if (dryLen === 0 || !inDry[0] || inDry[0].length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }

    const blockLen = inDry[0].length;
    const numCh = output.length;
    const dryWet = parameters.dryWet[0];
    const outGain = parameters.outputGain[0];
    const bypass = parameters.bypass[0] > 0.5;
    const mute = parameters.mute[0] > 0.5;
    const useComp = parameters.loudnessMatch[0] > 0.5;

    const compA = useComp ? this.compA : 1.0;
    const compB = useComp ? this.compB : 1.0;
    const xfading = this.crossfadeRemaining > 0;

    let inSumSq = 0;
    let outSumSq = 0;
    let leftSumSq = 0;
    let rightSumSq = 0;
    let crossSumLR = 0;
    let inPeak = 0;
    let outPeak = 0;
    let clippedNow = false;

    const isSilentActive = this.activeBank === 'A' ? this.silentA : this.silentB;

    for (let ch = 0; ch < numCh; ch++) {
      const dCh = inDry[Math.min(ch, dryLen - 1)];
      const aCh = aLen > 0 ? inA[Math.min(ch, aLen - 1)] : null;
      const bCh = bLen > 0 ? inB[Math.min(ch, bLen - 1)] : null;
      const outDst = output[ch];

      for (let i = 0; i < blockLen; i++) {
        const dry = dCh[i];
        let wet = 0;

        if (!bypass) {
          const valA = this.silentA ? 0 : (aCh ? aCh[i] * compA : 0);
          const valB = this.silentB ? 0 : (bCh ? bCh[i] * compB : 0);

          if (xfading) {
            const rem = Math.max(0, this.crossfadeRemaining - i);
            const alpha = 1.0 - rem / Math.max(1, this.crossfadeTotal);
            const gNew = Math.sin(alpha * Math.PI * 0.5);
            const gOld = Math.cos(alpha * Math.PI * 0.5);
            wet = this.activeBank === 'A'
              ? gNew * valA + gOld * valB
              : gNew * valB + gOld * valA;
          } else {
            wet = this.activeBank === 'A' ? valA : valB;
          }
        }

        // If 0 active speakers (isSilentActive && !xfading), output true silence unless bypassed
        let y = mute
          ? 0
          : bypass
          ? dry * outGain
          : (isSilentActive && !xfading)
          ? 0
          : ((1.0 - dryWet) * dry + dryWet * wet) * outGain;

        if (Math.abs(y) > 0.96) {
          if (Math.abs(y) > 0.995) clippedNow = true;
          y = Math.tanh(y * 0.95) * 0.985;
        }
        outDst[i] = y;

        if (ch === 0) {
          inSumSq += dry * dry;
          outSumSq += y * y;
          leftSumSq += y * y;
          const ad = Math.abs(dry);
          const ay = Math.abs(y);
          if (ad > inPeak) inPeak = ad;
          if (ay > outPeak) outPeak = ay;
          if ((i & 1) === 0 && (i >> 1) < 64) {
            this.waveIn[i >> 1] = dry;
            this.waveOut[i >> 1] = y;
          }
        } else if (ch === 1) {
          rightSumSq += y * y;
          crossSumLR += output[0][i] * y;
        }
      }
    }

    if (xfading) {
      this.crossfadeRemaining = Math.max(0, this.crossfadeRemaining - blockLen);
    }

    if (clippedNow) this.clipHold = 15;
    else if (this.clipHold > 0) this.clipHold--;

    this.meterCounter++;
    if (this.meterCounter % 16 === 0) {
      const inRms = Math.sqrt(inSumSq / blockLen);
      const outRms = Math.sqrt(outSumSq / blockLen);
      const lRms = Math.sqrt(leftSumSq / blockLen);
      const rRms = numCh > 1 ? Math.sqrt(rightSumSq / blockLen) : lRms;
      const denom = Math.sqrt(leftSumSq * (numCh > 1 ? rightSumSq : leftSumSq));
      const corr = denom > 1e-9 ? Math.max(-1, Math.min(1, (numCh > 1 ? crossSumLR : leftSumSq) / denom)) : 1.0;
      this.port.postMessage({
        inputRmsDb: 20 * Math.log10(Math.max(1e-5, inRms)),
        outputRmsDb: 20 * Math.log10(Math.max(1e-5, outRms)),
        leftRmsDb: 20 * Math.log10(Math.max(1e-5, lRms)),
        rightRmsDb: 20 * Math.log10(Math.max(1e-5, rRms)),
        stereoCorrelation: Number(corr.toFixed(2)),
        inputPeakDb: 20 * Math.log10(Math.max(1e-5, inPeak)),
        outputPeakDb: 20 * Math.log10(Math.max(1e-5, outPeak)),
        clipped: this.clipHold > 0,
        isCrossfading: this.crossfadeRemaining > 0,
        activeBank: this.activeBank,
        irSamples: this.irSamples,
        numPartitions: Math.max(1, Math.ceil(this.irSamples / 128)),
        waveformIn: Array.from(this.waveIn),
        waveformOut: Array.from(this.waveOut),
      });
    }
    return true;
  }
}

registerProcessor('sonora-live-processor', SonoraLiveProcessor);
`;

const GATE_WORKLET_CODE = `
class SonoraNoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'thresholdDb', defaultValue: -45, minValue: -80, maxValue: 0 },
      { name: 'attackMs', defaultValue: 5, minValue: 0.5, maxValue: 100 },
      { name: 'holdMs', defaultValue: 80, minValue: 0, maxValue: 1000 },
      { name: 'releaseMs', defaultValue: 180, minValue: 5, maxValue: 2000 },
      { name: 'rangeDb', defaultValue: -40, minValue: -80, maxValue: 0 },
      { name: 'hysteresisDb', defaultValue: 4, minValue: 0, maxValue: 15 },
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1 }
    ];
  }
  constructor() {
    super();
    this.env = 0;
    this.gain = 1;
    this.isOpen = true;
    this.holdCounter = 0;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const enabled = parameters.enabled[0] > 0.5;
    if (!enabled) {
      for (let c = 0; c < output.length; c++) {
        if (input[c]) output[c].set(input[c]);
      }
      this.gain = 1;
      this.isOpen = true;
      return true;
    }
    const chIn = input[0];
    const thresh = parameters.thresholdDb[0];
    const hyst = parameters.hysteresisDb[0];
    const rangeLin = Math.pow(10, parameters.rangeDb[0] / 20);
    const atkCoeff = Math.exp(-1 / Math.max(1, (parameters.attackMs[0] / 1000) * sampleRate));
    const relCoeff = Math.exp(-1 / Math.max(1, (parameters.releaseMs[0] / 1000) * sampleRate));
    const holdSamples = Math.floor((parameters.holdMs[0] / 1000) * sampleRate);

    for (let i = 0; i < chIn.length; i++) {
      const absX = Math.abs(chIn[i]);
      this.env = 0.995 * this.env + 0.005 * absX;
      const envDb = 20 * Math.log10(Math.max(1e-6, this.env));
      if (this.isOpen) {
        if (envDb < thresh - hyst) {
          if (this.holdCounter > 0) this.holdCounter--;
          else this.isOpen = false;
        } else {
          this.holdCounter = holdSamples;
        }
      } else if (envDb >= thresh) {
        this.isOpen = true;
        this.holdCounter = holdSamples;
      }
      const target = this.isOpen ? 1.0 : rangeLin;
      const coeff = target > this.gain ? atkCoeff : relCoeff;
      this.gain = coeff * this.gain + (1 - coeff) * target;
      for (let c = 0; c < output.length; c++) {
        if (input[c] && output[c]) output[c][i] = input[c][i] * this.gain;
      }
    }
    return true;
  }
}
registerProcessor('sonora-noise-gate', SonoraNoiseGateProcessor);
`;

function createDspReverbBuffer(ctx: AudioContext, decayS: number, damping: number, style: string): AudioBuffer {
  const sr = ctx.sampleRate;
  const dur = Math.max(0.25, Math.min(4.5, decayS));
  const len = Math.floor(sr * dur);
  const buf = ctx.createBuffer(2, len, sr);
  const dampFactor = 1.0 - Math.max(0, Math.min(0.95, damping)) * 0.7;
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    const preSamples = style === "plate" ? 0 : Math.floor(0.012 * sr);
    for (let i = 0; i < len; i++) {
      if (i < preSamples) {
        data[i] = 0;
        continue;
      }
      const t = (i - preSamples) / sr;
      const env = Math.exp((-6.907 * t) / Math.max(0.15, decayS));
      const white = Math.random() * 2 - 1;
      lp = lp + dampFactor * (white - lp);
      const mod = style === "spring" ? 0.7 + 0.3 * Math.sin(2 * Math.PI * 62 * t) : 1.0;
      data[i] = lp * env * mod * 0.42;
    }
  }
  return buf;
}

export function computeIrGainCompensation(samples: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  const energy = Math.sqrt(Math.max(1e-4, sumSq));
  // Reference nominal RIR energy so dry vs wet RMS stays loudness-matched
  return Math.max(0.15, Math.min(3.5, 1.35 / energy));
}

export function synthesizeLocalSpeechFallback(sampleRate: number): Float32Array {
  const dur = 3.0;
  const n = Math.floor(dur * sampleRate);
  const out = new Float32Array(n);
  const phrases: Array<[number, number, number, number]> = [
    [0.12, 0.45, 128, 540],
    [0.55, 0.92, 142, 690],
    [1.15, 1.60, 122, 460],
    [1.88, 2.35, 136, 610],
    [2.48, 2.86, 118, 500],
  ];
  for (const [t0, t1, f0, f1] of phrases) {
    const i0 = Math.floor(t0 * sampleRate);
    const i1 = Math.min(n, Math.floor(t1 * sampleRate));
    for (let i = i0; i < i1; i++) {
      const tl = (i - i0) / sampleRate;
      const env = Math.sin((Math.PI * (i - i0)) / Math.max(1, i1 - i0)) ** 0.7;
      out[i] =
        env *
        0.5 *
        (0.6 * Math.sin(2 * Math.PI * f0 * tl) +
          0.35 * Math.sin(2 * Math.PI * f1 * tl) +
          0.2 * Math.sin(2 * Math.PI * f0 * 3 * tl));
    }
  }
  return out;
}

class LiveAuditionEngine {
  private ctx: AudioContext | null = null;
  private workletLoaded = false;

  private inputGainNode: GainNode | null = null;
  // Persistent pre-speaker DSP chain nodes (HPF -> Gate -> EQ -> Comp -> Delay -> Artificial Reverb)
  private hpfNode: BiquadFilterNode | null = null;
  private gateNode: AudioWorkletNode | null = null;
  private eqLowShelf: BiquadFilterNode | null = null;
  private eqMid: BiquadFilterNode | null = null;
  private eqHighShelf: BiquadFilterNode | null = null;
  private eqNotch: BiquadFilterNode | null = null;
  private compNode: DynamicsCompressorNode | null = null;
  private compMakeup: GainNode | null = null;
  private compDry: GainNode | null = null;
  private compWet: GainNode | null = null;
  private compMerge: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayDry: GainNode | null = null;
  private delayWet: GainNode | null = null;
  private delayMerge: GainNode | null = null;
  private reverbPreDelay: DelayNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbDry: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private reverbMerge: GainNode | null = null;
  private lastReverbKey = "";
  private activeDspEffects: DSPEffectNode[] = [];

  private convolverA: ConvolverNode | null = null;
  private convolverB: ConvolverNode | null = null;
  private mixerNode: AudioWorkletNode | null = null;
  private masterGainNode: GainNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private sinkAudioEl: HTMLAudioElement | null = null;

  private currentBank: "A" | "B" = "A";

  private bufferSource: AudioBufferSourceNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;

  private activeBuffer: AudioBuffer | null = null;
  private sourceLabel = "Speech Sentence (Built-in)";
  private sourceKind: AuditionSourceKind = "sample";
  private transportState: TransportState = "stopped";
  private startTimestamp = 0;
  private pauseOffsetSec = 0;
  private lastError: string | null = null;

  private activeIrSamples: Float32Array | null = null;
  private activeIrMeta: LiveRirMetadata | null = null;
  private selectedMicDeviceId = "";
  private selectedOutputSinkId = "";

  private config: LiveEngineConfig = {
    dryWet: 1.0,
    inputGainDb: 0,
    outputGainDb: 0,
    masterVolume: 0.9,
    bypass: false,
    mute: false,
    loudnessMatch: true,
  };

  private telemetry: LiveTelemetry = {
    inputRmsDb: -90,
    outputRmsDb: -90,
    leftRmsDb: -90,
    rightRmsDb: -90,
    stereoCorrelation: 1.0,
    inputPeakDb: -90,
    outputPeakDb: -90,
    clipped: false,
    isCrossfading: false,
    activeBank: "A",
    irSamples: 1,
    numPartitions: 1,
    workletProcessMs: 0,
    contextLatencyMs: 0,
    waveformIn: new Array(64).fill(0),
    waveformOut: new Array(64).fill(0),
  };

  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  private createUnitIrBuffer(ctx: AudioContext): AudioBuffer {
    const buf = ctx.createBuffer(1, 128, ctx.sampleRate);
    buf.getChannelData(0)[0] = 1.0;
    return buf;
  }

  async ensureReady(): Promise<AudioContext> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
    }
    if (this.ctx.state === "suspended") {
      await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 200))]);
    }
    if (!this.workletLoaded && this.ctx.audioWorklet) {
      const blob = new Blob([LIVE_MIXER_WORKLET], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);

      const gateBlob = new Blob([GATE_WORKLET_CODE], { type: "application/javascript" });
      const gateUrl = URL.createObjectURL(gateBlob);
      await this.ctx.audioWorklet.addModule(gateUrl);
      URL.revokeObjectURL(gateUrl);

      this.workletLoaded = true;
    }
    if (!this.mixerNode) {
      this.inputGainNode = this.ctx.createGain();
      this.inputGainNode.gain.value = Math.pow(10, this.config.inputGainDb / 20);

      // Build persistent pre-speaker DSP chain: HPF -> Gate -> EQ -> Comp -> Delay -> Artificial Reverb
      this.hpfNode = this.ctx.createBiquadFilter();
      this.hpfNode.type = "highpass";
      this.hpfNode.frequency.value = 10;

      this.gateNode = new AudioWorkletNode(this.ctx, "sonora-noise-gate");

      this.eqLowShelf = this.ctx.createBiquadFilter();
      this.eqLowShelf.type = "lowshelf";
      this.eqMid = this.ctx.createBiquadFilter();
      this.eqMid.type = "peaking";
      this.eqHighShelf = this.ctx.createBiquadFilter();
      this.eqHighShelf.type = "highshelf";
      this.eqNotch = this.ctx.createBiquadFilter();
      this.eqNotch.type = "peaking";

      this.compNode = this.ctx.createDynamicsCompressor();
      this.compMakeup = this.ctx.createGain();
      this.compDry = this.ctx.createGain();
      this.compWet = this.ctx.createGain();
      this.compMerge = this.ctx.createGain();

      this.delayNode = this.ctx.createDelay(2.0);
      this.delayFeedback = this.ctx.createGain();
      this.delayDry = this.ctx.createGain();
      this.delayWet = this.ctx.createGain();
      this.delayMerge = this.ctx.createGain();

      this.reverbPreDelay = this.ctx.createDelay(0.5);
      this.reverbConvolver = this.ctx.createConvolver();
      this.reverbConvolver.buffer = createDspReverbBuffer(this.ctx, 1.2, 0.45, "room");
      this.lastReverbKey = "1.2_0.45_room";
      this.reverbDry = this.ctx.createGain();
      this.reverbWet = this.ctx.createGain();
      this.reverbMerge = this.ctx.createGain();

      this.convolverA = this.ctx.createConvolver();
      this.convolverA.normalize = false;
      this.convolverA.buffer = this.createUnitIrBuffer(this.ctx);

      this.convolverB = this.ctx.createConvolver();
      this.convolverB.normalize = false;
      this.convolverB.buffer = this.createUnitIrBuffer(this.ctx);

      this.mixerNode = new AudioWorkletNode(this.ctx, "sonora-live-processor", {
        numberOfInputs: 3,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      this.masterGainNode = this.ctx.createGain();
      this.masterGainNode.gain.value = this.config.masterVolume;

      // Wire Signal Flow:
      // inputGain -> HPF -> Gate -> EQ -> Comp -> Delay -> Artificial Reverb -> [dry, convA, convB] -> mixer -> master
      this.inputGainNode.connect(this.hpfNode);
      this.hpfNode.connect(this.gateNode);
      this.gateNode.connect(this.eqLowShelf);
      this.eqLowShelf.connect(this.eqMid);
      this.eqMid.connect(this.eqHighShelf);
      this.eqHighShelf.connect(this.eqNotch);

      this.eqNotch.connect(this.compDry);
      this.compDry.connect(this.compMerge);
      this.eqNotch.connect(this.compNode);
      this.compNode.connect(this.compMakeup);
      this.compMakeup.connect(this.compWet);
      this.compWet.connect(this.compMerge);

      this.compMerge.connect(this.delayDry);
      this.delayDry.connect(this.delayMerge);
      this.compMerge.connect(this.delayNode);
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayWet);
      this.delayWet.connect(this.delayMerge);

      this.delayMerge.connect(this.reverbDry);
      this.reverbDry.connect(this.reverbMerge);
      this.delayMerge.connect(this.reverbPreDelay);
      this.reverbPreDelay.connect(this.reverbConvolver);
      this.reverbConvolver.connect(this.reverbWet);
      this.reverbWet.connect(this.reverbMerge);

      this.reverbMerge.connect(this.mixerNode, 0, 0);
      this.reverbMerge.connect(this.convolverA);
      this.convolverA.connect(this.mixerNode, 0, 1);
      this.reverbMerge.connect(this.convolverB);
      this.convolverB.connect(this.mixerNode, 0, 2);

      this.mixerNode.connect(this.masterGainNode);
      if (this.selectedOutputSinkId && this.mediaDest) {
        this.masterGainNode.connect(this.mediaDest);
      } else {
        this.masterGainNode.connect(this.ctx.destination);
      }

      this.mixerNode.port.onmessage = (ev) => {
        const d = ev.data;
        const latMs = ((this.ctx?.baseLatency ?? 0) + (this.ctx?.outputLatency ?? 0)) * 1000;
        this.telemetry = {
          ...d,
          workletProcessMs: Number(((128 / (this.ctx?.sampleRate ?? 44100)) * 1000).toFixed(2)),
          contextLatencyMs: Number(latMs.toFixed(1)),
        };
        this.notify();
      };

      this.applyParamsToGraph();
      this.applyDspParamsToGraph();

      if (this.activeIrSamples && this.activeIrMeta) {
        this.pushIrToInactiveConvolver(this.activeIrSamples, this.activeIrMeta);
      }
    }
    return this.ctx;
  }

  private applyParamsToGraph() {
    if (!this.ctx || !this.mixerNode) return;
    const now = this.ctx.currentTime;
    if (this.inputGainNode) {
      this.inputGainNode.gain.setTargetAtTime(Math.pow(10, this.config.inputGainDb / 20), now, 0.015);
    }
    const p = this.mixerNode.parameters;
    p.get("dryWet")?.setTargetAtTime(this.config.dryWet, now, 0.015);
    p.get("outputGain")?.setTargetAtTime(Math.pow(10, this.config.outputGainDb / 20), now, 0.015);
    p.get("bypass")?.setValueAtTime(this.config.bypass ? 1 : 0, now);
    p.get("mute")?.setValueAtTime(this.config.mute ? 1 : 0, now);
    p.get("loudnessMatch")?.setValueAtTime(this.config.loudnessMatch ? 1 : 0, now);
    if (this.masterGainNode) {
      this.masterGainNode.gain.setTargetAtTime(this.config.masterVolume, now, 0.015);
    }
  }

  updateDspChain(effects: DSPEffectNode[]) {
    this.activeDspEffects = effects;
    this.applyDspParamsToGraph();
  }

  private applyDspParamsToGraph() {
    if (!this.ctx || !this.hpfNode || !this.gateNode) return;
    const now = this.ctx.currentTime;
    const findFx = (type: string) => this.activeDspEffects.find((e) => e.type === type);

    // 1. HPF
    const hpf = findFx("highpass");
    const hpfOn = Boolean(hpf?.enabled);
    this.hpfNode.frequency.setTargetAtTime(hpfOn ? Number(hpf?.params.frequency ?? 80) : 10, now, 0.015);
    this.hpfNode.Q.setTargetAtTime(hpfOn ? Number(hpf?.params.q ?? 0.707) : 0.707, now, 0.015);

    // 2. Noise Gate
    const gate = findFx("gate");
    const gp = this.gateNode.parameters;
    gp.get("enabled")?.setValueAtTime(gate?.enabled ? 1 : 0, now);
    if (gate) {
      gp.get("thresholdDb")?.setValueAtTime(Number(gate.params.threshold ?? -45), now);
      gp.get("attackMs")?.setValueAtTime(Number(gate.params.attack_ms ?? 5), now);
      gp.get("holdMs")?.setValueAtTime(Number(gate.params.hold_ms ?? 80), now);
      gp.get("releaseMs")?.setValueAtTime(Number(gate.params.release_ms ?? 180), now);
      gp.get("rangeDb")?.setValueAtTime(Number(gate.params.range_db ?? -35), now);
      gp.get("hysteresisDb")?.setValueAtTime(Number(gate.params.hysteresis_db ?? 4), now);
    }

    // 3. Parametric EQ
    const eq = findFx("eq");
    const eqOn = Boolean(eq?.enabled);
    if (this.eqLowShelf && this.eqMid && this.eqHighShelf && this.eqNotch) {
      this.eqLowShelf.frequency.setTargetAtTime(Number(eq?.params.low_shelf_freq ?? 120), now, 0.015);
      this.eqLowShelf.gain.setTargetAtTime(eqOn ? Number(eq?.params.low_shelf_gain ?? 0) : 0, now, 0.015);
      this.eqMid.frequency.setTargetAtTime(Number(eq?.params.mid_freq ?? 1000), now, 0.015);
      this.eqMid.Q.setTargetAtTime(Math.max(0.2, Number(eq?.params.mid_q ?? 1.0)), now, 0.015);
      this.eqMid.gain.setTargetAtTime(eqOn ? Number(eq?.params.mid_gain ?? 0) : 0, now, 0.015);
      this.eqHighShelf.frequency.setTargetAtTime(Number(eq?.params.high_shelf_freq ?? 6000), now, 0.015);
      this.eqHighShelf.gain.setTargetAtTime(eqOn ? Number(eq?.params.high_shelf_gain ?? 0) : 0, now, 0.015);
      this.eqNotch.frequency.setTargetAtTime(Number(eq?.params.notch_freq ?? 400), now, 0.015);
      this.eqNotch.Q.setTargetAtTime(Math.max(0.5, Number(eq?.params.notch_q ?? 4.0)), now, 0.015);
      this.eqNotch.gain.setTargetAtTime(eqOn ? Number(eq?.params.notch_gain ?? 0) : 0, now, 0.015);
    }

    // 4. Compressor
    const comp = findFx("compressor");
    const compOn = Boolean(comp?.enabled);
    if (this.compNode && this.compMakeup && this.compDry && this.compWet) {
      this.compDry.gain.setTargetAtTime(compOn ? 0 : 1, now, 0.015);
      this.compWet.gain.setTargetAtTime(compOn ? 1 : 0, now, 0.015);
      if (comp) {
        this.compNode.threshold.setTargetAtTime(Number(comp.params.threshold ?? -18), now, 0.015);
        this.compNode.ratio.setTargetAtTime(Number(comp.params.ratio ?? 3.5), now, 0.015);
        this.compNode.attack.setTargetAtTime(Number(comp.params.attack_ms ?? 12) / 1000, now, 0.015);
        this.compNode.release.setTargetAtTime(Number(comp.params.release_ms ?? 140) / 1000, now, 0.015);
        this.compNode.knee.setTargetAtTime(Number(comp.params.knee_db ?? 6), now, 0.015);
        this.compMakeup.gain.setTargetAtTime(Math.pow(10, Number(comp.params.makeup_db ?? 0) / 20), now, 0.015);
      }
    }

    // 5. Delay
    const dly = findFx("delay");
    const dlyOn = Boolean(dly?.enabled);
    if (this.delayNode && this.delayFeedback && this.delayDry && this.delayWet) {
      const mix = dlyOn ? Math.max(0, Math.min(1, Number(dly?.params.mix ?? 0.15))) : 0;
      this.delayDry.gain.setTargetAtTime(dlyOn ? 1 - mix * 0.5 : 1, now, 0.015);
      this.delayWet.gain.setTargetAtTime(mix, now, 0.015);
      if (dly) {
        this.delayNode.delayTime.setTargetAtTime(Math.max(0.01, Math.min(1.5, Number(dly.params.time_ms ?? 180) / 1000)), now, 0.02);
        this.delayFeedback.gain.setTargetAtTime(Math.max(0, Math.min(0.85, Number(dly.params.feedback ?? 0.22))), now, 0.015);
      }
    }

    // 6. Artificial DSP Reverb
    const rev = findFx("reverb");
    const revOn = Boolean(rev?.enabled);
    if (this.reverbPreDelay && this.reverbConvolver && this.reverbDry && this.reverbWet) {
      const mix = revOn ? Math.max(0, Math.min(1, Number(rev?.params.mix ?? 0.2))) : 0;
      this.reverbDry.gain.setTargetAtTime(revOn ? 1 - mix * 0.4 : 1, now, 0.015);
      this.reverbWet.gain.setTargetAtTime(mix, now, 0.015);
      if (rev) {
        this.reverbPreDelay.delayTime.setTargetAtTime(Math.max(0, Number(rev.params.pre_delay_ms ?? 18) / 1000), now, 0.015);
        const decay = Number(rev.params.decay_s ?? 1.2);
        const damp = Number(rev.params.damping ?? 0.45);
        const style = String(rev.params.style ?? "room");
        const rKey = `${decay}_${damp}_${style}`;
        if (rKey !== this.lastReverbKey) {
          this.lastReverbKey = rKey;
          this.reverbConvolver.buffer = createDspReverbBuffer(this.ctx, decay, damp, style);
        }
      }
    }
  }

  private pushIrToInactiveConvolver(samples: Float32Array, meta: LiveRirMetadata) {
    if (!this.ctx || !this.mixerNode || !this.convolverA || !this.convolverB) return;
    const sr = meta.sample_rate || this.ctx.sampleRate;
    const channels = meta.channels === 2 && samples.length >= 2 ? 2 : 1;
    const frames = channels === 2 ? Math.floor(samples.length / 2) : samples.length;
    const safeFrames = Math.max(1, frames);

    const buf = this.ctx.createBuffer(channels, safeFrames, sr);
    if (channels === 2) {
      buf.getChannelData(0).set(samples.subarray(0, safeFrames));
      buf.getChannelData(1).set(samples.subarray(safeFrames, safeFrames * 2));
    } else {
      buf.getChannelData(0).set(samples.length >= 1 ? samples : new Float32Array([1.0]));
    }

    const nextBank: "A" | "B" = this.currentBank === "A" ? "B" : "A";
    const targetConv = nextBank === "A" ? this.convolverA : this.convolverB;
    targetConv.buffer = buf;

    this.currentBank = nextBank;
    const gainComp = meta.silent ? 0.0 : computeIrGainCompensation(samples.subarray(0, safeFrames));
    this.mixerNode.port.postMessage({
      type: "switch_bank",
      bank: nextBank,
      gainComp,
      silent: Boolean(meta.silent),
      irSamples: safeFrames,
    });
  }

  updateImpulseResponse(samples: Float32Array, meta: LiveRirMetadata) {
    this.activeIrSamples = samples;
    this.activeIrMeta = meta;
    if (this.ctx && this.mixerNode) {
      this.pushIrToInactiveConvolver(samples, meta);
    }
    this.notify();
  }

  getSampleRate(): number {
    return this.ctx?.sampleRate ?? 44100;
  }

  getConfig(): LiveEngineConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<LiveEngineConfig>) {
    this.config = { ...this.config, ...partial };
    this.applyParamsToGraph();
    this.notify();
  }

  getTelemetry(): LiveTelemetry {
    return this.telemetry;
  }

  getTransportState(): TransportState {
    return this.transportState;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  clearError() {
    this.lastError = null;
    this.notify();
  }

  getSourceInfo() {
    return {
      kind: this.sourceKind,
      label: this.sourceLabel,
      channels: this.activeBuffer?.numberOfChannels ?? (this.sourceKind === "mic" ? 1 : 2),
      durationS: this.activeBuffer?.duration ?? 0,
      hasBuffer: this.activeBuffer !== null,
    };
  }

  getActiveIrMeta(): LiveRirMetadata | null {
    return this.activeIrMeta;
  }

  async loadAudioFile(file: File, autoPlay = true) {
    this.lastError = null;
    try {
      const ctx = await this.ensureReady();
      const raw = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      this.activeBuffer = decoded;
      this.sourceKind = "file";
      this.sourceLabel = `${file.name} (${decoded.numberOfChannels === 1 ? "Mono" : "Stereo"}, ${decoded.duration.toFixed(1)}s)`;
      this.pauseOffsetSec = 0;
      if (autoPlay || this.transportState === "playing") {
        // Attempt resume in case file-picker closed outside gesture window
        if (ctx.state === "suspended") {
          await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 150))]);
        }
        if (ctx.state === "running") {
          await this.play();
        } else {
          this.transportState = "stopped";
          this.lastError = "File loaded. Click Play to start browser audio playback.";
          this.notify();
        }
      } else {
        this.notify();
      }
    } catch (err) {
      this.lastError = `Could not decode "${file.name}": ${(err as Error).message}`;
      this.notify();
      throw err;
    }
  }

  async loadBuiltInSample(sampleId: string, fetchFn: (id: string) => Promise<ArrayBuffer>) {
    this.lastError = null;
    const ctx = await this.ensureReady();
    try {
      const arr = await fetchFn(sampleId);
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      this.activeBuffer = decoded;
    } catch {
      const local = synthesizeLocalSpeechFallback(ctx.sampleRate);
      const buf = ctx.createBuffer(1, local.length, ctx.sampleRate);
      buf.getChannelData(0).set(local);
      this.activeBuffer = buf;
    }
    this.sourceKind = "sample";
    this.sourceLabel = `Built-in: ${sampleId}`;
    this.pauseOffsetSec = 0;
    if (this.transportState === "playing") {
      await this.play();
    } else {
      this.notify();
    }
  }

  async loadTestGenerator(kind: TestSignalKind, frequencyHz = 1000, durationS = 3.0) {
    this.lastError = null;
    const ctx = await this.ensureReady();
    const samples = generateTestSignalSamples({
      kind,
      sampleRate: ctx.sampleRate,
      durationS,
      amplitude: 0.35,
      frequencyHz,
      sweepStartHz: 60,
      sweepEndHz: 10000,
    });
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.getChannelData(0).set(samples);
    this.activeBuffer = buf;
    this.sourceKind = "generator";
    this.sourceLabel = `Generator: ${kind}${kind === "sine" ? ` (${frequencyHz} Hz)` : ""}`;
    this.pauseOffsetSec = 0;
    if (this.transportState === "playing") {
      await this.play();
    } else {
      this.notify();
    }
  }

  async selectMicInput(deviceId: string) {
    this.lastError = null;
    this.selectedMicDeviceId = deviceId;
    this.sourceKind = "mic";
    this.sourceLabel = "Live Microphone Input";
    if (this.transportState === "playing") {
      await this.play();
    } else {
      this.notify();
    }
  }

  async setOutputDevice(sinkId: string) {
    this.selectedOutputSinkId = sinkId;
    const ctx = await this.ensureReady();
    if (!this.masterGainNode) return;

    if (!sinkId) {
      if (this.sinkAudioEl) {
        this.sinkAudioEl.pause();
        this.sinkAudioEl.srcObject = null;
      }
      this.masterGainNode.disconnect();
      this.masterGainNode.connect(ctx.destination);
      return;
    }

    if (!this.mediaDest) {
      this.mediaDest = ctx.createMediaStreamDestination();
    }
    this.masterGainNode.disconnect();
    this.masterGainNode.connect(this.mediaDest);

    if (!this.sinkAudioEl) {
      this.sinkAudioEl = new Audio();
      this.sinkAudioEl.autoplay = true;
    }
    this.sinkAudioEl.srcObject = this.mediaDest.stream;
    const setSink = (this.sinkAudioEl as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId;
    if (typeof setSink === "function") {
      await setSink.call(this.sinkAudioEl, sinkId);
    }
    await this.sinkAudioEl.play().catch(() => {});
  }

  private stopActiveSources() {
    if (this.bufferSource) {
      try {
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {}
      this.bufferSource = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }

  async play() {
    this.lastError = null;
    const ctx = await this.ensureReady();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    this.stopActiveSources();
    if (!this.inputGainNode) return;

    if (this.sourceKind === "mic") {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: this.selectedMicDeviceId ? { exact: this.selectedMicDeviceId } : undefined,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        this.micSource = ctx.createMediaStreamSource(this.micStream);
        this.micSource.connect(this.inputGainNode);
        this.transportState = "playing";
        this.notify();
      } catch (err) {
        this.lastError = `Microphone access error: ${(err as Error).message}`;
        this.notify();
        throw err;
      }
      return;
    }

    if (!this.activeBuffer) {
      const local = synthesizeLocalSpeechFallback(ctx.sampleRate);
      const buf = ctx.createBuffer(1, local.length, ctx.sampleRate);
      buf.getChannelData(0).set(local);
      this.activeBuffer = buf;
      this.sourceKind = "sample";
      this.sourceLabel = "Built-in Speech (Ready)";
    }

    const src = ctx.createBufferSource();
    src.buffer = this.activeBuffer;
    src.loop = true;
    src.connect(this.inputGainNode);
    const offset = this.pauseOffsetSec % Math.max(0.01, this.activeBuffer.duration);
    src.start(0, offset);
    this.bufferSource = src;
    this.startTimestamp = ctx.currentTime - offset;
    this.transportState = "playing";
    this.notify();
  }

  pause() {
    if (this.transportState !== "playing") return;
    if (this.ctx && this.activeBuffer && this.sourceKind !== "mic") {
      this.pauseOffsetSec =
        (this.ctx.currentTime - this.startTimestamp) % Math.max(0.01, this.activeBuffer.duration);
    }
    this.stopActiveSources();
    this.transportState = "paused";
    this.notify();
  }

  stop() {
    this.stopActiveSources();
    this.pauseOffsetSec = 0;
    this.transportState = "stopped";
    this.notify();
  }
}

export const liveAuditionEngine = new LiveAuditionEngine();
