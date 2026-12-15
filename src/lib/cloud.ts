/**
 * Cloud save on Supabase, so the same pet can be cared for from several devices.
 *
 * Sign-in is a 6-digit code sent by email (no redirect link, which a desktop
 * window can't receive). The save itself is one row per user in `pet_saves`;
 * see supabase/migrations for the table and the `push_pet_save` function.
 */
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import type { PetState } from "@/game/types";

const URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** False when the build has no Supabase settings: the app then works offline only. */
export const cloudConfigured = !!URL && !!KEY;

let client: SupabaseClient | null = null;
function sb(): SupabaseClient {
  if (!cloudConfigured) throw new Error("Supabase is not configured");
  client ??= createClient(URL!, KEY!, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "mochi-pocket-auth" },
  });
  return client;
}

// ---------- this device's sync bookkeeping ----------

export interface SyncMeta {
  /** Random id so a device can tell its own writes from another device's. */
  deviceId: string;
  /** Account the revision below belongs to. */
  userId: string | null;
  /** Server revision this device's save is based on. 0 = never synced with `userId`. */
  revision: number;
}

const META_KEY = "mochi-pocket-sync";

export function loadMeta(): SyncMeta {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (raw) {
      const m = JSON.parse(raw) as Partial<SyncMeta>;
      if (typeof m.deviceId === "string") {
        return { deviceId: m.deviceId, userId: m.userId ?? null, revision: m.revision ?? 0 };
      }
    }
  } catch {
    /* fall through to a fresh meta */
  }
  const meta: SyncMeta = { deviceId: crypto.randomUUID(), userId: null, revision: 0 };
  saveMeta(meta);
  return meta;
}

export function saveMeta(meta: SyncMeta) {
  localStorage.setItem(META_KEY, JSON.stringify(meta));
}

// ---------- auth ----------

export async function currentUser(): Promise<{ id: string; email: string } | null> {
  if (!cloudConfigured) return null;
  const { data } = await sb().auth.getSession();
  const u = data.session?.user;
  return u ? { id: u.id, email: u.email ?? "" } : null;
}

export async function sendCode(email: string): Promise<void> {
  const { error } = await sb().auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
}

export async function verifyCode(email: string, code: string): Promise<{ id: string; email: string }> {
  const { data, error } = await sb().auth.verifyOtp({ email, token: code, type: "email" });
  if (error) throw error;
  const u = data.user;
  if (!u) throw new Error("로그인하지 못했어요");
  return { id: u.id, email: u.email ?? email };
}

export async function signOut(): Promise<void> {
  if (cloudConfigured) await sb().auth.signOut();
}

// ---------- save rows ----------

export interface RemoteSave {
  pet: PetState;
  lastTick: number;
  revision: number;
  deviceId: string;
}

interface Row {
  pet: PetState;
  last_tick: number;
  revision: number;
  device_id: string;
}

const fromRow = (r: Row): RemoteSave => ({
  pet: r.pet,
  lastTick: Number(r.last_tick),
  revision: r.revision,
  deviceId: r.device_id,
});

export async function fetchSave(): Promise<RemoteSave | null> {
  const { data, error } = await sb().from("pet_saves").select("pet,last_tick,revision,device_id").maybeSingle<Row>();
  if (error) throw error;
  return data ? fromRow(data) : null;
}

export type PushResult = { accepted: true; revision: number } | { accepted: false; current: RemoteSave };

export async function pushSave(pet: PetState, deviceId: string, baseRevision: number): Promise<PushResult> {
  const { data, error } = await sb().rpc("push_pet_save", {
    p_pet: pet,
    p_last_tick: pet.lastTick,
    p_device_id: deviceId,
    p_base_revision: baseRevision,
  });
  if (error) throw error;
  const r = data as { accepted: boolean } & Row;
  if (r.accepted) return { accepted: true, revision: r.revision };
  return { accepted: false, current: fromRow(r) };
}

/** Calls `onChange` whenever the user's save row is written (by any device). */
export function watchSave(userId: string, onChange: (save: RemoteSave) => void): () => void {
  const channel: RealtimeChannel = sb()
    .channel(`pet_saves:${userId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "pet_saves", filter: `user_id=eq.${userId}` },
      (payload) => {
        const row = payload.new as Partial<Row>;
        if (row && row.pet && typeof row.revision === "number") onChange(fromRow(row as Row));
      },
    )
    .subscribe();
  return () => {
    void sb().removeChannel(channel);
  };
}

// ---------- deciding whose pet to keep ----------

export type ConnectDecision = "upload" | "useRemote" | "useLocal";

/**
 * When a device connects (on sign-in or at app start), decide which copy wins.
 *
 * - No cloud save yet → upload this device's pet.
 * - First time this device syncs with this account → join the cloud pet
 *   (otherwise a freshly installed app's new egg would replace the real pet).
 * - Nobody else wrote since our last sync → our copy is the newest; upload it.
 * - Both changed (e.g. played offline here while another device synced) →
 *   the copy that was looked after more recently wins.
 */
export function decideOnConnect(args: {
  remote: RemoteSave | null;
  meta: SyncMeta;
  userId: string;
  /** `lastTick` of this device's save as it was read from disk, before catching up. */
  localLastTick: number;
}): ConnectDecision {
  const { remote, meta, userId, localLastTick } = args;
  if (!remote) return "upload";
  if (meta.userId !== userId || meta.revision === 0) return "useRemote";
  if (remote.revision <= meta.revision) return "useLocal";
  return remote.lastTick > localLastTick ? "useRemote" : "useLocal";
}
