import React, { useEffect, useMemo, useRef } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { Grid, Line, OrbitControls, OrthographicCamera, PerspectiveCamera, TransformControls } from "@react-three/drei";
import * as THREE from "three";
import { useSonoraStore } from "../store/useSonoraStore";
import { register3DCapture } from "../utils/exportDesign";
import { spawnCatalogItem } from "./AssetLibrary";
import type { AssetCatalogItem } from "../data/catalog";

const CameraRig: React.FC = () => {
  const { cameraPreset, project } = useSonoraStore();
  const { camera, gl, scene } = useThree();
  const span = Math.max(project?.room.width ?? 8, project?.room.length ?? 10);

  useEffect(() => {
    register3DCapture(() => {
      gl.render(scene, camera);
      return gl.domElement.toDataURL("image/png");
    });
    return () => register3DCapture(null);
  }, [gl, scene, camera]);

  useEffect(() => {
    if (cameraPreset === "top") {
      camera.position.set(0, span * 1.45, 0.01);
      camera.lookAt(0, 0, 0);
    } else if (cameraPreset === "front") {
      camera.position.set(0, (project?.room.height ?? 3.5) * 0.55, span * 1.3);
      camera.lookAt(0, (project?.room.height ?? 3.5) * 0.45, 0);
    } else if (cameraPreset === "side") {
      camera.position.set(span * 1.3, (project?.room.height ?? 3.5) * 0.55, 0);
      camera.lookAt(0, (project?.room.height ?? 3.5) * 0.45, 0);
    } else {
      camera.position.set(span * 0.9, span * 0.72, span * 0.95);
      camera.lookAt(0, (project?.room.height ?? 3.5) * 0.35, 0);
    }
  }, [cameraPreset, camera, span, project?.room.height]);

  return null;
};

function splToRgb(val: number, minVal: number, maxVal: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (val - minVal) / Math.max(4, maxVal - minVal)));
  const c = new THREE.Color().setHSL((1 - t) * 0.63, 0.88, 0.5);
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
}

const SplHeatmapPlane: React.FC = () => {
  const { simulation, layers } = useSonoraStore();
  const spl = simulation?.spl_map;

  const texture = useMemo(() => {
    if (!spl || !spl.total_spl_grid.length) return null;
    const nz = spl.total_spl_grid.length;
    const nx = spl.total_spl_grid[0].length;
    const data = new Uint8Array(nx * nz * 4);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const [r, g, b] = splToRgb(spl.total_spl_grid[iz][ix], spl.min_spl_db, spl.max_spl_db);
        const idx = (iz * nx + ix) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 155;
      }
    }
    const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }, [spl]);

  if (!layers.splHeatmap || !spl || !texture) return null;

  const w = spl.x_max - spl.x_min;
  const d = spl.z_max - spl.z_min;
  const cx = (spl.x_min + spl.x_max) * 0.5;
  const cz = (spl.z_min + spl.z_max) * 0.5;

  return (
    <mesh position={[cx, spl.plane_height_m, cz]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[w, d]} />
      <meshBasicMaterial map={texture} transparent opacity={0.55} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
};

