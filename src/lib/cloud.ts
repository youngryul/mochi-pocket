/**
 * Cloud save on Supabase, so the same pet can be cared for from several devices.
 *
 * No email or password: each device signs in anonymously, and devices are tied
 * together with a short one-time link code. Devices sharing a pet form a
 * "household" that owns one save row; see supabase/migrations.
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
  /** Household this device shares its pet with; null = not linked. */
  householdId: string | null;
  /** Server revision this device's save is based on. 0 = never synced with `householdId`. */
  revision: number;
}

const META_KEY = "mochi-pocket-link";

export function loadMeta(): SyncMeta {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (raw) {
      const m = JSON.parse(raw) as Partial<SyncMeta>;
      if (typeof m.deviceId === "string") {
        return { deviceId: m.deviceId, householdId: m.householdId ?? null, revision: m.revision ?? 0 };
      }
    }
  } catch {
    /* fall through to a fresh meta */
  }
  const meta: SyncMeta = { deviceId: crypto.randomUUID(), householdId: null, revision: 0 };
  saveMeta(meta);
  return meta;
}

export function saveMeta(meta: SyncMeta) {
  localStorage.setItem(META_KEY, JSON.stringify(meta));
}

// ---------- device account ----------

export async function hasSession(): Promise<boolean> {
  if (!cloudConfigured) return false;
  const { data } = await sb().auth.getSession();
  return !!data.session;
}

/** Signs this device in anonymously the first time it is needed; the session is kept across launches. */
export async function ensureSession(): Promise<void> {
  if (await hasSession()) return;
  const { error } = await sb().auth.signInAnonymously();
  if (error) throw error;
}

// ---------- households and link codes ----------

/** The household this device's account is in, as the server sees it. */
export async function currentHousehold(): Promise<string | null> {
  const { data: u } = await sb().auth.getUser();
  if (!u.user) return null;
  const { data, error } = await sb()
    .from("household_members")
    .select("household_id")
    .eq("user_id", u.user.id)
    .maybeSingle<{ household_id: string }>();
  if (error) throw error;
  return data?.household_id ?? null;
}

export async function ensureHousehold(): Promise<string> {
  const { data, error } = await sb().rpc("ensure_household");
  if (error) throw error;
  return data as string;
}

export async function createLinkCode(): Promise<{ code: string; expiresAt: number }> {
  const { data, error } = await sb().rpc("create_link_code");
  if (error) throw error;
  const r = data as { code: string; expires_at: string };
  return { code: r.code, expiresAt: Date.parse(r.expires_at) };
}

export async function joinWithCode(code: string): Promise<string> {
  const { data, error } = await sb().rpc("join_with_code", { p_code: code });
  if (error) throw error;
  return data as string;
}

export async function leaveHousehold(): Promise<void> {
  const { error } = await sb().rpc("leave_household");
  if (error) throw error;
}

export async function memberCount(householdId: string): Promise<number> {
  const { count, error } = await sb()
    .from("household_members")
    .select("user_id", { count: "exact", head: true })
    .eq("household_id", householdId);
  if (error) throw error;
  return count ?? 0;
}

/** Shows a code as ABCD-EFGH; typing it back with or without the dash both work. */
export function formatCode(code: string): string {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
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

export async function fetchSave(householdId: string): Promise<RemoteSave | null> {
  const { data, error } = await sb()
    .from("pet_saves")
    .select("pet,last_tick,revision,device_id")
    .eq("household_id", householdId)
    .maybeSingle<Row>();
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

/** Calls `onChange` whenever the household's save row is written (by any device). */
export function watchSave(householdId: string, onChange: (save: RemoteSave) => void): () => void {
  const channel: RealtimeChannel = sb()
    .channel(`pet_saves:${householdId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "pet_saves", filter: `household_id=eq.${householdId}` },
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
 * When a device connects (on linking or at app start), decide which copy wins.
 *
 * - No cloud save yet → upload this device's pet.
 * - First sync with this household (just joined with a code) → take the shared pet.
 * - Nobody else wrote since our last sync → our copy is the newest; upload it.
 * - Both changed (e.g. played offline here while another device synced) →
 *   the copy that was looked after more recently wins.
 */
export function decideOnConnect(args: {
  remote: RemoteSave | null;
  meta: SyncMeta;
  householdId: string;
  /** `lastTick` of this device's save as it was read from disk, before catching up. */
  localLastTick: number;
}): ConnectDecision {
  const { remote, meta, householdId, localLastTick } = args;
  if (!remote) return "upload";
  if (meta.householdId !== householdId || meta.revision === 0) return "useRemote";
  if (remote.revision <= meta.revision) return "useLocal";
  return remote.lastTick > localLastTick ? "useRemote" : "useLocal";
}
