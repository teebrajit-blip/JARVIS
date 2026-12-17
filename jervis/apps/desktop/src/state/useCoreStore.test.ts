import { describe, expect, it } from "vitest";

import { parseCoreStatus } from "./useCoreStore";

describe("parseCoreStatus", () => {
  const base = {
    core: "ready",
    version: "0.1.0",
    startedAt: "2026-12-17T00:00:00Z",
    online: false,
  };

  it("mirrors disabled, ready and offline online-AI states", () => {
    expect(
      parseCoreStatus({ ...base, online: false, aiEnabled: false, aiStatus: "disabled" }),
    ).toEqual({
      core: "ready",
      version: "0.1.0",
      online: false,
      aiEnabled: false,
      aiStatus: "disabled",
    });
    expect(
      parseCoreStatus({ ...base, online: true, aiEnabled: true, aiStatus: "ready" }),
    ).toMatchObject({ online: true, aiEnabled: true, aiStatus: "ready" });
    expect(
      parseCoreStatus({ ...base, online: false, aiEnabled: true, aiStatus: "offline" }),
    ).toMatchObject({ online: false, aiEnabled: true, aiStatus: "offline" });
  });

  it("falls back cleanly for an older status payload without AI fields", () => {
    expect(parseCoreStatus({ ...base, online: true })).toMatchObject({
      online: true,
      aiEnabled: false,
      aiStatus: "ready",
    });
    expect(parseCoreStatus(base)).toMatchObject({
      online: false,
      aiEnabled: false,
      aiStatus: "disabled",
    });
  });

  it("rejects malformed status payloads", () => {
    expect(parseCoreStatus({ ...base, online: "yes" })).toBeNull();
    expect(parseCoreStatus({ ...base, aiStatus: "broken" })).toBeNull();
    expect(parseCoreStatus(null)).toBeNull();
  });
});
