import React, { useMemo, useState } from "react";
import { Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useSonoraStore } from "../store/useSonoraStore";
import { formatArea, formatLength, formatVolume, fromDisplayLength, lengthUnitLabel, toDisplayLength } from "../utils/units";
import type { AcousticMaterial, PolarPattern, RoomShape } from "../types/sonora";

const BANDS = ["125", "250", "500", "1000", "2000", "4000", "8000"] as const;

const MaterialReadout: React.FC<{
  materialId: string;
  onChange: (id: string) => void;
  label?: string;
}> = ({ materialId, onChange, label = "Acoustic Material" }) => {
  const { materials, upsertCustomMaterial } = useSonoraStore();
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [editingBands, setEditingBands] = useState(false);
  const [customName, setCustomName] = useState("Custom Panel");
  const [customCoeffs, setCustomCoeffs] = useState<Record<string, number>>({
    "125": 0.25,
    "250": 0.55,
    "500": 0.85,
    "1000": 0.9,
    "2000": 0.9,
    "4000": 0.85,
    "8000": 0.8,
  });

  const mat = useMemo(
    () => materials.find((m) => m.id === materialId) ?? materials[0],
    [materials, materialId]
  );

  const handleEditBandOrScatter = async (
    band: (typeof BANDS)[number] | "scattering",
    value: number
  ) => {
    if (!mat) return;
    const clamped = Math.max(0.01, Math.min(0.99, value));
    const targetId = mat.category === "custom" ? mat.id : `custom_${mat.id}_edited`;
    const nextMat: AcousticMaterial = {
      ...mat,
      id: targetId,
      name: mat.category === "custom" ? mat.name : `${mat.name} (Edited)`,
      category: "custom",
      absorption:
        band === "scattering"
          ? { ...mat.absorption }
          : { ...mat.absorption, [band]: clamped },
      scattering: band === "scattering" ? Math.min(0.99, Math.max(0, value)) : mat.scattering,
      reference: "User-edited acoustic coefficients",
      is_illustrative: true,
    };
    await upsertCustomMaterial(nextMat);
    if (targetId !== materialId) {
      onChange(targetId);
    }
  };

  const handleSaveCustom = async () => {
    const id = `custom_${Date.now().toString(36)}`;
    const newMat: AcousticMaterial = {
      id,
      name: customName.trim() || "Custom Material",
      category: "custom",
      thickness_mm: 50,
      absorption: customCoeffs as unknown as AcousticMaterial["absorption"],
      scattering: 0.2,
      mounting: "User-defined custom mounting",
      description: "Custom user-defined acoustic material",
      reference: "User-entered coefficients",
      is_illustrative: true,
      color_hex: "#0ea5e9",
    };
    await upsertCustomMaterial(newMat);
    onChange(id);
    setCreatingCustom(false);
  };

  return (
    <div className="space-y-2 border-t border-[#232938] pt-2.5">
      <div className="flex items-center justify-between">
        <label className="text-[11px] font-semibold text-slate-300">{label}</label>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setEditingBands((v) => !v)}
            className="text-[10px] text-amber-300 hover:text-amber-200"
          >
            {editingBands ? "Done α" : "Edit α(f)"}
          </button>
          <button
            onClick={() => setCreatingCustom((v) => !v)}
            className="text-[10px] text-sky-400 hover:text-sky-300 flex items-center gap-0.5"
          >
            <Plus className="w-3 h-3" />
            <span>Custom</span>
          </button>
        </div>
      </div>

      <select
        value={materialId}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-[#181c26] border border-[#283042] rounded px-2 py-1.5 text-xs text-slate-100 outline-none"
      >
        {["hard", "soft", "treatment", "custom"].map((cat) => {
          const group = materials.filter((m) => m.category === cat);
          if (!group.length) return null;
          return (
            <optgroup key={cat} label={cat.toUpperCase()}>
              {group.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>

      {creatingCustom && (
        <div className="bg-[#161b26] border border-sky-500/40 rounded p-2 space-y-2 text-[11px]">
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            className="w-full bg-[#11141c] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
            placeholder="Custom material name"
          />
          <div className="grid grid-cols-4 gap-1">
            {BANDS.map((b) => (
              <label key={b} className="flex flex-col text-[9px] text-slate-400">
                <span>{b}Hz</span>
                <input
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={customCoeffs[b]}
                  onChange={(e) =>
                    setCustomCoeffs((prev) => ({
                      ...prev,
                      [b]: Math.max(0, Math.min(1, Number(e.target.value))),
                    }))
                  }
                  className="bg-[#11141c] border border-[#283042] rounded px-1 py-0.5 text-[11px] text-slate-200 font-mono"
                />
              </label>
            ))}
          </div>
          <button
            onClick={() => void handleSaveCustom()}
            className="w-full py-1 rounded bg-sky-600/30 hover:bg-sky-600/40 border border-sky-500/50 text-sky-200 text-xs"
          >
            Save &amp; Apply Custom Material
          </button>
        </div>
      )}

      {mat && (
        <div className="bg-[#151923] border border-[#232938] rounded p-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span>Scattering: {mat.scattering.toFixed(2)}</span>
            <span>{mat.thickness_mm} mm</span>
          </div>
          <div className="grid grid-cols-7 gap-1 items-end h-12 pt-1">
            {BANDS.map((b) => {
              const v = mat.absorption[b] ?? 0;
              return (
                <div key={b} className="flex flex-col items-center gap-0.5 h-full justify-end">
                  <div
                    className="w-full bg-sky-500/60 rounded-t-sm min-h-[2px]"
                    style={{ height: `${Math.max(5, v * 100)}%` }}
                    title={`${b} Hz: α=${v}`}
                  />
                  <span className="text-[8px] font-mono text-slate-400">
                    {Number(b) >= 1000 ? `${Number(b) / 1000}k` : b}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="text-[10px] font-mono text-slate-400 grid grid-cols-7 text-center">
            {BANDS.map((b) => (
              <span key={b}>{(mat.absorption[b] ?? 0).toFixed(2)}</span>
            ))}
          </div>
          {editingBands && (
            <div className="border-t border-[#232938] pt-2 space-y-1.5">
              <div className="grid grid-cols-4 gap-1">
                {BANDS.map((b) => (
                  <label key={b} className="flex flex-col text-[9px] text-slate-400">
                    <span>{b}Hz</span>
                    <input
                      type="number"
                      step="0.05"
                      min={0.01}
                      max={0.99}
                      value={Number((mat.absorption[b] ?? 0.1).toFixed(2))}
                      onChange={(e) => void handleEditBandOrScatter(b, parseFloat(e.target.value) || 0.05)}
                      className="bg-[#11141c] border border-[#283042] rounded px-1 py-0.5 text-[10px] text-sky-200 font-mono"
                    />
                  </label>
                ))}
                <label className="flex flex-col text-[9px] text-amber-300">
                  <span>Scat</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    max={0.99}
                    value={Number(mat.scattering.toFixed(2))}
                    onChange={(e) => void handleEditBandOrScatter("scattering", parseFloat(e.target.value) || 0.1)}
                    className="bg-[#11141c] border border-[#283042] rounded px-1 py-0.5 text-[10px] text-amber-200 font-mono"
                  />
                </label>
              </div>
            </div>
          )}
          <div className="text-[9px] text-slate-500 leading-tight">
            {mat.mounting}. {mat.is_illustrative ? "Illustrative engineering value." : mat.reference}
          </div>
        </div>
      )}
    </div>
  );
};

export const PropertiesInspector: React.FC = () => {
  const {
    project,
    selection,
    setSelection,
    mutateProject,
    rebuildRoomShape,
    deleteSelected,
    simulation,
    setUnits,
  } = useSonoraStore();

  if (!project) return null;
  const uLabel = lengthUnitLabel(project.units);

  const NumField: React.FC<{
    label: string;
    value: number;
    step?: number;
    min?: number;
    max?: number;
    unit?: string;
    onChange: (v: number) => void;
  }> = ({ label, value, step = 0.1, min, max, unit, onChange }) => (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] text-slate-400 flex justify-between">
        <span>{label}</span>
        {unit && <span className="text-slate-500">{unit}</span>}
      </span>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={Number.isFinite(value) ? Number(value.toFixed(3)) : 0}
        onChange={(e) => {
          const val = parseFloat(e.target.value);
          if (!Number.isNaN(val)) onChange(val);
        }}
        className="bg-[#181c26] border border-[#283042] focus:border-sky-500 rounded px-2 py-1 text-xs font-mono text-slate-100 outline-none"
      />
    </label>
  );

  const renderContent = () => {
    if (selection.kind === "wall") {
      const wall = project.room.walls.find((w) => w.id === selection.id);
      if (!wall) return null;
      const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-300">{wall.name}</span>
            <button onClick={() => setSelection({ kind: "room" })} className="text-[10px] text-slate-400 hover:text-slate-200">
              Back to Room
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs bg-[#161a24] p-2 rounded border border-[#232938]">
            <div>
              <div className="text-[10px] text-slate-500">Length</div>
              <div className="font-mono text-slate-200">{formatLength(len, project.units)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Area</div>
              <div className="font-mono text-slate-200">{formatArea(len * wall.height, project.units)}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumField
              label="Height"
              unit={uLabel}
              value={toDisplayLength(wall.height, project.units)}
              min={1}
              onChange={(v) =>
                mutateProject((p) => {
                  const w = p.room.walls.find((x) => x.id === wall.id);
                  if (w) w.height = Math.max(0.5, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Thickness"
              unit={uLabel}
              step={0.02}
              value={toDisplayLength(wall.thickness, project.units)}
              min={0.05}
              onChange={(v) =>
                mutateProject((p) => {
                  const w = p.room.walls.find((x) => x.id === wall.id);
                  if (w) w.thickness = Math.max(0.03, fromDisplayLength(v, project.units));
                })
              }
            />
          </div>
          <NumField
            label="Scattering Override (blank=material)"
            step={0.05}
            min={0}
            max={0.99}
            value={wall.scattering_override ?? 0.1}
            onChange={(v) =>
              mutateProject((p) => {
                const w = p.room.walls.find((x) => x.id === wall.id);
                if (w) w.scattering_override = Math.max(0, Math.min(0.99, v));
              })
            }
          />
          <MaterialReadout
            materialId={wall.material_id}
            onChange={(matId) =>
              mutateProject((p) => {
                const w = p.room.walls.find((x) => x.id === wall.id);
                if (w) w.material_id = matId;
              })
            }
          />

          <div className="border-t border-[#232938] pt-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase text-slate-400">
                Doors / Windows / Openings
              </span>
              <div className="flex gap-1">
                {(["window", "door", "opening"] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => {
                      const opId = `op_${Date.now().toString(36)}`;
                      mutateProject((p) => {
                        p.room.openings.push({
                          id: opId,
                          kind: k,
                          wall_id: wall.id,
                          offset_along_wall: 0.5,
                          width: k === "window" ? 2.0 : 1.0,
                          height: k === "window" ? 1.3 : 2.1,
                          sill_height: k === "window" ? 0.9 : 0.0,
                          material_id: k === "window" ? "double_glass" : "wood_door_solid",
                          is_open: k === "opening",
                          glazing_type: k === "window" ? "double" : k === "door" ? "solid_door" : "open_portal",
                          thickness_mm: k === "window" ? 24 : 45,
                          transmission_loss_db: k === "opening" ? 0 : 28,
                        });
                      });
                      setSelection({ kind: "opening", id: opId });
                    }}
                    className="px-1.5 py-0.5 rounded bg-[#181c26] hover:bg-[#222838] border border-[#283042] text-[10px] text-sky-300 capitalize"
                  >
                    +{k}
                  </button>
                ))}
              </div>
            </div>
            {project.room.openings
              .filter((o) => o.wall_id === wall.id)
              .map((op) => (
                <button
                  key={op.id}
                  onClick={() => setSelection({ kind: "opening", id: op.id })}
                  className="w-full text-left px-2 py-1 rounded bg-[#161a24] hover:bg-[#1e2432] border border-[#232938] text-[11px] flex justify-between"
                >
                  <span className="capitalize text-slate-200">{op.kind}</span>
                  <span className={op.is_open ? "text-amber-300 font-mono" : "text-slate-400 font-mono"}>
                    {op.is_open ? "OPEN" : "CLOSED"} ({op.width}×{op.height}m)
                  </span>
                </button>
              ))}
          </div>
        </div>
      );
    }

    if (selection.kind === "opening") {
      const op = project.room.openings.find((o) => o.id === selection.id);
      if (!op) return null;
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-300 capitalize">
              {op.kind} Aperture
            </span>
            <div className="flex items-center gap-2">
              <button onClick={() => setSelection({ kind: "wall", id: op.wall_id })} className="text-[10px] text-slate-400">
                Wall
              </button>
              <button onClick={deleteSelected} className="p-1 text-rose-400 hover:text-rose-300">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between bg-[#161a24] p-2 rounded border border-[#232938] text-xs cursor-pointer">
            <span className="text-slate-200">Aperture State (Open = Energy Leakage)</span>
            <input
              type="checkbox"
              checked={Boolean(op.is_open)}
              onChange={(e) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.is_open = e.target.checked;
                })
              }
              className="accent-amber-500"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-400">Type</span>
              <select
                value={op.kind}
                onChange={(e) =>
                  mutateProject((p) => {
                    const x = p.room.openings.find((o) => o.id === op.id);
                    if (x) x.kind = e.target.value as any;
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs"
              >
                <option value="window">Window</option>
                <option value="door">Door</option>
                <option value="opening">Adjacent Room Opening</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-400">Glazing / Construction</span>
              <select
                value={op.glazing_type ?? "double"}
                onChange={(e) =>
                  mutateProject((p) => {
                    const x = p.room.openings.find((o) => o.id === op.id);
                    if (x) {
                      x.glazing_type = e.target.value as any;
                      if (e.target.value === "single") x.material_id = "glass";
                      else if (e.target.value === "double") x.material_id = "double_glass";
                      else if (e.target.value === "solid_door") x.material_id = "wood_door_solid";
                    }
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs"
              >
                <option value="single">Single Glazing</option>
                <option value="double">Double Glazing</option>
                <option value="acoustic_laminated">Acoustic Laminated</option>
                <option value="solid_door">Solid Door</option>
                <option value="open_portal">Open Portal</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumField
              label="Width"
              unit={uLabel}
              value={toDisplayLength(op.width, project.units)}
              min={0.3}
              onChange={(v) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.width = Math.max(0.3, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Height"
              unit={uLabel}
              value={toDisplayLength(op.height, project.units)}
              min={0.3}
              onChange={(v) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.height = Math.max(0.3, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Sill Y"
              unit={uLabel}
              value={toDisplayLength(op.sill_height, project.units)}
              min={0}
              onChange={(v) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.sill_height = Math.max(0, fromDisplayLength(v, project.units));
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <NumField
              label="Trans. Loss"
              unit="dB"
              step={1}
              min={0}
              max={65}
              value={op.transmission_loss_db ?? 28}
              onChange={(v) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.transmission_loss_db = v;
                })
              }
            />
            <NumField
              label="Adj. Space RT60"
              unit="s"
              step={0.1}
              min={0.1}
              max={5}
              value={op.adjacent_space_rt60_s ?? 0.8}
              onChange={(v) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.adjacent_space_rt60_s = v;
                })
              }
            />
          </div>

          {!op.is_open && (
            <MaterialReadout
              label="Closed Surface Material"
              materialId={op.material_id}
              onChange={(matId) =>
                mutateProject((p) => {
                  const x = p.room.openings.find((o) => o.id === op.id);
                  if (x) x.material_id = matId;
                })
              }
            />
          )}
        </div>
      );
    }

    if (selection.kind === "floor" || selection.kind === "ceiling") {
      const isFloor = selection.kind === "floor";
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-300">
              {isFloor ? "Room Floor" : "Room Ceiling"}
            </span>
            <button onClick={() => setSelection({ kind: "room" })} className="text-[10px] text-slate-400">
              Room
            </button>
          </div>
          <MaterialReadout
            label={isFloor ? "Floor Material" : "Ceiling Material"}
            materialId={isFloor ? project.room.floor_material_id : project.room.ceiling_material_id}
            onChange={(matId) =>
              mutateProject((p) => {
                if (isFloor) p.room.floor_material_id = matId;
                else p.room.ceiling_material_id = matId;
              })
            }
          />
        </div>
      );
    }

    if (selection.kind === "speaker") {
      const spk = project.speakers.find((s) => s.id === selection.id);
      if (!spk) return null;
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <input
              type="text"
              value={spk.name}
              onChange={(e) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.name = e.target.value;
                }, false)
              }
              className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs font-semibold text-sky-300 w-40 outline-none"
            />
            <button onClick={deleteSelected} className="p-1 text-rose-400 hover:text-rose-300" title="Remove Speaker">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center justify-between text-xs bg-[#161a24] p-2 rounded border border-[#232938]">
            <span className="text-slate-400">{spk.manufacturer} {spk.model}</span>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={spk.enabled}
                onChange={(e) =>
                  mutateProject((p) => {
                    const s = p.speakers.find((x) => x.id === spk.id);
                    if (s) s.enabled = e.target.checked;
                  })
                }
                className="accent-sky-500"
              />
              <span>Active</span>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumField
              label="X"
              unit={uLabel}
              value={toDisplayLength(spk.position.x, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.position.x = fromDisplayLength(v, project.units);
                })
              }
            />
            <NumField
              label="Height Y"
              unit={uLabel}
              value={toDisplayLength(spk.position.y, project.units)}
              min={0.1}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.position.y = Math.max(0.1, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Z"
              unit={uLabel}
              value={toDisplayLength(spk.position.z, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.position.z = fromDisplayLength(v, project.units);
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <NumField
              label="Azimuth"
              unit="deg"
              step={5}
              value={spk.azimuth_deg}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.azimuth_deg = v;
                })
              }
            />
            <NumField
              label="Tilt / Elev"
              unit="deg"
              step={2}
              min={-90}
              max={90}
              value={spk.elevation_deg}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.elevation_deg = v;
                })
              }
            />
            <NumField
              label="Sensitivity"
              unit="dB"
              step={1}
              value={spk.sensitivity_db_1w1m}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.sensitivity_db_1w1m = v;
                })
              }
            />
            <NumField
              label="Drive Gain"
              unit="dB"
              step={1}
              min={-40}
              max={24}
              value={spk.gain_db}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.gain_db = v;
                })
              }
            />
            <NumField
              label="Horiz Cov"
              unit="deg"
              step={5}
              min={10}
              max={360}
              value={spk.coverage_h_deg}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.coverage_h_deg = v;
                })
              }
            />
            <NumField
              label="Vert Cov"
              unit="deg"
              step={5}
              min={10}
              max={360}
              value={spk.coverage_v_deg}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.coverage_v_deg = v;
                })
              }
            />
            <NumField
              label="Delay"
              unit="ms"
              step={0.5}
              min={0}
              max={500}
              value={spk.delay_ms ?? 0}
              onChange={(v) =>
                mutateProject((p) => {
                  const s = p.speakers.find((x) => x.id === spk.id);
                  if (s) s.delay_ms = Math.max(0, v);
                })
              }
            />
            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] text-slate-400">Signal Bus</span>
              <select
                value={spk.signal_bus ?? "main_LR"}
                onChange={(e) =>
                  mutateProject((p) => {
                    const s = p.speakers.find((x) => x.id === spk.id);
                    if (s) s.signal_bus = e.target.value as any;
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
              >
                <option value="main_LR">Main L/R</option>
                <option value="ch_1">Bus Ch 1</option>
                <option value="ch_2">Bus Ch 2</option>
                <option value="sub_lfe">Sub / LFE</option>
              </select>
            </label>
          </div>

          <div className="flex items-center justify-between text-xs bg-[#161a24] px-2 py-1.5 rounded border border-[#232938]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(spk.muted)}
                onChange={(e) =>
                  mutateProject((p) => {
                    const s = p.speakers.find((x) => x.id === spk.id);
                    if (s) s.muted = e.target.checked;
                  })
                }
                className="accent-rose-500"
              />
              <span>Mute</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(spk.polarity_invert)}
                onChange={(e) =>
                  mutateProject((p) => {
                    const s = p.speakers.find((x) => x.id === spk.id);
                    if (s) s.polarity_invert = e.target.checked;
                  })
                }
                className="accent-amber-500"
              />
              <span>Polarity Ø (Invert)</span>
            </label>
          </div>

          <div className="bg-[#151923] border border-[#232938] rounded p-2 text-[10px] space-y-1">
            <div className="text-slate-400">
              Max SPL: <span className="font-mono text-slate-200">{spk.max_spl_db} dB</span> | Range:{" "}
              <span className="font-mono text-slate-200">{spk.freq_min_hz}–{spk.freq_max_hz} Hz</span>
            </div>
            <div className="text-slate-500">Directivity model: {spk.directivity_model}</div>
          </div>
        </div>
      );
    }

    if (selection.kind === "microphone") {
      const mic = project.microphones.find((m) => m.id === selection.id);
      if (!mic) return null;
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <input
              type="text"
              value={mic.name}
              onChange={(e) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.name = e.target.value;
                }, false)
              }
              className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs font-semibold text-emerald-300 w-40 outline-none"
            />
            <button onClick={deleteSelected} className="p-1 text-rose-400 hover:text-rose-300">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-400">Receiver Mode</span>
              <select
                value={mic.receiver_mode ?? "human_listener"}
                onChange={(e) =>
                  mutateProject((p) => {
                    const m = p.microphones.find((x) => x.id === mic.id);
                    if (m) m.receiver_mode = e.target.value as any;
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="human_listener">Human Listener (Binaural ITD/ILD)</option>
                <option value="microphone">Physical Microphone (Polar)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-400">Polar Pattern</span>
              <select
                value={mic.polar_pattern}
                onChange={(e) =>
                  mutateProject((p) => {
                    const m = p.microphones.find((x) => x.id === mic.id);
                    if (m) m.polar_pattern = e.target.value as PolarPattern;
                  })
                }
                className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="omni">Omnidirectional</option>
                <option value="cardioid">Cardioid</option>
                <option value="supercardioid">Supercardioid</option>
                <option value="hypercardioid">Hypercardioid</option>
                <option value="figure8">Figure-Eight (Bidirectional)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumField
              label="X"
              unit={uLabel}
              value={toDisplayLength(mic.position.x, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.position.x = fromDisplayLength(v, project.units);
                })
              }
            />
            <NumField
              label="Height Y"
              unit={uLabel}
              value={toDisplayLength(mic.position.y, project.units)}
              min={0.1}
              onChange={(v) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.position.y = Math.max(0.1, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Z"
              unit={uLabel}
              value={toDisplayLength(mic.position.z, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.position.z = fromDisplayLength(v, project.units);
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <NumField
              label="Aim Azimuth"
              unit="deg"
              step={5}
              value={mic.azimuth_deg}
              onChange={(v) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.azimuth_deg = v;
                })
              }
            />
            {mic.receiver_mode === "human_listener" ? (
              <NumField
                label="Head Offset"
                unit="deg"
                step={5}
                min={-120}
                max={120}
                value={mic.head_azimuth_offset_deg ?? 0}
                onChange={(v) =>
                  mutateProject((p) => {
                    const m = p.microphones.find((x) => x.id === mic.id);
                    if (m) m.head_azimuth_offset_deg = v;
                  })
                }
              />
            ) : (
              <NumField
                label="Preamp Gain"
              unit="dB"
              step={1}
              min={-20}
              max={60}
              value={mic.gain_db}
              onChange={(v) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.gain_db = v;
                })
              }
            />
            )}
          </div>

          {/* FOH / Listener Controls: Lock, Visibility, Nudge & Reset */}
          <div className="bg-[#161a24] border border-[#232938] rounded p-2 space-y-2 text-[10px]">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(mic.locked)}
                  onChange={(e) =>
                    mutateProject((p) => {
                      const m = p.microphones.find((x) => x.id === mic.id);
                      if (m) m.locked = e.target.checked;
                    })
                  }
                  className="accent-amber-500"
                />
                <span>Lock Pos</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mic.visible !== false}
                  onChange={(e) =>
                    mutateProject((p) => {
                      const m = p.microphones.find((x) => x.id === mic.id);
                      if (m) m.visible = e.target.checked;
                    })
                  }
                  className="accent-sky-500"
                />
                <span>Visible</span>
              </label>
              <button
                onClick={() =>
                  mutateProject((p) => {
                    const m = p.microphones.find((x) => x.id === mic.id);
                    if (m) {
                      m.position = { x: 0, y: 1.65, z: 2.0 };
                      m.azimuth_deg = 180;
                      m.head_azimuth_offset_deg = 0;
                    }
                  })
                }
                className="px-1.5 py-0.5 rounded bg-[#1e2432] border border-[#2e374b] text-slate-300"
              >
                Reset FOH
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  ["← Left", -0.5, 0],
                  ["Right →", 0.5, 0],
                  ["↑ Fwd", 0, -0.5],
                  ["↓ Back", 0, 0.5],
                ] as const
              ).map(([lbl, dx, dz]) => (
                <button
                  key={lbl}
                  disabled={Boolean(mic.locked)}
                  onClick={() =>
                    mutateProject((p) => {
                      const m = p.microphones.find((x) => x.id === mic.id);
                      if (m && !m.locked) {
                        m.position.x = Number((m.position.x + dx).toFixed(2));
                        m.position.z = Number((m.position.z + dz).toFixed(2));
                      }
                    })
                  }
                  className="py-1 rounded bg-[#181c26] hover:bg-[#222838] border border-[#283042] text-slate-200 disabled:opacity-40"
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={mic.proximity_effect_enabled}
              onChange={(e) =>
                mutateProject((p) => {
                  const m = p.microphones.find((x) => x.id === mic.id);
                  if (m) m.proximity_effect_enabled = e.target.checked;
                })
              }
              className="accent-emerald-500"
            />
            <span>Proximity effect approximation (&lt;0.6 m)</span>
          </label>
        </div>
      );
    }

    if (selection.kind === "object") {
      const obj = project.objects.find((o) => o.id === selection.id);
      if (!obj) return null;
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <input
              type="text"
              value={obj.name}
              onChange={(e) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.name = e.target.value;
                }, false)
              }
              className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs font-semibold text-amber-300 w-40 outline-none"
            />
            <button onClick={deleteSelected} className="p-1 text-rose-400 hover:text-rose-300">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumField
              label="X"
              unit={uLabel}
              value={toDisplayLength(obj.position.x, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.position.x = fromDisplayLength(v, project.units);
                })
              }
            />
            <NumField
              label="Y"
              unit={uLabel}
              value={toDisplayLength(obj.position.y, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.position.y = fromDisplayLength(v, project.units);
                })
              }
            />
            <NumField
              label="Z"
              unit={uLabel}
              value={toDisplayLength(obj.position.z, project.units)}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.position.z = fromDisplayLength(v, project.units);
                })
              }
            />
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumField
              label="Width"
              unit={uLabel}
              value={toDisplayLength(obj.dimensions.x, project.units)}
              min={0.1}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.dimensions.x = Math.max(0.05, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Height"
              unit={uLabel}
              value={toDisplayLength(obj.dimensions.y, project.units)}
              min={0.02}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.dimensions.y = Math.max(0.02, fromDisplayLength(v, project.units));
                })
              }
            />
            <NumField
              label="Depth"
              unit={uLabel}
              value={toDisplayLength(obj.dimensions.z, project.units)}
              min={0.05}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.dimensions.z = Math.max(0.05, fromDisplayLength(v, project.units));
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <NumField
              label="Rot Y (Yaw)"
              unit="deg"
              step={15}
              value={obj.rotation_deg.y}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.rotation_deg.y = v;
                })
              }
            />
            <NumField
              label="Count"
              step={1}
              min={1}
              value={obj.count}
              onChange={(v) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.count = Math.max(1, Math.round(v));
                })
              }
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={obj.participates_in_acoustics}
              onChange={(e) =>
                mutateProject((p) => {
                  const o = p.objects.find((x) => x.id === obj.id);
                  if (o) o.participates_in_acoustics = e.target.checked;
                })
              }
              className="accent-sky-500"
            />
            <span>Include in acoustic absorption</span>
          </label>

          <MaterialReadout
            materialId={obj.material_id}
            onChange={(matId) =>
              mutateProject((p) => {
                const o = p.objects.find((x) => x.id === obj.id);
                if (o) o.material_id = matId;
              })
            }
          />
        </div>
      );
    }

    // Default: Room Inspector
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-sky-300">Room Geometry &amp; Surfaces</span>
          <button
            onClick={() => setUnits(project.units === "metric" ? "imperial" : "metric")}
            className="text-[10px] px-2 py-0.5 rounded bg-[#181c26] border border-[#283042] text-slate-300 uppercase"
          >
            {project.units}
          </button>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-slate-400">Room Shape</span>
          <select
            value={project.room.shape}
            onChange={(e) =>
              rebuildRoomShape(
                e.target.value as RoomShape,
                project.room.width,
                project.room.length,
                project.room.height
              )
            }
            className="bg-[#181c26] border border-[#283042] rounded px-2 py-1.5 text-xs text-slate-100"
          >
            <option value="rectangular">Rectangular</option>
            <option value="square">Square</option>
            <option value="l_shaped">L-Shaped</option>
            <option value="polygonal">Polygonal (Splayed Walls)</option>
            <option value="circular">Circular / Elliptical</option>
            <option value="irregular">Irregular (Drag 2D Vertices)</option>
          </select>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <NumField
            label="Width"
            unit={uLabel}
            min={1.5}
            value={toDisplayLength(project.room.width, project.units)}
            onChange={(v) =>
              rebuildRoomShape(
                project.room.shape,
                Math.max(1.5, fromDisplayLength(v, project.units)),
                project.room.length,
                project.room.height
              )
            }
          />
          <NumField
            label="Length"
            unit={uLabel}
            min={1.5}
            value={toDisplayLength(project.room.length, project.units)}
            onChange={(v) =>
              rebuildRoomShape(
                project.room.shape,
                project.room.width,
                Math.max(1.5, fromDisplayLength(v, project.units)),
                project.room.height
              )
            }
          />
          <NumField
            label="Height"
            unit={uLabel}
            min={1.8}
            value={toDisplayLength(project.room.height, project.units)}
            onChange={(v) =>
              rebuildRoomShape(
                project.room.shape,
                project.room.width,
                project.room.length,
                Math.max(1.8, fromDisplayLength(v, project.units))
              )
            }
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">Ceiling Shape</span>
            <select
              value={project.room.ceiling_shape}
              onChange={(e) =>
                mutateProject((p) => {
                  p.room.ceiling_shape = e.target.value as any;
                })
              }
              className="bg-[#181c26] border border-[#283042] rounded px-2 py-1 text-xs text-slate-100"
            >
              <option value="flat">Flat</option>
              <option value="pitched">Pitched</option>
              <option value="vaulted">Vaulted</option>
              <option value="coffered">Coffered</option>
            </select>
          </label>
          <NumField
            label="Target RT60"
            unit="s"
            step={0.05}
            min={0.1}
            max={5.0}
            value={project.acoustic_settings.target_rt60_s ?? 0.5}
            onChange={(v) =>
              mutateProject((p) => {
                p.acoustic_settings.target_rt60_s = v;
              })
            }
          />
        </div>

        {simulation && (
          <div className="grid grid-cols-2 gap-2 bg-[#161a24] p-2 rounded border border-[#232938] text-[11px]">
            <div>
              <div className="text-[10px] text-slate-500">Volume</div>
              <div className="font-mono text-slate-100">{formatVolume(simulation.geometry.volume_m3, project.units)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Surface Area</div>
              <div className="font-mono text-slate-100">{formatArea(simulation.geometry.total_surface_area_m2, project.units)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Schroeder Freq</div>
              <div className="font-mono text-amber-300">{simulation.reverberation.schroeder_frequency_hz} Hz</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Crit Dist (Q=1)</div>
              <div className="font-mono text-sky-300">{formatLength(simulation.reverberation.critical_distance_omni_m, project.units)}</div>
            </div>
          </div>
        )}

        <MaterialReadout
          label="Floor Material"
          materialId={project.room.floor_material_id}
          onChange={(id) =>
            mutateProject((p) => {
              p.room.floor_material_id = id;
            })
          }
        />
        <MaterialReadout
          label="Ceiling Material"
          materialId={project.room.ceiling_material_id}
          onChange={(id) =>
            mutateProject((p) => {
              p.room.ceiling_material_id = id;
            })
          }
        />

        {/* Quick Wall List */}
        <div className="border-t border-[#232938] pt-2">
          <div className="text-[10px] font-semibold text-slate-400 uppercase mb-1">Walls ({project.room.walls.length})</div>
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {project.room.walls.map((w) => (
              <button
                key={w.id}
                onClick={() => setSelection({ kind: "wall", id: w.id })}
                className="w-full text-left px-2 py-1 rounded bg-[#161a24] hover:bg-[#1e2432] text-[11px] flex justify-between text-slate-300"
              >
                <span>{w.name}</span>
                <span className="text-slate-500 font-mono truncate max-w-[100px]">{w.material_id}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  };

  return (
    <aside className="w-72 bg-[#12151c] border-l border-[#232938] flex flex-col shrink-0 overflow-hidden">
      <div className="px-3 py-2 border-b border-[#232938] flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
          <span>Properties Inspector</span>
        </div>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1c2230] text-slate-300 uppercase">
          {selection.kind}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-3">{renderContent()}</div>
    </aside>
  );
};
