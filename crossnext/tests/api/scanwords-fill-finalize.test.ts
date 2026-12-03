import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../app/api/scanwords/fill/finalize/route";
import { resetMocks, setAuthed } from "../mocks";
import { makeCtx, makeReq } from "./_utils";

const endpoint = "http://localhost/api/scanwords/fill/finalize";
const payload = { templates: [{ key: "template-1", slots: [] }] };

describe("scanword finalization access", () => {
  const upstream = vi.fn(async () => Response.json({ status: "done" }));

  beforeEach(() => {
    resetMocks();
    upstream.mockClear();
    vi.stubGlobal("fetch", upstream);
    vi.stubEnv("CROSS_API_URL", "http://cross.internal");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("forbids vector finalization for a scanwordist", async () => {
    setAuthed({ id: "17", role: "SCANWORDIST" });

    expect((await POST(makeReq("POST", endpoint, { jobId: "123", payload }), makeCtx({}))).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps vector finalization for administrators", async () => {
    setAuthed({ id: "17", role: "ADMIN" });

    expect((await POST(makeReq("POST", endpoint, { jobId: "123", payload }), makeCtx({}))).status).toBe(200);
    expect(upstream).toHaveBeenCalledWith(
      "http://cross.internal/api/fill/123/finalize",
      expect.objectContaining({ body: JSON.stringify(payload) }),
    );
  });
});
