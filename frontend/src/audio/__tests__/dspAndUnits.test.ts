import { describe, expect, it } from "vitest";
import { computeCombinedEqResponse } from "../dspEngine";
import { computeIrGainCompensation, synthesizeLocalSpeechFallback } from "../liveAuditionEngine";
import { generateTestSignalSamples } from "../testSignals";
import { fromDisplayLength, toDisplayLength } from "../../utils/units";
import type { DSPEffectNode } from "../../types/sonora";

describe("SONORA DSP & Acoustic Frontend Utilities", () => {
  it("computes high-pass + peaking EQ frequency response accurately", () => {
    const chain: DSPEffectNode[] = [
      {
        id: "hpf",
        type: "highpass",
        label: "HPF",
        enabled: true,
        params: { frequency: 100, q: 0.707 },
      },
      {
        id: "eq",
        type: "eq",
        label: "EQ",
        enabled: true,
        params: {
          low_shelf_freq: 120,
          low_shelf_gain: 0,
          mid_freq: 1000,
          mid_gain: 6,
          mid_q: 1.5,
          high_shelf_freq: 6000,
          high_shelf_gain: 0,
          notch_freq: 400,
          notch_gain: 0,
          notch_q: 4,
        },
      },
    ];

    const curve = computeCombinedEqResponse(chain);
    const low = curve.find((p) => p.freq <= 35)!;
    const mid = curve.reduce((best, cur) =>
      Math.abs(cur.freq - 1000) < Math.abs(best.freq - 1000) ? cur : best
    );

    expect(low.db).toBeLessThan(-10);
    expect(mid.db).toBeGreaterThan(4.5);
  });

  it("generates bounded test signals (sine, pink noise, exponential sweep)", () => {
    const sine = generateTestSignalSamples({
      kind: "sine",
      sampleRate: 44100,
      durationS: 0.5,
      amplitude: 0.3,
      frequencyHz: 440,
      sweepStartHz: 50,
      sweepEndHz: 10000,
    });
    expect(sine.length).toBe(22050);
    const maxAmp = sine.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(maxAmp).toBeLessThanOrEqual(0.31);
    expect(maxAmp).toBeGreaterThan(0.25);

    const sweep = generateTestSignalSamples({
      kind: "exp_sweep",
      sampleRate: 44100,
      durationS: 1.0,
      amplitude: 0.25,
      frequencyHz: 1000,
      sweepStartHz: 60,
      sweepEndHz: 8000,
    });
    expect(sweep.length).toBe(44100);
  });

  it("converts metric and imperial units reversibly", () => {
    const m = 10;
    const ft = toDisplayLength(m, "imperial");
    expect(ft).toBeCloseTo(32.808, 2);
    expect(fromDisplayLength(ft, "imperial")).toBeCloseTo(m, 2);
  });

  it("computes bounded IR gain compensation for loudness-matched A/B switching", () => {
    const dryIr = new Float32Array([1, 0, 0, 0]);
    const wetIr = new Float32Array(2000).fill(0.08);
    wetIr[0] = 1.0;

    const dryComp = computeIrGainCompensation(dryIr);
    const wetComp = computeIrGainCompensation(wetIr);
    expect(dryComp).toBeGreaterThan(wetComp);
    expect(wetComp).toBeGreaterThanOrEqual(0.15);
    expect(dryComp).toBeLessThanOrEqual(3.5);

    const speech = synthesizeLocalSpeechFallback(44100);
    expect(speech.length).toBe(44100 * 3);
  });
});