const RoomContent3D: React.FC = () => {
  const {
    project,
    materials,
    selection,
    setSelection,
    transformMode,
    mutateProject,
    layers,
    simulation,
  } = useSonoraStore();

  const orbitRef = useRef<any>(null);
  const selectedMeshRef = useRef<THREE.Object3D | null>(null);
  const matMap = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  const floorShape = useMemo(() => {
    const shape = new THREE.Shape();
    const pts = project?.room.polygon ?? [];
    if (pts.length >= 3) {
      shape.moveTo(pts[0].x, -pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        shape.lineTo(pts[i].x, -pts[i].y);
      }
      shape.closePath();
    }
    return shape;
  }, [project?.room.polygon]);

  if (!project) return null;

  const floorColor = matMap.get(project.room.floor_material_id)?.color_hex ?? "#334155";
  const ceilColor = matMap.get(project.room.ceiling_material_id)?.color_hex ?? "#475569";

  return (
    <>
      <ambientLight intensity={0.62} />
      <directionalLight position={[10, 18, 12]} intensity={0.95} castShadow />
      <directionalLight position={[-12, 10, -10]} intensity={0.45} />

      <OrbitControls ref={orbitRef} makeDefault enableDamping dampingFactor={0.08} />
      <CameraRig />

      {layers.grid && (
        <Grid
          position={[0, project.room.floor_elevation - 0.01, 0]}
          args={[60, 60]}
          cellSize={1}
          cellThickness={0.6}
          cellColor="#1e293b"
          sectionSize={5}
          sectionThickness={1}
          sectionColor="#334155"
          fadeDistance={45}
        />
      )}

      {/* Floor Polygon */}
      <mesh
        position={[0, project.room.floor_elevation, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onClick={(e) => {
          e.stopPropagation();
          setSelection({ kind: "floor" });
        }}
      >
        <shapeGeometry args={[floorShape]} />
        <meshStandardMaterial color={floorColor} roughness={0.8} metalness={0.05} side={THREE.DoubleSide} />
      </mesh>

      {/* Translucent Ceiling */}
      {layers.walls && (
        <mesh
          position={[0, project.room.floor_elevation + project.room.height, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          onClick={(e) => {
            e.stopPropagation();
            setSelection({ kind: "ceiling" });
          }}
        >
          <shapeGeometry args={[floorShape]} />
          <meshStandardMaterial
            color={ceilColor}
            transparent
            opacity={selection.kind === "ceiling" ? 0.35 : 0.14}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      )}

      {/* Walls */}
      {layers.walls &&
        project.room.walls.map((w) => {
          const dx = w.end.x - w.start.x;
          const dz = w.end.y - w.start.y;
          const len = Math.hypot(dx, dz);
          const midX = (w.start.x + w.end.x) * 0.5;
          const midZ = (w.start.y + w.end.y) * 0.5;
          const angle = Math.atan2(dz, dx);
          const isSel = selection.kind === "wall" && selection.id === w.id;
          const col = matMap.get(w.material_id)?.color_hex ?? "#64748b";
          return (
            <mesh
              key={w.id}
              position={[midX, project.room.floor_elevation + w.height * 0.5, midZ]}
              rotation={[0, -angle, 0]}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "wall", id: w.id });
              }}
            >
              <boxGeometry args={[len, w.height, w.thickness]} />
              <meshStandardMaterial
                color={isSel ? "#38bdf8" : col}
                transparent
                opacity={isSel ? 0.55 : 0.34}
                roughness={0.75}
              />
            </mesh>
          );
        })}

      {/* Architectural & Furniture Objects */}
      {layers.furniture &&
        project.objects.map((obj) => {
          const isSel = selection.kind === "object" && selection.id === obj.id;
          const col = matMap.get(obj.material_id)?.color_hex ?? "#64748b";
          return (
            <group
              key={obj.id}
              ref={isSel ? (selectedMeshRef as any) : undefined}
              position={[obj.position.x, obj.position.y, obj.position.z]}
              rotation={[
                (obj.rotation_deg.x * Math.PI) / 180,
                (obj.rotation_deg.y * Math.PI) / 180,
                (obj.rotation_deg.z * Math.PI) / 180,
              ]}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "object", id: obj.id });
              }}
            >
              <mesh>
                <boxGeometry args={[obj.dimensions.x, obj.dimensions.y, obj.dimensions.z]} />
                <meshStandardMaterial
                  color={col}
                  roughness={0.7}
                  emissive={isSel ? "#0284c7" : "#000000"}
                  emissiveIntensity={isSel ? 0.35 : 0}
                />
              </mesh>
            </group>
          );
        })}

      {/* Speakers & Directivity Cones */}
      {layers.equipment &&
        project.speakers.map((spk) => {
          const isSel = selection.kind === "speaker" && selection.id === spk.id;
          const azRad = (spk.azimuth_deg * Math.PI) / 180;
          const elRad = (spk.elevation_deg * Math.PI) / 180;
          const coneLen = 2.6;
          const coneRadius = Math.min(2.4, Math.tan(((spk.coverage_h_deg * 0.5) * Math.PI) / 180) * coneLen);

          return (
            <group
              key={spk.id}
              ref={isSel ? (selectedMeshRef as any) : undefined}
              position={[spk.position.x, spk.position.y, spk.position.z]}
              rotation={[0, azRad, 0]}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "speaker", id: spk.id });
              }}
            >
              <group rotation={[-elRad, 0, 0]}>
                <mesh>
                  <boxGeometry
                    args={
                      spk.speaker_type === "subwoofer"
                        ? [0.65, 0.65, 0.65]
                        : spk.speaker_type === "line_array"
                        ? [0.8, 0.45, 0.45]
                        : [0.38, 0.58, 0.36]
                    }
                  />
                  <meshStandardMaterial
                    color={spk.speaker_type === "subwoofer" ? "#f59e0b" : "#0ea5e9"}
                    emissive={isSel ? "#38bdf8" : "#000000"}
                    emissiveIntensity={isSel ? 0.45 : 0}
                  />
                </mesh>
                {layers.directivityCones && spk.enabled && spk.coverage_h_deg < 300 && (
                  <mesh position={[0, 0, coneLen * 0.5]} rotation={[-Math.PI / 2, 0, 0]}>
                    <coneGeometry args={[coneRadius, coneLen, 20, 1, true]} />
                    <meshBasicMaterial
                      color="#38bdf8"
                      transparent
                      opacity={0.14}
                      side={THREE.DoubleSide}
                      depthWrite={false}
                    />
                  </mesh>
                )}
              </group>
            </group>
          );
        })}

      {/* Microphones & Human Listener 3D Avatars */}
      {layers.equipment &&
        project.microphones
          .filter((mic) => mic.visible !== false)
          .map((mic) => {
            const isSel = selection.kind === "microphone" && selection.id === mic.id;
            const isHuman = mic.receiver_mode === "human_listener";
            const azRad = (mic.azimuth_deg * Math.PI) / 180;
            const headOffsetRad = ((mic.head_azimuth_offset_deg ?? 0) * Math.PI) / 180;

            if (isHuman) {
              const earH = Math.max(0.8, mic.position.y);
              const torsoH = Math.max(0.5, earH - 0.25);
              return (
                <group
                  key={mic.id}
                  ref={isSel ? (selectedMeshRef as any) : undefined}
                  position={[mic.position.x, earH, mic.position.z]}
                  rotation={[0, azRad, 0]}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelection({ kind: "microphone", id: mic.id });
                  }}
                >
                  {/* Torso / Body standing on floor */}
                  <mesh position={[0, -torsoH * 0.5 - 0.12, 0]}>
                    <cylinderGeometry args={[0.16, 0.21, torsoH, 14]} />
                    <meshStandardMaterial
                      color="#d97706"
                      emissive={isSel ? "#f59e0b" : "#000000"}
                      emissiveIntensity={isSel ? 0.35 : 0}
                    />
                  </mesh>
                  {/* Shoulders */}
                  <mesh position={[0, -0.22, 0]}>
                    <boxGeometry args={[0.46, 0.14, 0.22]} />
                    <meshStandardMaterial color="#b45309" />
                  </mesh>
                  {/* Head + Left/Right Ear Capsules + Forward Visor */}
                  <group rotation={[0, headOffsetRad, 0]}>
                    <mesh>
                      <sphereGeometry args={[0.11, 16, 16]} />
                      <meshStandardMaterial
                        color="#fbbf24"
                        emissive={isSel ? "#fde68a" : "#000000"}
                        emissiveIntensity={isSel ? 0.45 : 0}
                      />
                    </mesh>
                    {/* Left & Right Ear Indicators */}
                    <mesh position={[-0.105, 0, 0]}>
                      <sphereGeometry args={[0.032, 10, 10]} />
                      <meshStandardMaterial color="#38bdf8" />
                    </mesh>
                    <mesh position={[0.105, 0, 0]}>
                      <sphereGeometry args={[0.032, 10, 10]} />
                      <meshStandardMaterial color="#f43f5e" />
                    </mesh>
                    {/* Forward Gaze / Nose Cone */}
                    <mesh position={[0, 0, 0.14]} rotation={[Math.PI / 2, 0, 0]}>
                      <coneGeometry args={[0.045, 0.12, 10]} />
                      <meshStandardMaterial color="#fef3c7" />
                    </mesh>
                  </group>
                </group>
              );
            }

            return (
              <group
              key={mic.id}
              ref={isSel ? (selectedMeshRef as any) : undefined}
              position={[mic.position.x, mic.position.y, mic.position.z]}
              rotation={[0, azRad, 0]}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "microphone", id: mic.id });
              }}
            >
              <mesh>
                <sphereGeometry args={[0.14, 16, 16]} />
                <meshStandardMaterial
                  color="#10b981"
                  emissive={isSel ? "#34d399" : "#000000"}
                  emissiveIntensity={isSel ? 0.5 : 0}
                />
              </mesh>
              <mesh position={[0, 0, 0.22]} rotation={[Math.PI / 2, 0, 0]}>
                <cylinderGeometry args={[0.04, 0.04, 0.25, 10]} />
                <meshStandardMaterial color="#6ee7b7" />
              </mesh>
              {layers.directivityCones && (
                <mesh position={[0, 0, mic.polar_pattern === "omni" ? 0 : 0.35]}>
                  <sphereGeometry args={[0.45, 14, 14]} />
                  <meshBasicMaterial color="#10b981" transparent opacity={0.12} wireframe />
                </mesh>
              )}
            </group>
          );
        })}

      {/* 3D Transform Controls for active speaker/mic/object */}
      {(selection.kind === "speaker" || selection.kind === "microphone" || selection.kind === "object") &&
        selectedMeshRef.current && (
          <TransformControls
            object={selectedMeshRef.current}
            mode={transformMode}
            onMouseDown={() => {
              if (orbitRef.current) orbitRef.current.enabled = false;
            }}
            onMouseUp={() => {
              if (orbitRef.current) orbitRef.current.enabled = true;
              const obj3d = selectedMeshRef.current;
              if (!obj3d) return;
              mutateProject((p) => {
                if (selection.kind === "speaker") {
                  const s = p.speakers.find((x) => x.id === selection.id);
                  if (s) {
                    s.position = {
                      x: Number(obj3d.position.x.toFixed(2)),
                      y: Math.max(0.1, Number(obj3d.position.y.toFixed(2))),
                      z: Number(obj3d.position.z.toFixed(2)),
                    };
                    s.azimuth_deg = Number(((obj3d.rotation.y * 180) / Math.PI).toFixed(1));
                  }
                } else if (selection.kind === "microphone") {
                  const m = p.microphones.find((x) => x.id === selection.id);
                  if (m) {
                    m.position = {
                      x: Number(obj3d.position.x.toFixed(2)),
                      y: Math.max(0.1, Number(obj3d.position.y.toFixed(2))),
                      z: Number(obj3d.position.z.toFixed(2)),
                    };
                    m.azimuth_deg = Number(((obj3d.rotation.y * 180) / Math.PI).toFixed(1));
                  }
                } else if (selection.kind === "object") {
                  const o = p.objects.find((x) => x.id === selection.id);
                  if (o) {
                    o.position = {
                      x: Number(obj3d.position.x.toFixed(2)),
                      y: Number(obj3d.position.y.toFixed(2)),
                      z: Number(obj3d.position.z.toFixed(2)),
                    };
                    o.rotation_deg = {
                      x: Number(((obj3d.rotation.x * 180) / Math.PI).toFixed(1)),
                      y: Number(((obj3d.rotation.y * 180) / Math.PI).toFixed(1)),
                      z: Number(((obj3d.rotation.z * 180) / Math.PI).toFixed(1)),
                    };
                    if (transformMode === "scale") {
                      o.dimensions = {
                        x: Math.max(0.1, Number((o.dimensions.x * obj3d.scale.x).toFixed(2))),
                        y: Math.max(0.05, Number((o.dimensions.y * obj3d.scale.y).toFixed(2))),
                        z: Math.max(0.1, Number((o.dimensions.z * obj3d.scale.z).toFixed(2))),
                      };
                      obj3d.scale.set(1, 1, 1);
                    }
                  }
                }
              });
            }}
          />
        )}

      {/* 3D Acoustic Reflection Rays */}
      {layers.rays &&
        simulation?.reflections.paths.slice(0, 18).map((rp) => {
          const pts = rp.points.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
          const color =
            rp.order === 0 ? "#38bdf8" : rp.category === "discrete_echo" ? "#f43f5e" : "#f59e0b";
          return (
            <Line
              key={rp.id}
              points={pts}
              color={color}
              lineWidth={rp.order === 0 ? 2.4 : 1.2}
              transparent
              opacity={rp.order === 0 ? 0.95 : 0.6}
            />
          );
        })}

      {/* Horizontal SPL Heatmap Plane */}
      <SplHeatmapPlane />

      {/* 3D Room Mode Standing-Wave Pressure Lattice */}
      {layers.roomModes &&
        simulation?.modes.lattice_3d.map((pt, i) => {
          const mag = Math.abs(pt.pressure);
          if (mag < 0.15) return null;
          return (
            <mesh key={`mode_${i}`} position={[pt.x, pt.y, pt.z]}>
              <sphereGeometry args={[0.08 + mag * 0.18, 10, 10]} />
              <meshBasicMaterial
                color={pt.pressure >= 0 ? "#ef4444" : "#3b82f6"}
                transparent
                opacity={0.45 * mag}
              />
            </mesh>
          );
        })}
    </>
  );
};

