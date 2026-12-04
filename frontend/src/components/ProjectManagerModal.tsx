import React, { useEffect, useState } from "react";
import { Copy, FolderOpen, History, Plus, Trash2, Upload, X } from "lucide-react";
import { sonoraApi } from "../api/client";
import { useSonoraStore } from "../store/useSonoraStore";
import type { ProjectDocument } from "../types/sonora";

export const ProjectManagerModal: React.FC = () => {
  const {
    showProjectModal,
    setModal,
    projectsList,
    presets,
    project,
    loadProject,
    loadPreset,
    refreshProjectsList,
    setProject,
    comparisons,
    addLog,
  } = useSonoraStore();

  const [tab, setTab] = useState<"projects" | "templates" | "history" | "compare">("projects");
  const [revisions, setRevisions] = useState<Array<{ id: number; note: string; created_at: string }>>([]);

  useEffect(() => {
    if (!showProjectModal) return;
    void refreshProjectsList();
    if (project?.id) {
      void sonoraApi.listRevisions(project.id).then((r) => setRevisions(r.revisions)).catch(() => {});
    }
  }, [showProjectModal, project?.id, refreshProjectsList]);

  if (!showProjectModal) return null;

  const handleDuplicate = async (id: string) => {
    await sonoraApi.duplicateProject(id);
    await refreshProjectsList();
    addLog("info", "Duplicated project.");
  };

  const handleDelete = async (id: string) => {
    await sonoraApi.deleteProject(id);
    await refreshProjectsList();
    addLog("info", "Deleted project.");
  };

  const handleImportJson = async (file: File) => {
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt) as ProjectDocument;
      setProject(parsed, false);
      setModal("project", false);
      addLog("info", `Imported project "${parsed.name}".`);
    } catch (e) {
      addLog("error", `Import failed: ${(e as Error).message}`);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl h-[560px] bg-[#12151c] border border-[#2a3142] rounded-lg shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-slate-100">Project &amp; Template Manager</span>
            <div className="flex gap-1 text-xs">
              {(
                [
                  ["projects", "Saved Projects"],
                  ["templates", `Room Templates (${presets.length})`],
                  ["history", "Revision History"],
                  ["compare", `Comparisons (${comparisons.length})`],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  onClick={() => setTab(id)}
                  className={`px-2.5 py-1 rounded ${
                    tab === id ? "bg-sky-600/25 text-sky-200 border border-sky-500/40" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          <button onClick={() => setModal("project", false)} className="text-slate-400 hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {tab === "projects" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">Stored locally in SQLite database</span>
                <label className="px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-[#222838] border border-[#283042] text-xs text-slate-200 cursor-pointer flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-sky-400" />
                  <span>Import .sonora.json</span>
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportJson(f);
                    }}
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {projectsList.map((p) => (
                  <div
                    key={p.id}
                    className={`p-3 rounded border flex items-center justify-between ${
                      p.id === project?.id
                        ? "bg-[#1a2232] border-sky-500/50"
                        : "bg-[#161a24] border-[#252c3d]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate">{p.name}</div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {p.preset_id ?? "custom"} | {new Date(p.updated_at).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => {
                          void loadProject(p.id);
                          setModal("project", false);
                        }}
                        className="px-2 py-1 rounded bg-sky-600/20 hover:bg-sky-600/35 text-sky-200 text-xs flex items-center gap-1"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>Open</span>
                      </button>
                      <button
                        onClick={() => void handleDuplicate(p.id)}
                        className="p-1.5 rounded hover:bg-[#242b3b] text-slate-300"
                        title="Duplicate"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => void handleDelete(p.id)}
                        className="p-1.5 rounded hover:bg-rose-500/20 text-rose-400"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "templates" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {presets.map((pr) => (
                <button
                  key={pr.id}
                  onClick={() => {
                    void loadPreset(pr.id);
                    setModal("project", false);
                  }}
                  className="text-left p-3 rounded bg-[#161a24] hover:bg-[#1d2434] border border-[#252c3d] hover:border-sky-500/50 transition-colors"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-semibold text-sky-300">{pr.name}</span>
                    <Plus className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="text-[11px] text-slate-400 leading-snug">{pr.summary}</div>
                </button>
              ))}
            </div>
          )}

          {tab === "history" && (
            <div className="space-y-2">
              {revisions.length === 0 ? (
                <div className="text-xs text-slate-500">Save the project to record revision snapshots.</div>
              ) : (
                revisions.map((rev) => (
                  <div
                    key={rev.id}
                    className="flex items-center justify-between p-2.5 rounded bg-[#161a24] border border-[#252c3d] text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <History className="w-3.5 h-3.5 text-sky-400" />
                      <span className="text-slate-200">{rev.note}</span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {new Date(rev.created_at).toLocaleString()}
                      </span>
                    </div>
                    <button
                      onClick={async () => {
                        if (!project) return;
                        const restored = await sonoraApi.restoreRevision(project.id, rev.id);
                        setProject(restored, false);
                        setModal("project", false);
                        addLog("info", `Restored project revision #${rev.id}.`);
                      }}
                      className="px-2.5 py-1 rounded bg-sky-600/20 hover:bg-sky-600/35 text-sky-200"
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "compare" && (
            <div className="space-y-3">
              {comparisons.length === 0 ? (
                <div className="text-xs text-slate-400">
                  Use the Camera Snapshot button in the top bar to capture room configurations before &amp; after treatment, then compare them here.
                </div>
              ) : (
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#252c3d] text-slate-400">
                      <th className="py-2">Snapshot</th>
                      <th className="py-2 font-mono">Volume</th>
                      <th className="py-2 font-mono">Eyring RT60 (Mid)</th>
                      <th className="py-2 font-mono">125 Hz RT60</th>
                      <th className="py-2 font-mono">SPL Span</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparisons.map((c) => (
                      <tr key={c.id} className="border-b border-[#1d2230] font-mono">
                        <td className="py-2 font-sans text-slate-200">{c.label}</td>
                        <td className="py-2">{c.volume_m3} m³</td>
                        <td className="py-2 text-sky-300">{c.rt60_mid_s} s</td>
                        <td className="py-2 text-amber-300">{c.rt60_125_s} s</td>
                        <td className="py-2">{c.spl_span_db} dB</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
