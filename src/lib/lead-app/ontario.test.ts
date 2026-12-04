import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildClientCopy, ONTARIO_LIMIT, ontarioForProfile, OWNER_ONLY_PATTERN } from "../../../tools/lead-app/build-client-copy.mjs";
import { buildsRow, ontarioPipeline, parseCsv, windowStart, type OntarioSources } from "../../../tools/lead-app/ontario.mjs";

const dir = path.join(process.cwd(), "tools", "lead-app");
const sources: OntarioSources = {
  builds: JSON.parse(readFileSync(path.join(dir, "sources", "ontario-builds.json"), "utf8")),
  io: JSON.parse(readFileSync(path.join(dir, "sources", "io-market-update.json"), "utf8"))
};
const template = readFileSync(path.join(dir, "lead-magnet.html"), "utf8");
const NOW = "2026-12-04T12:00:00Z";
const injected = (html: string) => JSON.parse(html.match(/window\.__ONTARIO__=(.*?);<\/script>/)![1]) as Record<string, string>[];

describe("Ontario Builds CSV", () => {
  it("reads the published header by name, with quoted commas and a BOM", () => {
    const csv = '﻿Category,Supporting Ministry,Community,Project,Status,Target Completion Date,Description,Estimated Total Budget ($),Area\r\nEducation,Ministry of Education,Brampton,"Mount Pleasant Secondary School, new",Planning,September 2030,"New 1,660-pupil school",84244705,Peel\r\n';
    const [row] = parseCsv(csv).map(buildsRow);
    expect(row).toMatchObject({ category: "Education", project: "Mount Pleasant Secondary School, new", status: "Planning", target: "September 2030", community: "Brampton", area: "Peel", budget: 84244705 });
  });
  it("reads IO window starts", () => {
    expect(windowStart("Apr-Jun 2027")).toBe("2027-04-01");
    expect(windowStart("Jul 2026 or later")).toBe("2026-07-01");
    expect(windowStart("TBD")).toBeNull();
  });
});

describe("Ontario pipeline by role", () => {
  const gc = ontarioPipeline("gc", sources, { now: NOW });
  const arch = ontarioPipeline("architect", sources, { now: NOW });

  it("never lists finished, under construction or trade-only work", () => {
    for (const item of [...gc, ...arch]) {
      expect(item.stage).not.toMatch(/complete|under construction/i);
      expect(item.title).not.toMatch(/boiler|chiller|generator|sewer|PET-CT|linear accelerator|emergency power/i);
    }
  });
  it("gives contractors schools and smaller IO jobs, not big P3 consortia work", () => {
    expect(gc.some((i) => i.kind === "School" && /bidders list/.test(i.why))).toBe(true);
    expect(gc.find((i) => i.title.includes("Fancsy Family Hospital, Contract 2"))).toBeUndefined();
    expect(gc.find((i) => i.title === "St. Thomas - OPP Detachment")).toBeDefined();
  });
  it("gives architects early planning work and no awarded shortlists", () => {
    expect(arch.find((i) => i.title === "Kingston General Hospital Redevelopment")).toBeDefined();
    expect(arch.some((i) => i.stage.startsWith("Active"))).toBe(false);
  });
  it("links every item to its public source over https", () => {
    for (const item of [...gc, ...arch]) expect(item.sourceUrl).toMatch(/^https:\/\//);
  });
  it("puts projects near the firm first", () => {
    const near = ontarioPipeline("gc", sources, { now: NOW, region: "Clarington" });
    expect(near[0].place).toMatch(/Clarington/);
  });
});

describe("Ontario data in client copies", () => {
  const profile = { clientId: "t-arch", business: "Test Studio", role: "architect", niche: "Institutional design", region: "Ontario", keywords: "school, hospital" };
  it("ships at most the limit, with no owner-only wording", () => {
    const list = injected(buildClientCopy(template, profile, { ontario: sources, now: NOW }));
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(ONTARIO_LIMIT);
    expect(list.some((i) => OWNER_ONLY_PATTERN.test(Object.values(i).join(" ")))).toBe(false);
  });
  it("ships nothing for an owner profile or without sources", () => {
    expect(ontarioForProfile({ ...profile, role: "owner" }, sources, NOW)).toEqual([]);
    expect(injected(buildClientCopy(template, profile))).toEqual([]);
  });
});
