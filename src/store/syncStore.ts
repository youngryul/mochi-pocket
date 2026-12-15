import { create } from "zustand";
import type { PetState } from "@/game/types";
import {
  cloudConfigured,
  createLinkCode,
  currentHousehold,
  decideOnConnect,
  ensureHousehold,
  ensureSession,
  fetchSave,
  hasSession,
  joinWithCode,
  leaveHousehold,
  loadMeta,
  memberCount,
  pushSave,
  saveMeta,
  watchSave,
  type RemoteSave,
} from "@/lib/cloud";
import { onPetSaved, useGame } from "./gameStore";

export type SyncStatus = "off" | "unlinked" | "connecting" | "syncing" | "synced" | "error";

interface SyncStore {
  status: SyncStatus;
  /** True once this device shares its pet with a household (even while offline). */
  linked: boolean;
  /** How many devices share the pet, when known. */
  members: number | null;
  lastSyncedAt: number | null;
  /** The link code made on this device, while it is valid. */
  code: { text: string; expiresAt: number } | null;
  error: string | null;
  panelOpen: boolean;
  busy: boolean;

  start(): Promise<void>;
  makeCode(): Promise<void>;
  join(code: string): Promise<boolean>;
  unlink(): Promise<void>;
  syncNow(): Promise<void>;
  openPanel(): void;
  closePanel(): void;
}

const PUSH_DELAY = 1500;
const RETRY_EVERY = 60_000;

let meta = loadMeta();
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
  if (/invalid link code/i.test(msg)) return "코드가 맞지 않거나 만료됐어요";
  if (/anonymous sign-ins are disabled/i.test(msg)) return "Supabase에서 익명 로그인(Anonymous sign-ins)을 켜 주세요";
  if (/rate limit/i.test(msg)) return "잠시 후에 다시 시도해 주세요";
  return msg;
}

export const useSync = create<SyncStore>((set, get) => {
  const remember = (patch: Partial<typeof meta>) => {
    meta = { ...meta, ...patch };
    saveMeta(meta);
  };

  const takeRemote = (remote: RemoteSave, message?: string) => {
    remember({ revision: remote.revision });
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
        remember({ revision: r.revision });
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
    if (!meta.householdId || !connected) return;
    if (pushing) return pushing;
    pushing = (async () => {
      try {
        do await pushOnce();
        while (dirty && connected);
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
    if (!meta.householdId) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => void push(), PUSH_DELAY);
  };

  const onRemoteChange = (save: RemoteSave) => {
    if (save.revision <= meta.revision) return;
    if (save.deviceId === meta.deviceId) return remember({ revision: save.revision });
    takeRemote(save);
  };

  const disconnect = () => {
    stopWatching?.();
    stopWatching = null;
    connected = false;
    if (pushTimer) clearTimeout(pushTimer);
  };

  /** Forget the link on this device; its pet stays as it is. */
  const forgetLink = (error: string | null = null) => {
    disconnect();
    remember({ householdId: null, revision: 0 });
    set({ status: "unlinked", linked: false, members: null, code: null, lastSyncedAt: null, error });
  };

  const refreshMembers = async () => {
    if (!meta.householdId) return;
    try {
      set({ members: await memberCount(meta.householdId) });
    } catch {
      /* only a nicety */
    }
  };

  /** Agree with the cloud on whose pet to keep, then follow later changes live. */
  const connect = async (atStartup: boolean, joinMessage?: string) => {
    if (!meta.householdId) return;
    set({ status: "connecting", error: null });
    try {
      if (!(await hasSession())) return forgetLink("이 기기의 연동 정보가 사라졌어요. 다시 연결해 주세요");
      const household = await currentHousehold();
      if (!household) return forgetLink("다른 기기와의 연동이 끊겼어요");
      if (household !== meta.householdId) remember({ householdId: household, revision: 0 });

      const remote = await fetchSave(household);
      const game = useGame.getState();
      const decision = decideOnConnect({
        remote,
        meta,
        householdId: household,
        localLastTick: atStartup ? (game.diskLastTick ?? game.pet.lastTick) : game.pet.lastTick,
      });
      connected = true;
      stopWatching?.();
      stopWatching = watchSave(household, onRemoteChange);

      if (decision === "useRemote" && remote) {
        takeRemote(remote, joinMessage);
      } else {
        // Our pet wins: write it on top of the revision we just saw.
        remember({ revision: remote?.revision ?? 0 });
        dirty = true;
        await push();
      }
      void refreshMembers();
    } catch (e) {
      connected = false;
      set({ status: "error", error: friendly(e) });
    }
  };

  return {
    status: cloudConfigured ? "unlinked" : "off",
    linked: !!meta.householdId,
    members: null,
    lastSyncedAt: null,
    code: null,
    error: null,
    panelOpen: false,
    busy: false,

    async start() {
      if (started || !cloudConfigured) return;
      started = true;
      onPetSaved(schedulePush);
      // Try again later after a failure (offline, server hiccup).
      setInterval(() => {
        if (!meta.householdId) return;
        if (!connected) void connect(false);
        else if (dirty) void push();
      }, RETRY_EVERY);
      window.addEventListener("online", () => {
        if (!meta.householdId) return;
        if (!connected) void connect(false);
        else if (dirty) void push();
      });

      if (!meta.householdId) return set({ status: "unlinked", linked: false });
      set({ linked: true });
      await connect(true);
    },

    async makeCode() {
      set({ busy: true, error: null });
      try {
        await ensureSession();
        if (!meta.householdId || !connected) {
          // Sharing starts with this device's pet: put it in the cloud before handing out a code.
          const household = await ensureHousehold();
          if (household !== meta.householdId) remember({ householdId: household, revision: 0 });
          set({ linked: true });
          await connect(false);
          if (!connected) return;
        }
        const { code, expiresAt } = await createLinkCode();
        set({ code: { text: code, expiresAt } });
      } catch (e) {
        set({ error: friendly(e) });
      } finally {
        set({ busy: false });
      }
    },

    async join(code) {
      if (meta.householdId) {
        set({ error: "먼저 연동을 해제해 주세요" });
        return false;
      }
      set({ busy: true, error: null });
      try {
        await ensureSession();
        const household = await joinWithCode(code);
        remember({ householdId: household, revision: 0 });
        set({ linked: true, code: null });
        await connect(false, "다른 기기의 모찌를 데려왔어요!");
        return true;
      } catch (e) {
        set({ error: friendly(e) });
        return false;
      } finally {
        set({ busy: false });
      }
    },

    async unlink() {
      set({ busy: true, error: null });
      try {
        await leaveHousehold();
        forgetLink();
      } catch (e) {
        set({ error: friendly(e) });
      } finally {
        set({ busy: false });
      }
    },

    async syncNow() {
      if (!meta.householdId) return;
      if (!connected) return connect(false);
      dirty = true;
      await push();
      void refreshMembers();
    },

    openPanel() {
      set({ panelOpen: true, error: null });
      if (get().linked) void refreshMembers();
    },
    closePanel() {
      set({ panelOpen: false, error: null });
    },
  };
});
