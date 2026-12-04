import type { UnitSystem } from "../types/sonora";

const M_TO_FT = 3.280839895;
const M2_TO_FT2 = 10.763910417;
const M3_TO_FT3 = 35.314666721;

export function formatLength(meters: number, units: UnitSystem, decimals = 2): string {
  if (units === "imperial") {
    return `${(meters * M_TO_FT).toFixed(decimals)} ft`;
  }
  return `${meters.toFixed(decimals)} m`;
}

export function toDisplayLength(meters: number, units: UnitSystem): number {
  return units === "imperial" ? Number((meters * M_TO_FT).toFixed(3)) : Number(meters.toFixed(3));
}

export function fromDisplayLength(val: number, units: UnitSystem): number {
  return units === "imperial" ? val / M_TO_FT : val;
}

export function lengthUnitLabel(units: UnitSystem): string {
  return units === "imperial" ? "ft" : "m";
}

export function formatArea(m2: number, units: UnitSystem): string {
  return units === "imperial"
    ? `${(m2 * M2_TO_FT2).toFixed(1)} ft²`
    : `${m2.toFixed(1)} m²`;
}

export function formatVolume(m3: number, units: UnitSystem): string {
  return units === "imperial"
    ? `${(m3 * M3_TO_FT3).toFixed(1)} ft³`
    : `${m3.toFixed(1)} m³`;
}
