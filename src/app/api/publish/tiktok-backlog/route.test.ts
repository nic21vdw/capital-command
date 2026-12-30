import { describe, expect, it } from "vitest";
import { GET, PUT } from "@/app/api/publish/tiktok-backlog/route";

const put = (body: unknown) => PUT(new Request("http://localhost/api/publish/tiktok-backlog", { method: "PUT", body: JSON.stringify(body) }));

describe("/api/publish/tiktok-backlog", () => {
  it("starts switched off, saves the settings, and refuses a bad time", async () => {
    expect((await (await GET()).json()).backlog).toMatchObject({ enabled: false, ids: [], sent: [] });
    expect((await put({ enabled: true, times: ["25:00"], ids: [] })).status).toBe(400);
    expect((await put({ enabled: true, times: ["15:00"], ids: ["a"], sent: [] })).status).toBe(400);
    expect((await put({ enabled: false, times: ["15:00"], ids: ["a"] })).status).toBe(200);
    expect((await (await GET()).json()).backlog).toEqual({ enabled: false, times: ["15:00"], ids: ["a"], sent: [] });
  });
});
