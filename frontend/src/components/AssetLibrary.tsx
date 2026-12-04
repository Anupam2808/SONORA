import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { ASSET_CATALOG, ASSET_CATEGORIES, type AssetCatalogItem } from "../data/catalog";
import { useSonoraStore } from "../store/useSonoraStore";

export function spawnCatalogItem(
  item: AssetCatalogItem,
  dropPos?: { x: number; z: number }
) {
  const store = useSonoraStore.getState();
  const proj = store.project;
  if (!proj) return;

  const uid = Math.random().toString(36).slice(2, 7);

  if (item.assetKind === "material_brush" && item.materialId) {
    const sel = store.selection;
    store.mutateProject((p) => {
      if (sel.kind === "wall") {
        const w = p.room.walls.find((wl) => wl.id === sel.id);
        if (w) w.material_id = item.materialId!;
      } else if (sel.kind === "floor") {
        p.room.floor_material_id = item.materialId!;
      } else if (sel.kind === "ceiling") {
        p.room.ceiling_material_id = item.materialId!;
      } else if (sel.kind === "object") {
        const obj = p.objects.find((o) => o.id === sel.id);
        if (obj) obj.material_id = item.materialId!;
      } else {
        // Apply to all walls if room is selected
        p.room.walls.forEach((w) => {
          w.material_id = item.materialId!;
        });
      }
    });
    store.addLog("info", `Applied material "${item.label}" to ${sel.kind}.`);
    return;
  }

  if (item.assetKind === "opening") {
    const sel = store.selection;
    const targetWall =
      sel.kind === "wall"
        ? proj.room.walls.find((w) => w.id === sel.id)
        : proj.room.walls[0];
    if (!targetWall) return;
    const opId = `op_${uid}`;
    store.mutateProject((p) => {
      p.room.openings.push({
        id: opId,
        kind: item.openingKind ?? "door",
        wall_id: targetWall.id,
        offset_along_wall: 0.5,
        width: item.openingKind === "window" ? 2.2 : 0.95,
        height: item.openingKind === "window" ? 1.3 : 2.1,
        sill_height: item.openingKind === "window" ? 0.9 : 0.0,
        material_id: item.materialId ?? "wood_door_solid",
      });
    });
    store.setSelection({ kind: "opening", id: opId });
    store.addLog("info", `Inserted ${item.label} on ${targetWall.name}.`);
    return;
  }

  if (item.assetKind === "speaker" && item.templateSpeaker) {
    const t = item.templateSpeaker;
    const basePos = t.position ?? { x: 0, y: 2.0, z: -2.0 };
    store.addSpeaker({
      id: `spk_${uid}`,
      name: `${t.name ?? item.label}`,
      manufacturer: t.manufacturer ?? "SONORA Pro",
      model: t.model ?? "PS-12",
      speaker_type: t.speaker_type ?? "point_source",
      position: {
        x: dropPos ? Number(dropPos.x.toFixed(2)) : basePos.x,
        y: Math.min(proj.room.height - 0.25, basePos.y),
        z: dropPos ? Number(dropPos.z.toFixed(2)) : basePos.z,
      },
      azimuth_deg: t.azimuth_deg ?? 0,
      elevation_deg: t.elevation_deg ?? -8,
      roll_deg: 0,
      sensitivity_db_1w1m: t.sensitivity_db_1w1m ?? 96,
      max_spl_db: t.max_spl_db ?? 125,
      power_watts: t.power_watts ?? 400,
      gain_db: 0,
      coverage_h_deg: t.coverage_h_deg ?? 90,
      coverage_v_deg: t.coverage_v_deg ?? 60,
      freq_min_hz: t.freq_min_hz ?? 55,
      freq_max_hz: t.freq_max_hz ?? 18000,
      freq_response_db: {
        "125": -2,
        "250": 0,
        "500": 0,
        "1000": 0,
        "2000": 0.5,
        "4000": 0,
        "8000": -1.5,
      },
      directivity_model: t.directivity_model ?? "simplified_cardioid_cone",
      enabled: true,
    });
    store.addLog("info", `Placed speaker "${item.label}".`);
    return;
  }

  if (item.assetKind === "microphone" && item.templateMic) {
    const t = item.templateMic;
    const basePos = t.position ?? { x: 0, y: 1.3, z: 0.5 };
    store.addMicrophone({
      id: `mic_${uid}`,
      name: `${t.name ?? item.label}`,
      manufacturer: t.manufacturer ?? "SONORA Transducer",
      model: t.model ?? "M-1",
      mic_type: t.mic_type ?? "condenser",
      position: {
        x: dropPos ? Number(dropPos.x.toFixed(2)) : basePos.x,
        y: Math.min(proj.room.height - 0.2, basePos.y),
        z: dropPos ? Number(dropPos.z.toFixed(2)) : basePos.z,
      },
      azimuth_deg: t.azimuth_deg ?? 180,
      elevation_deg: 0,
      polar_pattern: t.polar_pattern ?? "cardioid",
      receiver_mode: t.receiver_mode ?? "microphone",
      is_foh: t.is_foh ?? false,
      locked: false,
      visible: true,
      head_azimuth_offset_deg: 0,
      sensitivity_mv_pa: 12,
      gain_db: 0,
      freq_response_db: { "125": -1, "250": 0, "500": 0, "1000": 0.5, "2000": 1.5, "4000": 2, "8000": 0.5 },
      proximity_effect_enabled: true,
      enabled: true,
    });
    store.addLog("info", `Placed microphone "${item.label}".`);
    return;
  }

  if (item.assetKind === "object" && item.templateObject) {
    const t = item.templateObject;
    const basePos = t.position ?? { x: 0, y: 0.5, z: 0 };
    store.addSceneObject({
      id: `obj_${uid}`,
      name: t.name ?? item.label,
      category: t.category ?? "furniture",
      kind: t.kind ?? "furniture",
      position: {
        x: dropPos ? Number(dropPos.x.toFixed(2)) : basePos.x,
        y: basePos.y,
        z: dropPos ? Number(dropPos.z.toFixed(2)) : basePos.z,
      },
      rotation_deg: { x: 0, y: 0, z: 0 },
      dimensions: t.dimensions ?? { x: 1, y: 1, z: 1 },
      material_id: t.material_id ?? "wood_door_solid",
      participates_in_acoustics: t.participates_in_acoustics ?? true,
      count: t.count ?? 1,
    });
    store.addLog("info", `Added "${item.label}" to room.`);
  }
}

