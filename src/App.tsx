import { useEffect } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "@/lib/backend";
import { SIZE_SCALE, useGame } from "@/store/gameStore";
import { useSync } from "@/store/syncStore";
import { Device } from "./components/Device";
import { SyncPanel } from "./components/SyncPanel";

const BASE_W = 300;
const BASE_H = 350;

export function App() {
  const size = useGame((s) => s.settings.size);
  const scale = SIZE_SCALE[size];
  const syncOpen = useSync((s) => s.panelOpen);

  // Game clock: one simulation step per second.
  useEffect(() => {
    const id = setInterval(() => useGame.getState().tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Keyboard: ←/1 = A, Enter/Space/2 = B, Esc/→/3 = C
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing an email or code in the sync sheet must not press the pet's buttons.
      if (useSync.getState().panelOpen) {
        if (e.key === "Escape") useSync.getState().closePanel();
        return;
      }
      const g = useGame.getState();
      if (["ArrowLeft", "1", "a"].includes(e.key)) g.pressA();
      else if (["Enter", " ", "2", "s"].includes(e.key)) g.pressB();
      else if (["Escape", "ArrowRight", "3", "d"].includes(e.key)) g.pressC();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tray menu → game
  useEffect(() => {
    if (!inTauri) return;
    const un = listen<string>("tray://action", (e) => {
      if (e.payload === "sync") useSync.getState().openPanel();
      else useGame.getState().trayAction(e.payload);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // Resize the native window to fit the chosen device size.
  useEffect(() => {
    if (!inTauri) return;
    void getCurrentWindow().setSize(new LogicalSize(Math.round(BASE_W * scale), Math.round(BASE_H * scale)));
  }, [scale]);

  const g = useGame.getState();
  return (
    <div className="stage" style={{ zoom: scale }}>
      <Device
        onPress={(k) => (k === "a" ? g.pressA() : k === "b" ? g.pressB() : g.pressC())}
        onDrag={() => {
          if (inTauri) void getCurrentWindow().startDragging();
        }}
      />
      {syncOpen && <SyncPanel />}
      {/* No tray in a plain browser tab, so offer the sheet from here. */}
      {!inTauri && !syncOpen && (
        <button type="button" className="sync-open" onClick={() => useSync.getState().openPanel()}>
          기기 연동
        </button>
      )}
    </div>
  );
}
