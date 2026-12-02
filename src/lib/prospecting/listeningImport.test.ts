import { describe, expect, it } from "vitest";
import { listeningResultSchema } from "@/lib/listening/model";
import { knownSignalUrls, prospectsFromListening } from "@/lib/prospecting/listeningImport";
import { makeAgent } from "@/lib/prospecting/testkit";

const hit = (patch: Record<string, unknown>) =>
  listeningResultSchema.parse({ id: "1", source: "hn", title: "Looking for a Cursor alternative", url: "https://hn.example/1", author: "sam", createdAt: "2026-12-01T09:00:00Z", foundAt: "2026-12-01T10:00:00Z", ...patch });

describe("prospectsFromListening", () => {
  const agent = makeAgent({ competitors: ["Cursor"], topicKeywords: ["agent teams"] });
  it("turns a competitor hit and a topic hit into signals with the source url", () => {
    const { inputs } = prospectsFromListening([hit({}), hit({ id: "2", url: "https://hn.example/2", title: "Running agent teams", author: "" })], agent, new Set());
    expect(inputs.map((entry) => entry.signal?.type)).toEqual(["competitor-engagement", "topic-engagement"]);
    expect(inputs[0].signal?.url).toBe("https://hn.example/1");
    expect(inputs[0].facts.name).toBe("sam (Hacker News)");
  });
  it("skips dismissed, noise, unmatched and already filed urls", () => {
    const { inputs } = prospectsFromListening(
      [hit({ status: "dismissed" }), hit({ url: "https://hn.example/3", category: "noise" }), hit({ url: "https://hn.example/4", title: "Weather" }), hit({ url: "https://hn.example/5" })],
      agent,
      new Set(["https://hn.example/5"])
    );
    expect(inputs).toEqual([]);
  });
  it("caps a pull and says so", () => {
    const hits = Array.from({ length: 5 }, (_, index) => hit({ id: String(index), url: `https://hn.example/c${index}` }));
    const result = prospectsFromListening(hits, agent, new Set(), 3);
    expect(result.inputs).toHaveLength(3);
    expect(result.capped).toBe(true);
    expect(prospectsFromListening(hits, agent, new Set(), 10).capped).toBe(false);
  });
  it("collects known signal urls for one agent", () => {
    expect([...knownSignalUrls([{ agentId: "a", signals: [{ url: "u" }] }, { agentId: "b", signals: [{ url: "v" }] }], "a")]).toEqual(["u"]);
  });
});
