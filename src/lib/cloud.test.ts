import { describe, expect, it } from "vitest";
import { newEgg } from "@/game/engine";
import { decideOnConnect, formatCode, type RemoteSave, type SyncMeta } from "./cloud";

const HOME = "household-1";
const remote = (revision: number, lastTick: number): RemoteSave => ({
  pet: newEgg(lastTick),
  lastTick,
  revision,
  deviceId: "other-device",
});
const meta = (revision: number, householdId: string | null = HOME): SyncMeta => ({
  deviceId: "this-device",
  householdId,
  revision,
});

describe("decideOnConnect", () => {
  it("uploads when the household has no cloud save yet", () => {
    expect(decideOnConnect({ remote: null, meta: meta(0), householdId: HOME, localLastTick: 1000 })).toBe("upload");
  });

  it("takes the shared pet right after joining with a code, even if this device's egg is newer", () => {
    expect(decideOnConnect({ remote: remote(7, 1000), meta: meta(0), householdId: HOME, localLastTick: 9000 })).toBe(
      "useRemote",
    );
  });

  it("treats a different household as a fresh join", () => {
    expect(
      decideOnConnect({ remote: remote(3, 1000), meta: meta(5, "household-2"), householdId: HOME, localLastTick: 9000 }),
    ).toBe("useRemote");
  });

  it("keeps the local pet when nobody else wrote since the last sync", () => {
    expect(decideOnConnect({ remote: remote(5, 1000), meta: meta(5), householdId: HOME, localLastTick: 2000 })).toBe(
      "useLocal",
    );
  });

  it("takes the cloud pet when another device synced after this one was closed", () => {
    expect(decideOnConnect({ remote: remote(8, 5000), meta: meta(5), householdId: HOME, localLastTick: 2000 })).toBe(
      "useRemote",
    );
  });

  it("keeps the local pet when it was played more recently than the cloud copy", () => {
    expect(decideOnConnect({ remote: remote(8, 5000), meta: meta(5), householdId: HOME, localLastTick: 7000 })).toBe(
      "useLocal",
    );
  });
});

describe("formatCode", () => {
  it("groups a code as ABCD-EFGH", () => {
    expect(formatCode("abcd2345")).toBe("ABCD-2345");
  });
  it("ignores spaces and dashes typed by the player", () => {
    expect(formatCode(" ab-cd 23-45 ")).toBe("ABCD-2345");
  });
  it("leaves a short partial code alone", () => {
    expect(formatCode("ab")).toBe("AB");
  });
});