export const AssetLibrary: React.FC = () => {
  const [query, setQuery] = useState("");
  const [openCats, setOpenCats] = useState<Record<string, boolean>>({
    room_structures: true,
    speakers: true,
    microphones: true,
    treatment: true,
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ASSET_CATALOG;
    return ASSET_CATALOG.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.subtitle.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q)
    );
  }, [query]);

  const toggleCat = (cat: string) =>
    setOpenCats((prev) => ({ ...prev, [cat]: !prev[cat] }));

  return (
    <aside className="w-64 bg-[#12151c] border-r border-[#232938] flex flex-col shrink-0 overflow-hidden">
      <div className="p-2.5 border-b border-[#232938]">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
          Asset Library
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search speakers, panels..."
            className="w-full bg-[#181c26] border border-[#283042] focus:border-sky-500 rounded pl-8 pr-2 py-1 text-xs text-slate-200 placeholder-slate-500 outline-none"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
        {ASSET_CATEGORIES.map((cat) => {
          const items = filtered.filter((i) => i.category === cat.id);
          if (!items.length) return null;
          const isOpen = query.trim().length > 0 || !!openCats[cat.id];
          return (
            <div key={cat.id} className="rounded border border-[#1d2230] bg-[#141821]">
              <button
                onClick={() => toggleCat(cat.id)}
                className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 hover:bg-[#1a202c]"
              >
                <span>{cat.label}</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-500 font-mono">{items.length}</span>
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                  )}
                </div>
              </button>
              {isOpen && (
                <div className="px-1.5 pb-1.5 space-y-1">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/sonora-asset", JSON.stringify(item));
                      }}
                      onClick={() => spawnCatalogItem(item)}
                      className="group flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#181c26] hover:bg-[#202736] border border-transparent hover:border-sky-500/40 cursor-grab active:cursor-grabbing transition-colors"
                      title="Click or drag into 2D/3D room"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 truncate">
                          {item.label}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">{item.subtitle}</div>
                      </div>
                      <Plus className="w-3.5 h-3.5 text-slate-500 group-hover:text-sky-400 shrink-0" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="px-3 py-2 border-t border-[#232938] text-[10px] text-slate-500 leading-snug">
        Click or drag items into the 2D/3D viewport. Materials apply to the selected surface.
      </div>
    </aside>
  );
};
