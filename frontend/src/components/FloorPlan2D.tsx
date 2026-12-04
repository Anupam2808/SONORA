import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSonoraStore } from "../store/useSonoraStore";
import { register2DSvgElement } from "../utils/exportDesign";
import { formatLength } from "../utils/units";
import { spawnCatalogItem } from "./AssetLibrary";
import type { AssetCatalogItem } from "../data/catalog";

function splColor(spl: number, minSpl: number, maxSpl: number): string {
  const span = Math.max(4, maxSpl - minSpl);
  const t = Math.max(0, Math.min(1, (spl - minSpl) / span));
  // Blue -> Cyan -> Emerald -> Amber -> Red
  const hue = (1 - t) * 230;
  return `hsla(${hue}, 85%, 52%, 0.34)`;
}

function polarRadius(pattern: string, thetaRad: number): number {
  const b =
    pattern === "omni"
      ? 0
      : pattern === "cardioid"
      ? 0.5
      : pattern === "supercardioid"
      ? 0.63
      : pattern === "hypercardioid"
      ? 0.75
      : 1.0;
  return Math.abs(1 - b + b * Math.cos(thetaRad));
}

export const FloorPlan2D: React.FC = () => {
  const {
    project,
    materials,
    selection,
    setSelection,
    mutateProject,
    snapToGrid,
    gridStepM,
    measureToolActive,
    layers,
    simulation,
  } = useSonoraStore();

  const svgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    register2DSvgElement(svgRef.current);
    return () => register2DSvgElement(null);
  }, []);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragState, setDragState] = useState<
    | { kind: "pan"; startX: number; startY: number; origPan: { x: number; y: number } }
    | { kind: "speaker" | "microphone" | "object"; id: string }
    | { kind: "vertex"; idx: number }
    | null
  >(null);
  const [measurePts, setMeasurePts] = useState<Array<{ x: number; z: number }>>([]);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; z: number } | null>(null);

  const matMap = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  if (!project) return null;

  const scale = 34 * zoom; // px per meter
  const toSvg = (wx: number, wz: number) => ({
    x: 400 + pan.x + wx * scale,
    y: 260 + pan.y + wz * scale,
  });

  const clientToWorld = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, z: 0 };
    const sx = ((clientX - rect.left) / rect.width) * 800;
    const sy = ((clientY - rect.top) / rect.height) * 520;
    let wx = (sx - 400 - pan.x) / scale;
    let wz = (sy - 260 - pan.y) / scale;
    if (snapToGrid) {
      wx = Math.round(wx / gridStepM) * gridStepM;
      wz = Math.round(wz / gridStepM) * gridStepM;
    }
    return { x: Number(wx.toFixed(3)), z: Number(wz.toFixed(3)) };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const w = clientToWorld(e.clientX, e.clientY);
    setHoverCoord(w);
    if (!dragState) return;
    if (dragState.kind === "pan") {
      setPan({
        x: dragState.origPan.x + (e.clientX - dragState.startX),
        y: dragState.origPan.y + (e.clientY - dragState.startY),
      });
      return;
    }
    mutateProject((p) => {
      if (dragState.kind === "speaker") {
        const sp = p.speakers.find((s) => s.id === dragState.id);
        if (sp) {
          sp.position.x = w.x;
          sp.position.z = w.z;
        }
      } else if (dragState.kind === "microphone") {
        const mc = p.microphones.find((m) => m.id === dragState.id);
        if (mc) {
          mc.position.x = w.x;
          mc.position.z = w.z;
        }
      } else if (dragState.kind === "object") {
        const ob = p.objects.find((o) => o.id === dragState.id);
        if (ob) {
          ob.position.x = w.x;
          ob.position.z = w.z;
        }
      } else if (dragState.kind === "vertex") {
        if (p.room.polygon[dragState.idx]) {
          p.room.polygon[dragState.idx] = { x: w.x, y: w.z };
          // Sync walls to polygon
          const n = p.room.polygon.length;
          for (let i = 0; i < n; i++) {
            if (p.room.walls[i]) {
              p.room.walls[i].start = p.room.polygon[i];
              p.room.walls[i].end = p.room.polygon[(i + 1) % n];
            }
          }
        }
      }
    }, false);
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!measureToolActive) return;
    const w = clientToWorld(e.clientX, e.clientY);
    setMeasurePts((prev) => (prev.length >= 2 ? [w] : [...prev, w]));
  };

  const polyPointsAttr = project.room.polygon
    .map((pt) => {
      const s = toSvg(pt.x, pt.y);
      return `${s.x},${s.y}`;
    })
    .join(" ");

  const cSound = simulation?.reverberation.speed_of_sound_mps ?? 343.2;

  return (
    <div
      className="relative w-full h-full bg-[#0d1017] overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const raw = e.dataTransfer.getData("application/sonora-asset");
        if (!raw) return;
        const item = JSON.parse(raw) as AssetCatalogItem;
        const w = clientToWorld(e.clientX, e.clientY);
        spawnCatalogItem(item, w);
      }}
    >
      <svg
        ref={svgRef}
        viewBox="0 0 800 520"
        className="w-full h-full cursor-crosshair"
        onWheel={(e) => {
          e.preventDefault();
          setZoom((z) => Math.max(0.25, Math.min(4.0, z * (e.deltaY < 0 ? 1.1 : 0.9))));
        }}
        onPointerDown={(e) => {
          if (e.target === svgRef.current && !measureToolActive) {
            setSelection({ kind: "room" });
            setDragState({ kind: "pan", startX: e.clientX, startY: e.clientY, origPan: pan });
          }
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDragState(null)}
        onClick={handleSvgClick}
      >
        <defs>
          <pattern id="sonoraGrid" width={scale} height={scale} patternUnits="userSpaceOnUse" x={400 + pan.x} y={260 + pan.y}>
            <path d={`M ${scale} 0 L 0 0 0 ${scale}`} fill="none" stroke="#1b2130" strokeWidth="1" />
          </pattern>
        </defs>

        {layers.grid && <rect width="800" height="520" fill="url(#sonoraGrid)" />}

        {/* Floor polygon */}
        {polyPointsAttr && (
          <polygon
            points={polyPointsAttr}
            fill={matMap.get(project.room.floor_material_id)?.color_hex ?? "#1e2431"}
            fillOpacity={0.22}
            stroke="none"
            onClick={() => !measureToolActive && setSelection({ kind: "floor" })}
          />
        )}

        {/* 2D SPL Heatmap Overlay */}
        {layers.splHeatmap && simulation?.spl_map && (
          <g pointerEvents="none">
            {simulation.spl_map.total_spl_grid.map((row, iz) => {
              const nz = simulation.spl_map.total_spl_grid.length;
              const nx = row.length;
              const x0 = simulation.spl_map.x_min;
              const x1 = simulation.spl_map.x_max;
              const z0 = simulation.spl_map.z_min;
              const z1 = simulation.spl_map.z_max;
              const cellW = ((x1 - x0) / nx) * scale;
              const cellH = ((z1 - z0) / nz) * scale;
              return row.map((val, ix) => {
                const wx = x0 + (ix / nx) * (x1 - x0);
                const wz = z0 + (iz / nz) * (z1 - z0);
                const p = toSvg(wx, wz);
                return (
                  <rect
                    key={`${ix}_${iz}`}
                    x={p.x}
                    y={p.y}
                    width={cellW + 0.8}
                    height={cellH + 0.8}
                    fill={splColor(val, simulation.spl_map.min_spl_db, simulation.spl_map.max_spl_db)}
                  />
                );
              });
            })}
          </g>
        )}

        {/* Reflection Rays 2D projection */}
        {layers.rays && simulation?.reflections.paths && (
          <g pointerEvents="none">
            {simulation.reflections.paths.slice(0, 16).map((rp) => {
              const pts = rp.points.map((pt) => toSvg(pt[0], pt[2]));
              const dAttr = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
              const stroke =
                rp.order === 0
                  ? "#38bdf8"
                  : rp.category === "discrete_echo"
                  ? "#f43f5e"
                  : "#f59e0b";
              return (
                <path
                  key={rp.id}
                  d={dAttr}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={rp.order === 0 ? 2 : 1.2}
                  strokeOpacity={rp.order === 0 ? 0.9 : 0.55}
                  strokeDasharray={rp.order === 0 ? undefined : "4 3"}
                />
              );
            })}
          </g>
        )}

        {/* Scene Objects */}
        {layers.furniture &&
          project.objects.map((obj) => {
            const p = toSvg(obj.position.x, obj.position.z);
            const w = obj.dimensions.x * scale;
            const d = obj.dimensions.z * scale;
            const isSel = selection.kind === "object" && selection.id === obj.id;
            const matColor = matMap.get(obj.material_id)?.color_hex ?? "#475569";
            return (
              <g
                key={obj.id}
                transform={`translate(${p.x}, ${p.y}) rotate(${-obj.rotation_deg.y})`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelection({ kind: "object", id: obj.id });
                  setDragState({ kind: "object", id: obj.id });
                }}
                className="cursor-move"
              >
                <rect
                  x={-w / 2}
                  y={-d / 2}
                  width={Math.max(8, w)}
                  height={Math.max(8, d)}
                  fill={matColor}
                  fillOpacity={0.55}
                  stroke={isSel ? "#38bdf8" : "#94a3b8"}
                  strokeWidth={isSel ? 2 : 1}
                  rx={2}
                />
                <text
                  y={3}
                  textAnchor="middle"
                  className="fill-slate-200 text-[9px] pointer-events-none select-none"
                >
                  {obj.name.slice(0, 16)}
                </text>
              </g>
            );
          })}

        {/* Walls */}
        {layers.walls &&
          project.room.walls.map((w) => {
            const a = toSvg(w.start.x, w.start.y);
            const b = toSvg(w.end.x, w.end.y);
            const isSel = selection.kind === "wall" && selection.id === w.id;
            const mat = matMap.get(w.material_id);
            return (
              <g key={w.id}>
                <line
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={isSel ? "#38bdf8" : mat?.color_hex ?? "#94a3b8"}
                  strokeWidth={isSel ? 6 : 4}
                  strokeLinecap="round"
                  className="cursor-pointer"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelection({ kind: "wall", id: w.id });
                  }}
                />
              </g>
            );
          })}

        {/* Editable Polygon Vertices for custom/polygonal rooms */}
        {layers.walls &&
          project.room.polygon.map((pt, idx) => {
            const s = toSvg(pt.x, pt.y);
            return (
              <circle
                key={`v_${idx}`}
                cx={s.x}
                cy={s.y}
                r={4.5}
                fill="#181c26"
                stroke="#64748b"
                strokeWidth={1.5}
                className="cursor-grab hover:stroke-sky-400"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragState({ kind: "vertex", idx });
                }}
              />
            );
          })}

        {/* Speakers + 2D Coverage Cones */}
        {layers.equipment &&
          project.speakers.map((spk) => {
            const p = toSvg(spk.position.x, spk.position.z);
            const isSel = selection.kind === "speaker" && selection.id === spk.id;
            const az = (spk.azimuth_deg * Math.PI) / 180;
            const halfCone = ((spk.coverage_h_deg * 0.5) * Math.PI) / 180;
            const coneR = Math.min(180, scale * 3.5);
            const dirX = Math.sin(az);
            const dirY = Math.cos(az);
            const x1 = p.x + Math.sin(az - halfCone) * coneR;
            const y1 = p.y + Math.cos(az - halfCone) * coneR;
            const x2 = p.x + Math.sin(az + halfCone) * coneR;
            const y2 = p.y + Math.cos(az + halfCone) * coneR;

            return (
              <g
                key={spk.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelection({ kind: "speaker", id: spk.id });
                  setDragState({ kind: "speaker", id: spk.id });
                }}
                className="cursor-move"
              >
                {layers.directivityCones && spk.enabled && spk.coverage_h_deg < 300 && (
                  <path
                    d={`M ${p.x} ${p.y} L ${x1} ${y1} A ${coneR} ${coneR} 0 0 0 ${x2} ${y2} Z`}
                    fill="#38bdf8"
                    fillOpacity={0.12}
                    stroke="#38bdf8"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={8}
                  fill={spk.speaker_type === "subwoofer" ? "#f59e0b" : "#0ea5e9"}
                  stroke={isSel ? "#ffffff" : "#0f172a"}
                  strokeWidth={isSel ? 2.5 : 1.5}
                />
                <line
                  x1={p.x}
                  y1={p.y}
                  x2={p.x + dirX * 15}
                  y2={p.y + dirY * 15}
                  stroke="#e0f2fe"
                  strokeWidth={2}
                />
                <text x={p.x} y={p.y - 12} textAnchor="middle" className="fill-sky-200 text-[10px] font-medium pointer-events-none">
                  {spk.name}
                </text>
              </g>
            );
          })}

        {/* Microphones & Human Listener Avatars */}
        {layers.equipment &&
          project.microphones
            .filter((mic) => mic.visible !== false)
            .map((mic) => {
              const p = toSvg(mic.position.x, mic.position.z);
              const isSel = selection.kind === "microphone" && selection.id === mic.id;
              const isHuman = mic.receiver_mode === "human_listener";
              const totalAzDeg = mic.azimuth_deg + (mic.head_azimuth_offset_deg ?? 0);
              const az = (totalAzDeg * Math.PI) / 180;

              if (isHuman) {
                const bodyAz = (mic.azimuth_deg * Math.PI) / 180;
                const fwdX = Math.sin(az);
                const fwdY = Math.cos(az);
                return (
                  <g
                    key={mic.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelection({ kind: "microphone", id: mic.id });
                      if (!mic.locked) {
                        setDragState({ kind: "microphone", id: mic.id });
                      }
                    }}
                    className={mic.locked ? "cursor-not-allowed" : "cursor-move"}
                  >
                    {/* Top-down human shoulders */}
                    <ellipse
                      cx={p.x}
                      cy={p.y}
                      rx={14}
                      ry={7}
                      transform={`rotate(${(-bodyAz * 180) / Math.PI}, ${p.x}, ${p.y})`}
                      fill="#f59e0b"
                      fillOpacity={0.35}
                      stroke={isSel ? "#ffffff" : "#fbbf24"}
                      strokeWidth={isSel ? 2 : 1.5}
                    />
                    {/* Head + Left/Right Ear markers */}
                    <circle cx={p.x} cy={p.y} r={6.5} fill="#f59e0b" stroke={isSel ? "#ffffff" : "#78350f"} strokeWidth={1.5} />
                    <line
                      x1={p.x}
                      y1={p.y}
                      x2={p.x + fwdX * 16}
                      y2={p.y + fwdY * 16}
                      stroke="#fef3c7"
                      strokeWidth={2.2}
                      strokeLinecap="round"
                    />
                    <text x={p.x} y={p.y + 22} textAnchor="middle" className="fill-amber-200 text-[10px] font-semibold pointer-events-none">
                      {mic.is_foh ? "FOH " : ""}{mic.name}{mic.locked ? " [L]" : ""}
                    </text>
                  </g>
                );
              }

              let polarPath = "";
            const lobeR = 26;
            for (let i = 0; i <= 36; i++) {
              const theta = (i / 36) * 2 * Math.PI;
              const r = polarRadius(mic.polar_pattern, theta) * lobeR;
              const worldAng = az + theta;
              const px = p.x + Math.sin(worldAng) * r;
              const py = p.y + Math.cos(worldAng) * r;
              polarPath += `${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)} `;
            }
            polarPath += "Z";

            return (
              <g
                key={mic.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelection({ kind: "microphone", id: mic.id });
                  if (!mic.locked) {
                    setDragState({ kind: "microphone", id: mic.id });
                  }
                }}
                className={mic.locked ? "cursor-not-allowed" : "cursor-move"}
              >
                {layers.directivityCones && (
                  <path
                    d={polarPath}
                    fill="#10b981"
                    fillOpacity={0.14}
                    stroke="#10b981"
                    strokeOpacity={0.55}
                    strokeWidth={1}
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={6.5}
                  fill="#10b981"
                  stroke={isSel ? "#ffffff" : "#064e3b"}
                  strokeWidth={isSel ? 2.5 : 1.5}
                />
                <text x={p.x} y={p.y + 18} textAnchor="middle" className="fill-emerald-200 text-[10px] font-medium pointer-events-none">
                  {mic.name}
                </text>
              </g>
            );
          })}

        {/* Distance & Time-of-Flight Measurement Line */}
        {measurePts.length > 0 && (
          <g pointerEvents="none">
            {measurePts.map((pt, i) => {
              const s = toSvg(pt.x, pt.z);
              return <circle key={i} cx={s.x} cy={s.y} r={4} fill="#fbbf24" />;
            })}
            {measurePts.length === 2 && (() => {
              const a = toSvg(measurePts[0].x, measurePts[0].z);
              const b = toSvg(measurePts[1].x, measurePts[1].z);
              const dist = Math.hypot(measurePts[1].x - measurePts[0].x, measurePts[1].z - measurePts[0].z);
              const dtMs = (dist / cSound) * 1000;
              return (
                <>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#fbbf24" strokeWidth={2} strokeDasharray="5 3" />
                  <rect x={(a.x + b.x) / 2 - 58} y={(a.y + b.y) / 2 - 14} width={116} height={22} rx={4} fill="#11141c" stroke="#fbbf24" />
                  <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 + 1} textAnchor="middle" className="fill-amber-300 text-[10px] font-mono">
                    {formatLength(dist, project.units)} ({dtMs.toFixed(1)} ms)
                  </text>
                </>
              );
            })()}
          </g>
        )}
      </svg>

      {/* Coordinate & Floor Plan HUD */}
      <div className="absolute bottom-2 left-2 bg-[#11141c]/90 border border-[#252c3d] rounded px-2.5 py-1 text-[10px] font-mono text-slate-300 flex items-center gap-3 pointer-events-none">
        <span>2D FLOOR PLAN</span>
        {hoverCoord && (
          <span className="text-sky-300">
            X={formatLength(hoverCoord.x, project.units)} Z={formatLength(hoverCoord.z, project.units)}
          </span>
        )}
        <span className="text-slate-500">Scroll: Zoom | Drag BG: Pan | Drag items: Move</span>
      </div>
    </div>
  );
};
