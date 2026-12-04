import React, { useEffect } from "react";
import { AnalysisLab } from "./components/AnalysisLab";
import { AssetLibrary } from "./components/AssetLibrary";
import { ConfigModals } from "./components/ConfigModals";
import { ProjectManagerModal } from "./components/ProjectManagerModal";
import { PropertiesInspector } from "./components/PropertiesInspector";
import { RoomGeneratorModal } from "./components/RoomGeneratorModal";
import { RoomTestingModal } from "./components/RoomTestingModal";
import { TopNav } from "./components/TopNav";
import { ViewportWorkspace } from "./components/ViewportWorkspace";
import { useSonoraStore } from "./store/useSonoraStore";

class SonoraErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen bg-[#0b0d11] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg bg-[#141821] border border-rose-500/40 rounded-lg p-5 space-y-3">
            <div className="text-sm font-semibold text-rose-300">SONORA Workspace Recovery</div>
            <div className="text-xs font-mono text-slate-300 break-words">
              {this.state.error.message}
            </div>
            <button
              onClick={() => this.setState({ error: null })}
              className="px-3 py-1.5 rounded bg-sky-600/30 border border-sky-500/50 text-xs text-sky-100"
            >
              Retry Render
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const { initializeApp, project, isDirty, saveProject } = useSonoraStore();

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  // Periodic autosave every 45s when dirty
  useEffect(() => {
    const id = setInterval(() => {
      if (project && isDirty) {
        void saveProject("Autosave");
      }
    }, 45000);
    return () => clearInterval(id);
  }, [project, isDirty, saveProject]);

  return (
    <SonoraErrorBoundary>
      <div className="h-screen w-screen bg-[#0b0d11] text-slate-100 flex flex-col overflow-hidden">
        <TopNav />

        {!project ? (
          <div className="flex-1 flex items-center justify-center text-xs font-mono text-slate-400">
            Initializing SONORA Acoustic Studio &amp; loading project...
          </div>
        ) : (
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <AssetLibrary />
            <ViewportWorkspace />
            <PropertiesInspector />
          </div>
        )}

        <AnalysisLab />

        <ProjectManagerModal />
        <RoomTestingModal />
        <RoomGeneratorModal />
        <ConfigModals />
      </div>
    </SonoraErrorBoundary>
  );
}

export default App;
