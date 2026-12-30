import { useEffect, ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Sidebar, Page } from "./Sidebar";
import { useFullscreen } from "../../hooks/useFullscreen";
import { RadialGlowBackground } from "../backgrounds/RadialGlowBackground";
import { sidebarEvents } from "../../lib/sidebarEvents";
import { useWorkspaceChoice, useWorkspaceFlag } from "../../lib/workspace";

interface AppShellProps {
  children: (page: Page) => ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const [activePage, setActivePage] = useWorkspaceChoice<Page>("page", "dashboard", ["dashboard", "trade-log", "analytics-v3", "settings"]);
  const [collapsed,  setCollapsed]  = useWorkspaceFlag("sidebarCollapsed", false);
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen();

  // Analytics V3's "collapse panels around chart" button mirrors its state
  // onto the sidebar too — see src/lib/sidebarEvents.ts.
  useEffect(() => sidebarEvents.subscribe((c) => setCollapsed(c)), []);

  return (
    <div
      className="tm-app-shell flex h-screen w-screen overflow-hidden"
      style={{ background: "var(--bg-base)", position: "relative" }}
    >
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((c) => !c)}
      />

      <main
        className="tm-app-main flex-1 overflow-hidden flex flex-col min-w-0"
        style={{ position: "relative", zIndex: 1 }}
      >
        {activePage !== "analytics-v3" && activePage !== "trade-log" && <RadialGlowBackground />}
        {children(activePage)}
      </main>

      {/* ── Fullscreen toggle — fixed top-right, icon-only ── */}
      <button
        onClick={toggleFullscreen}
        title={isFullscreen ? "Exit fullscreen (F11)" : "Enter fullscreen (F11)"}
        className="fixed z-50 flex items-center justify-center rounded-full transition-all"
        style={{
          top: 8,
          right: 8,
          width: 26,
          height: 26,
          background: "var(--bg-panel-alt)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-muted)",
          backdropFilter: "blur(6px)",
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLElement).style.background = "var(--bg-panel)";
          (e.currentTarget as HTMLElement).style.color      = "var(--text-secondary)";
          (e.currentTarget as HTMLElement).style.borderColor = "var(--border-medium)";
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLElement).style.background  = "var(--bg-panel-alt)";
          (e.currentTarget as HTMLElement).style.color       = "var(--text-muted)";
          (e.currentTarget as HTMLElement).style.borderColor = "var(--border-subtle)";
        }}
      >
        {isFullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
      </button>
    </div>
  );
}
