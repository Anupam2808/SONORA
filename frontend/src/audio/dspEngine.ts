import type { DSPEffectNode } from "../types/sonora";

export type ListeningMode = "processed_room" | "dry_bypass" | "room_only" | "dsp_only";

export interface DspMeterSnapshot {
  inputRmsDb: number;
  outputRmsDb: number;
  peakDb: number;
  gateOpen: boolean;
  gateGainDb: number;
  compReductionDb: number;
  spectrumDb: number[];
  waveform: number[];
}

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
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1 }
    ];
  }
  constructor() {
    super();
    this.env = 0;
    this.gain = 1;
    this.isOpen = true;
    this.holdCounter = 0;
    this.frameCounter = 0;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const chIn = input[0];
    const chOut = output[0];
    const enabled = parameters.enabled[0] > 0.5;
    if (!enabled) {
      for (let c = 0; c < output.length; c++) {
        if (input[c]) output[c].set(input[c]);
      }
      this.gain = 1;
      this.isOpen = true;
      return true;
    }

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
          if (this.holdCounter > 0) {
            this.holdCounter--;
          } else {
            this.isOpen = false;
          }
        } else {
          this.holdCounter = holdSamples;
        }
      } else {
        if (envDb >= thresh) {
          this.isOpen = true;
          this.holdCounter = holdSamples;
        }
      }

      const target = this.isOpen ? 1.0 : rangeLin;
      const coeff = target > this.gain ? atkCoeff : relCoeff;
      this.gain = coeff * this.gain + (1 - coeff) * target;

      for (let c = 0; c < output.length; c++) {
        if (input[c] && output[c]) {
          output[c][i] = input[c][i] * this.gain;
        }
      }
    }

    this.frameCounter++;
    if (this.frameCounter % 4 === 0) {
      this.port.postMessage({
        isOpen: this.isOpen,
        gainDb: 20 * Math.log10(Math.max(1e-5, this.gain)),
        envDb: 20 * Math.log10(Math.max(1e-6, this.env))
      });
    }
    return true;
  }
}
registerProcessor('sonora-noise-gate', SonoraNoiseGateProcessor);
`;

function createAlgorithmicReverbIR(
  ctx: BaseAudioContext,
  decayS: number,
  damping: number,
  style: string
): AudioBuffer {
  const sr = ctx.sampleRate;
  const dur = Math.max(0.25, Math.min(5.0, decayS));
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
      // Spring style adds slight metallic modulation cluster
      const mod = style === "spring" ? 0.7 + 0.3 * Math.sin(2 * Math.PI * 62 * t) : 1.0;
      data[i] = lp * env * mod * 0.45;
    }
  }
  return buf;
}

export function computeCombinedEqResponse(effects: DSPEffectNode[]): Array<{ freq: number; db: number }> {
  const freqs: number[] = [];
  for (let i = 0; i < 48; i++) {
    freqs.push(20 * Math.pow(1000, i / 47));
  }

  return freqs.map((f) => {
    let totalDb = 0;
    for (const fx of effects) {
      if (!fx.enabled) continue;
      if (fx.type === "highpass") {
        const fc = Number(fx.params.frequency ?? 80);
        const q = Math.max(0.3, Number(fx.params.q ?? 0.707));
        const r = f / fc;
        const mag2 = (r ** 4) / ((1 - r * r) ** 2 + (r / q) ** 2);
        totalDb += 10 * Math.log10(Math.max(1e-6, mag2));
      } else if (fx.type === "lowpass") {
        const fc = Number(fx.params.frequency ?? 12000);
        const q = Math.max(0.3, Number(fx.params.q ?? 0.707));
        const r = f / fc;
        const mag2 = 1 / ((1 - r * r) ** 2 + (r / q) ** 2);
        totalDb += 10 * Math.log10(Math.max(1e-6, mag2));
      } else if (fx.type === "eq") {
        // Low shelf + Mid bell + High shelf + Notch analytical approximation
        const lFreq = Number(fx.params.low_shelf_freq ?? 120);
        const lGain = Number(fx.params.low_shelf_gain ?? 0);
        totalDb += lGain / (1 + (f / lFreq) ** 2);

        const hFreq = Number(fx.params.high_shelf_freq ?? 6000);
        const hGain = Number(fx.params.high_shelf_gain ?? 0);
        totalDb += hGain / (1 + (hFreq / f) ** 2);

        const mFreq = Number(fx.params.mid_freq ?? 1000);
        const mGain = Number(fx.params.mid_gain ?? 0);
        const mQ = Math.max(0.2, Number(fx.params.mid_q ?? 1.0));
        const octDiff = Math.log2(f / mFreq);
        totalDb += mGain * Math.exp(-0.5 * (octDiff * mQ * 2.2) ** 2);

        const nFreq = Number(fx.params.notch_freq ?? 400);
        const nGain = Number(fx.params.notch_gain ?? 0);
        const nQ = Math.max(0.5, Number(fx.params.notch_q ?? 4.0));
        const nOct = Math.log2(f / nFreq);
        totalDb += nGain * Math.exp(-0.5 * (nOct * nQ * 2.4) ** 2);
      }
    }
    return { freq: Math.round(f), db: Number(totalDb.toFixed(2)) };
  });
}

export class SonoraDspEngine {
  private ctx: AudioContext | null = null;
  private workletLoaded = false;
  private dryBuffer: AudioBuffer | null = null;
  private roomRirBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private micStreamNode: MediaStreamAudioSourceNode | null = null;
  private analyserIn: AnalyserNode | null = null;
  private analyserOut: AnalyserNode | null = null;
  private compNode: DynamicsCompressorNode | null = null;
  private gateState = { isOpen: true, gainDb: 0, envDb: -60 };
  private isPlaying = false;
  private loopPlayback = true;
  private activeEffects: DSPEffectNode[] = [];
  private routingMode: "dsp_then_room" | "room_then_dsp" | "dsp_room_dsp" = "dsp_then_room";
  private listeningMode: ListeningMode = "processed_room";
  private bypassDryGain: GainNode | null = null;
  private processedGain: GainNode | null = null;

  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    if (!this.workletLoaded && this.ctx.audioWorklet) {
      const blob = new Blob([GATE_WORKLET_CODE], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.workletLoaded = true;
    }
    return this.ctx;
  }

  async loadDryAudioArrayBuffer(buf: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = await this.ensureContext();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    this.dryBuffer = decoded;
    return decoded;
  }

  async loadRoomRirArrayBuffer(buf: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = await this.ensureContext();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    this.roomRirBuffer = decoded;
    return decoded;
  }

  hasDryBuffer(): boolean {
    return this.dryBuffer !== null;
  }

  hasRoomRir(): boolean {
    return this.roomRirBuffer !== null;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  setLoop(loop: boolean) {
    this.loopPlayback = loop;
    if (this.sourceNode) this.sourceNode.loop = loop;
  }

  setListeningMode(mode: ListeningMode) {
    this.listeningMode = mode;
    if (this.ctx && this.bypassDryGain && this.processedGain) {
      const now = this.ctx.currentTime;
      if (mode === "dry_bypass") {
        this.bypassDryGain.gain.setTargetAtTime(1.0, now, 0.015);
        this.processedGain.gain.setTargetAtTime(0.0, now, 0.015);
      } else {
        this.bypassDryGain.gain.setTargetAtTime(0.0, now, 0.015);
        this.processedGain.gain.setTargetAtTime(1.0, now, 0.015);
      }
    }
  }

  private buildEffectChain(
    ctx: AudioContext,
    effects: DSPEffectNode[],
    inputNode: AudioNode,
    outputNode: AudioNode
  ) {
    let cursor: AudioNode = inputNode;
    this.compNode = null;

    for (const fx of effects) {
      if (!fx.enabled) continue;

      if (fx.type === "highpass" || fx.type === "lowpass") {
        const filt = ctx.createBiquadFilter();
        filt.type = fx.type;
        filt.frequency.value = Number(fx.params.frequency ?? (fx.type === "highpass" ? 80 : 12000));
        filt.Q.value = Number(fx.params.q ?? 0.707);
        cursor.connect(filt);
        cursor = filt;
      } else if (fx.type === "eq") {
        const ls = ctx.createBiquadFilter();
        ls.type = "lowshelf";
        ls.frequency.value = Number(fx.params.low_shelf_freq ?? 120);
        ls.gain.value = Number(fx.params.low_shelf_gain ?? 0);

        const mid = ctx.createBiquadFilter();
        mid.type = "peaking";
        mid.frequency.value = Number(fx.params.mid_freq ?? 1000);
        mid.gain.value = Number(fx.params.mid_gain ?? 0);
        mid.Q.value = Math.max(0.2, Number(fx.params.mid_q ?? 1.0));

        const hs = ctx.createBiquadFilter();
        hs.type = "highshelf";
        hs.frequency.value = Number(fx.params.high_shelf_freq ?? 6000);
        hs.gain.value = Number(fx.params.high_shelf_gain ?? 0);

        const notch = ctx.createBiquadFilter();
        notch.type = "peaking";
        notch.frequency.value = Number(fx.params.notch_freq ?? 400);
        notch.gain.value = Number(fx.params.notch_gain ?? 0);
        notch.Q.value = Math.max(0.5, Number(fx.params.notch_q ?? 4.0));

        cursor.connect(ls);
        ls.connect(mid);
        mid.connect(hs);
        hs.connect(notch);
        cursor = notch;
      } else if (fx.type === "gate" && this.workletLoaded) {
        const gate = new AudioWorkletNode(ctx, "sonora-noise-gate");
        const p = gate.parameters;
        p.get("thresholdDb")?.setValueAtTime(Number(fx.params.threshold ?? -45), ctx.currentTime);
        p.get("attackMs")?.setValueAtTime(Number(fx.params.attack_ms ?? 5), ctx.currentTime);
        p.get("holdMs")?.setValueAtTime(Number(fx.params.hold_ms ?? 80), ctx.currentTime);
        p.get("releaseMs")?.setValueAtTime(Number(fx.params.release_ms ?? 180), ctx.currentTime);
        p.get("rangeDb")?.setValueAtTime(Number(fx.params.range_db ?? -35), ctx.currentTime);
        p.get("hysteresisDb")?.setValueAtTime(Number(fx.params.hysteresis_db ?? 4), ctx.currentTime);
        p.get("enabled")?.setValueAtTime(1, ctx.currentTime);
        gate.port.onmessage = (ev) => {
          this.gateState = ev.data;
        };
        cursor.connect(gate);
        cursor = gate;
      } else if (fx.type === "compressor" || fx.type === "limiter") {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = Number(fx.params.threshold ?? (fx.type === "limiter" ? -3 : -18));
        comp.ratio.value = Number(fx.params.ratio ?? (fx.type === "limiter" ? 20 : 3.5));
        comp.attack.value = Number(fx.params.attack_ms ?? (fx.type === "limiter" ? 1 : 12)) / 1000;
        comp.release.value = Number(fx.params.release_ms ?? 140) / 1000;
        comp.knee.value = Number(fx.params.knee_db ?? (fx.type === "limiter" ? 0 : 6));
        const makeup = ctx.createGain();
        makeup.gain.value = Math.pow(10, Number(fx.params.makeup_db ?? 0) / 20);
        cursor.connect(comp);
        comp.connect(makeup);
        this.compNode = comp;
        cursor = makeup;
      } else if (fx.type === "delay") {
        const dryG = ctx.createGain();
        const wetG = ctx.createGain();
        const merge = ctx.createGain();
        const delay = ctx.createDelay(2.0);
        const fb = ctx.createGain();
        const mix = Math.max(0, Math.min(1, Number(fx.params.mix ?? 0.2)));
        delay.delayTime.value = Math.max(0.01, Math.min(1.5, Number(fx.params.time_ms ?? 180) / 1000));
        fb.gain.value = Math.max(0, Math.min(0.85, Number(fx.params.feedback ?? 0.25)));
        dryG.gain.value = 1 - mix * 0.5;
        wetG.gain.value = mix;
        cursor.connect(dryG);
        cursor.connect(delay);
        delay.connect(fb);
        fb.connect(delay);
        delay.connect(wetG);
        dryG.connect(merge);
        wetG.connect(merge);
        cursor = merge;
      } else if (fx.type === "reverb") {
        const dryG = ctx.createGain();
        const wetG = ctx.createGain();
        const merge = ctx.createGain();
        const preDelay = ctx.createDelay(0.5);
        preDelay.delayTime.value = Math.max(0, Number(fx.params.pre_delay_ms ?? 18) / 1000);
        const conv = ctx.createConvolver();
        conv.buffer = createAlgorithmicReverbIR(
          ctx,
          Number(fx.params.decay_s ?? 1.2),
          Number(fx.params.damping ?? 0.45),
          String(fx.params.style ?? "room")
        );
        const mix = Math.max(0, Math.min(1, Number(fx.params.mix ?? 0.2)));
        dryG.gain.value = 1 - mix * 0.4;
        wetG.gain.value = mix;
        cursor.connect(dryG);
        cursor.connect(preDelay);
        preDelay.connect(conv);
        conv.connect(wetG);
        dryG.connect(merge);
        wetG.connect(merge);
        cursor = merge;
      } else if (fx.type === "saturation") {
        const shaper = ctx.createWaveShaper();
        const drive = Math.max(1, Number(fx.params.drive ?? 3));
        const curve = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const x = (i * 2) / 255 - 1;
          curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
        }
        shaper.curve = curve;
        cursor.connect(shaper);
        cursor = shaper;
      } else if (fx.type === "chorus" || fx.type === "flanger") {
        const dryG = ctx.createGain();
        const wetG = ctx.createGain();
        const merge = ctx.createGain();
        const dly = ctx.createDelay(0.1);
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        dly.delayTime.value = fx.type === "chorus" ? 0.022 : 0.004;
        lfo.frequency.value = Number(fx.params.rate_hz ?? (fx.type === "chorus" ? 0.8 : 0.35));
        lfoGain.gain.value = fx.type === "chorus" ? 0.004 : 0.0025;
        lfo.connect(lfoGain);
        lfoGain.connect(dly.delayTime);
        lfo.start();
        dryG.gain.value = 0.7;
        wetG.gain.value = 0.5;
        cursor.connect(dryG);
        cursor.connect(dly);
        dly.connect(wetG);
        dryG.connect(merge);
        wetG.connect(merge);
        cursor = merge;
      } else if (fx.type === "deesser") {
        const hs = ctx.createBiquadFilter();
        hs.type = "peaking";
        hs.frequency.value = Number(fx.params.frequency ?? 6500);
        hs.Q.value = 2.0;
        hs.gain.value = -Math.abs(Number(fx.params.reduction_db ?? 4.5));
        cursor.connect(hs);
        cursor = hs;
      } else if (fx.type === "expander") {
        const g = ctx.createGain();
        g.gain.value = 1.0;
        cursor.connect(g);
        cursor = g;
      }
    }

    cursor.connect(outputNode);
  }

  async play(
    effects: DSPEffectNode[],
    routingMode: "dsp_then_room" | "room_then_dsp" | "dsp_room_dsp",
    listeningMode: ListeningMode
  ) {
    this.stop();
    const ctx = await this.ensureContext();
    if (!this.dryBuffer) {
      throw new Error("No audio buffer loaded yet.");
    }

    this.activeEffects = effects;
    this.routingMode = routingMode;
    this.listeningMode = listeningMode;

    const src = ctx.createBufferSource();
    src.buffer = this.dryBuffer;
    src.loop = this.loopPlayback;

    this.analyserIn = ctx.createAnalyser();
    this.analyserIn.fftSize = 1024;
    this.analyserOut = ctx.createAnalyser();
    this.analyserOut.fftSize = 1024;

    this.bypassDryGain = ctx.createGain();
    this.processedGain = ctx.createGain();
    const masterOut = ctx.createGain();
    masterOut.gain.value = 0.9;

    src.connect(this.analyserIn);

    // Dry bypass branch
    src.connect(this.bypassDryGain);
    this.bypassDryGain.connect(this.analyserOut);

    // Processed / Room branch
    const procIn = ctx.createGain();
    const procOut = ctx.createGain();
    src.connect(procIn);

    const useRoom =
      this.roomRirBuffer !== null &&
      (listeningMode === "processed_room" || listeningMode === "room_only");
    const useDsp = listeningMode === "processed_room" || listeningMode === "dsp_only";

    if (useRoom && this.roomRirBuffer) {
      const roomConv = ctx.createConvolver();
      roomConv.buffer = this.roomRirBuffer;
      if (!useDsp) {
        procIn.connect(roomConv);
        roomConv.connect(procOut);
      } else if (routingMode === "room_then_dsp") {
        procIn.connect(roomConv);
        this.buildEffectChain(ctx, effects, roomConv, procOut);
      } else {
        const mid = ctx.createGain();
        this.buildEffectChain(ctx, effects, procIn, mid);
        mid.connect(roomConv);
        roomConv.connect(procOut);
      }
    } else if (useDsp) {
      this.buildEffectChain(ctx, effects, procIn, procOut);
    } else {
      procIn.connect(procOut);
    }

    procOut.connect(this.processedGain);
    this.processedGain.connect(this.analyserOut);
    this.analyserOut.connect(masterOut);
    masterOut.connect(ctx.destination);

    this.setListeningMode(listeningMode);
    src.onended = () => {
      if (!this.loopPlayback) {
        this.isPlaying = false;
      }
    };
    src.start(0);
    this.sourceNode = src;
    this.isPlaying = true;
  }

  stop() {
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {
        // ignore already stopped
      }
      this.sourceNode = null;
    }
    if (this.micStreamNode) {
      try {
        this.micStreamNode.disconnect();
      } catch {
        // ignore
      }
      this.micStreamNode = null;
    }
    this.isPlaying = false;
  }

  async rebuildGraphIfPlaying(
    effects: DSPEffectNode[],
    routingMode: "dsp_then_room" | "room_then_dsp" | "dsp_room_dsp",
    listeningMode: ListeningMode
  ) {
    if (this.isPlaying && this.dryBuffer) {
      await this.play(effects, routingMode, listeningMode);
    }
  }

  getMeterSnapshot(): DspMeterSnapshot {
    const emptySpec = new Array(32).fill(-90);
    const emptyWave = new Array(64).fill(0);
    if (!this.analyserOut || !this.analyserIn) {
      return {
        inputRmsDb: -90,
        outputRmsDb: -90,
        peakDb: -90,
        gateOpen: this.gateState.isOpen,
        gateGainDb: this.gateState.gainDb,
        compReductionDb: 0,
        spectrumDb: emptySpec,
        waveform: emptyWave,
      };
    }

    const inTime = new Float32Array(this.analyserIn.fftSize);
    const outTime = new Float32Array(this.analyserOut.fftSize);
    const freqData = new Float32Array(this.analyserOut.frequencyBinCount);
    this.analyserIn.getFloatTimeDomainData(inTime);
    this.analyserOut.getFloatTimeDomainData(outTime);
    this.analyserOut.getFloatFrequencyData(freqData);

    const calcRms = (arr: Float32Array) => {
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        sum += v * v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      return {
        rmsDb: 20 * Math.log10(Math.max(1e-5, Math.sqrt(sum / arr.length))),
        peakDb: 20 * Math.log10(Math.max(1e-5, peak)),
      };
    };

    const inStats = calcRms(inTime);
    const outStats = calcRms(outTime);

    const spec: number[] = [];
    const step = Math.max(1, Math.floor(freqData.length / 40));
    for (let i = 0; i < 40; i++) {
      spec.push(Number(Math.max(-96, freqData[Math.min(freqData.length - 1, i * step)]).toFixed(1)));
    }

    const wave: number[] = [];
    const wStep = Math.max(1, Math.floor(outTime.length / 64));
    for (let i = 0; i < 64; i++) {
      wave.push(Number(outTime[i * wStep].toFixed(4)));
    }

    return {
      inputRmsDb: Number(inStats.rmsDb.toFixed(1)),
      outputRmsDb: Number(outStats.rmsDb.toFixed(1)),
      peakDb: Number(outStats.peakDb.toFixed(1)),
      gateOpen: this.gateState.isOpen,
      gateGainDb: Number(this.gateState.gainDb.toFixed(1)),
      compReductionDb: this.compNode ? Number(this.compNode.reduction.toFixed(1)) : 0,
      spectrumDb: spec,
      waveform: wave,
    };
  }
}

export const sharedDspEngine = new SonoraDspEngine();