export const Room3DScene: React.FC = () => {
  const { cameraPreset, project } = useSonoraStore();
  const isOrtho = cameraPreset === "ortho";

  return (
    <div
      className="relative w-full h-full bg-[#090b10]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const raw = e.dataTransfer.getData("application/sonora-asset");
        if (!raw) return;
        spawnCatalogItem(JSON.parse(raw) as AssetCatalogItem, { x: 0, z: 0 });
      }}
    >
      <Canvas shadows dpr={[1, 2]} gl={{ preserveDrawingBuffer: true, antialias: true }}>
        <color attach="background" args={["#090b10"]} />
        {isOrtho ? (
          <OrthographicCamera makeDefault position={[10, 10, 10]} zoom={36} near={0.1} far={200} />
        ) : (
          <PerspectiveCamera makeDefault position={[9, 7, 10]} fov={46} near={0.1} far={300} />
        )}
        <RoomContent3D />
      </Canvas>

      <div className="absolute bottom-2 left-2 bg-[#11141c]/90 border border-[#252c3d] rounded px-2.5 py-1 text-[10px] font-mono text-slate-300 flex items-center gap-3 pointer-events-none">
        <span>3D VIEWPORT ({isOrtho ? "ORTHO" : "PERSP"})</span>
        {project && (
          <span className="text-slate-400">
            {project.room.width}×{project.room.length}×{project.room.height}m ({project.room.shape})
          </span>
        )}
        <span className="text-slate-500">Orbit: LMB | Pan: RMB | Zoom: Wheel</span>
      </div>
    </div>
  );
};
