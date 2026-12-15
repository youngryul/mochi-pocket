import { describe, expect, it } from "vitest";
import { newEgg } from "@/game/engine";
import { decideOnConnect, type RemoteSave, type SyncMeta } from "./cloud";

const USER = "user-1";
const remote = (revision: number, lastTick: number): RemoteSave => ({
  pet: newEgg(lastTick),
  lastTick,
  revision,
  deviceId: "other-device",
});
const meta = (revision: number, userId: string | null = USER): SyncMeta => ({ deviceId: "this-device", userId, revision });

describe("decideOnConnect", () => {
  it("uploads when the account has no cloud save yet", () => {
    expect(decideOnConnect({ remote: null, meta: meta(0, null), userId: USER, localLastTick: 1000 })).toBe("upload");
  });

  it("joins the cloud pet the first time this device links, even if its own egg is newer", () => {
    expect(decideOnConnect({ remote: remote(7, 1000), meta: meta(0, null), userId: USER, localLastTick: 9000 })).toBe(
      "useRemote",
    );
  });

  it("treats a different account as a first link", () => {
    expect(decideOnConnect({ remote: remote(3, 1000), meta: meta(5, "someone-else"), userId: USER, localLastTick: 9000 })).toBe(
      "useRemote",
    );
  });

  it("keeps the local pet when nobody else wrote since the last sync", () => {
    expect(decideOnConnect({ remote: remote(5, 1000), meta: meta(5), userId: USER, localLastTick: 2000 })).toBe("useLocal");
  });

  it("takes the cloud pet when another device synced after this one was closed", () => {
    expect(decideOnConnect({ remote: remote(8, 5000), meta: meta(5), userId: USER, localLastTick: 2000 })).toBe("useRemote");
  });

  it("keeps the local pet when it was played more recently than the cloud copy", () => {
    expect(decideOnConnect({ remote: remote(8, 5000), meta: meta(5), userId: USER, localLastTick: 7000 })).toBe("useLocal");
  });
});
