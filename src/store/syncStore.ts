import { create } from "zustand";
import type { PetState } from "@/game/types";
import {
  cloudConfigured,
  currentUser,
  decideOnConnect,
  fetchSave,
  loadMeta,
  pushSave,
  saveMeta,
  sendCode,
  signOut,
  verifyCode,
  watchSave,
  type RemoteSave,
} from "@/lib/cloud";
import { onPetSaved, useGame } from "./gameStore";

export type SyncStatus = "off" | "signedOut" | "connecting" | "syncing" | "synced" | "error";

interface SyncStore {
  status: SyncStatus;
  email: string | null;
  lastSyncedAt: number | null;
  error: string | null;
  panelOpen: boolean;
  /** Address the sign-in code was sent to, while waiting for the player to type it. */
  codeSentTo: string | null;
  busy: boolean;

  start(): Promise<void>;
  requestCode(email: string): Promise<void>;
  confirmCode(code: string): Promise<void>;
  cancelCode(): void;
  logout(): Promise<void>;
  syncNow(): Promise<void>;
  openPanel(): void;
  closePanel(): void;
}

const PUSH_DELAY = 1500;
const RETRY_EVERY = 60_000;

let meta = loadMeta();
let user: { id: string; email: string } | null = null;
let connected = false;
/** True when this device has changes the cloud hasn't accepted yet. */
let dirty = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushing: Promise<void> | null = null;
let stopWatching: (() => void) | null = null;
let started = false;

function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/fetch|network|Failed to/i.test(msg)) return "인터넷에 연결되지 않았어요";
  if (/rate limit|security purposes/i.test(msg)) return "잠시 후에 다시 시도해 주세요";
  if (/expired|invalid/i.test(msg)) return "코드가 맞지 않거나 만료됐어요";
  return msg;
}

export const useSync = create<SyncStore>((set, get) => {
  const remember = (revision: number) => {
    meta = { ...meta, userId: user?.id ?? null, revision };
    saveMeta(meta);
  };

  const takeRemote = (remote: RemoteSave, message?: string) => {
    remember(remote.revision);
    dirty = false;
    if (pushTimer) clearTimeout(pushTimer);
    useGame.getState().adoptPet(remote.pet, message);
    set({ status: "synced", lastSyncedAt: Date.now(), error: null });
  };

  const pushOnce = async () => {
    const pet: PetState = useGame.getState().pet;
    dirty = false;
    set({ status: "syncing" });
    try {
      const r = await pushSave(pet, meta.deviceId, meta.revision);
      if (r.accepted) {
        remember(r.revision);
        set({ status: "synced", lastSyncedAt: Date.now(), error: null });
      } else {
        // Another device saved first: its pet is the real one now.
        takeRemote(r.current, "다른 기기에서 돌본 모찌를 불러왔어요");
      }
    } catch (e) {
      dirty = true;
      set({ status: "error", error: friendly(e) });
      throw e;
    }
  };

  /** One push at a time; changes made while one is on the way go up right after it. */
  const push = async (): Promise<void> => {
    if (!user || !connected) return;
    if (pushing) return pushing;
    pushing = (async () => {
      try {
        do await pushOnce();
        while (dirty && user && connected);
      } catch {
        /* status already says what went wrong; the retry timer tries again */
      }
    })();
    try {
      await pushing;
    } finally {
      pushing = null;
    }
  };

  const schedulePush = () => {
    dirty = true;
    if (!user) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => void push(), PUSH_DELAY);
  };

  const onRemoteChange = (save: RemoteSave) => {
    if (save.revision <= meta.revision) return;
    if (save.deviceId === meta.deviceId) return remember(save.revision);
    takeRemote(save);
  };

  /** Agree with the cloud on whose pet to keep, then follow later changes live. */
  const connect = async (atStartup: boolean) => {
    if (!user) return;
    set({ status: "connecting", error: null });
    try {
      const remote = await fetchSave();
      const game = useGame.getState();
      const decision = decideOnConnect({
        remote,
        meta,
        userId: user.id,
        localLastTick: atStartup ? (game.diskLastTick ?? game.pet.lastTick) : game.pet.lastTick,
      });
      connected = true;
      stopWatching?.();
      stopWatching = watchSave(user.id, onRemoteChange);

      if (decision === "useRemote" && remote) {
        takeRemote(remote, atStartup ? undefined : "다른 기기의 모찌를 데려왔어요!");
      } else {
        // Our pet wins: write it on top of the revision we just saw.
        remember(remote?.revision ?? 0);
        dirty = true;
        await push();
      }
    } catch (e) {
      connected = false;
      set({ status: "error", error: friendly(e) });
    }
  };

  const disconnect = () => {
    stopWatching?.();
    stopWatching = null;
    connected = false;
    if (pushTimer) clearTimeout(pushTimer);
  };

  return {
    status: cloudConfigured ? "signedOut" : "off",
    email: null,
    lastSyncedAt: null,
    error: null,
    panelOpen: false,
    codeSentTo: null,
    busy: false,

    async start() {
      if (started || !cloudConfigured) return;
      started = true;
      onPetSaved(schedulePush);
      // Try again later after a failure (offline, server hiccup).
      setInterval(() => {
        if (!user) return;
        if (!connected) void connect(false);
        else if (dirty) void push();
      }, RETRY_EVERY);
      window.addEventListener("online", () => {
        if (user && !connected) void connect(false);
        else if (dirty) void push();
      });

      try {
        user = await currentUser();
      } catch {
        user = null;
      }
      if (!user) return set({ status: "signedOut" });
      set({ email: user.email });
      await connect(true);
    },

    async requestCode(email) {
      set({ busy: true, error: null });
      try {
        await sendCode(email.trim());
        set({ codeSentTo: email.trim() });
      } catch (e) {
        set({ error: friendly(e) });
      } finally {
        set({ busy: false });
      }
    },

    async confirmCode(code) {
      const email = get().codeSentTo;
      if (!email) return;
      set({ busy: true, error: null });
      try {
        user = await verifyCode(email, code.trim());
        set({ email: user.email, codeSentTo: null });
        await connect(false);
      } catch (e) {
        set({ error: friendly(e) });
      } finally {
        set({ busy: false });
      }
    },

    cancelCode() {
      set({ codeSentTo: null, error: null });
    },

    async logout() {
      set({ busy: true });
      disconnect();
      try {
        await signOut();
      } catch {
        /* the local session is gone either way */
      }
      user = null;
      meta = { ...meta, userId: null, revision: 0 };
      saveMeta(meta);
      set({ busy: false, status: "signedOut", email: null, lastSyncedAt: null, error: null });
    },

    async syncNow() {
      if (!user) return;
      if (!connected) return connect(false);
      dirty = true;
      await push();
    },

    openPanel() {
      set({ panelOpen: true, error: null });
    },
    closePanel() {
      set({ panelOpen: false, error: null });
    },
  };
});
