import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildClientCopy, OWNER_ONLY_PATTERN, sharedPack, validateProfile, type ClientProfile } from "../../../tools/lead-app/build-client-copy.mjs";

const template = readFileSync(path.join(process.cwd(), "tools", "lead-app", "lead-magnet.html"), "utf8");

const profile: ClientProfile = {
  clientId: "demo",
  business: "Demo Contracting",
  role: "gc",
  niche: "Institutional renovation",
  region: "Ontario",
  keywords: "renovation, roof, replacement"
};

describe("Lead Magnet builder", () => {
  it("accepts a complete profile", () => {
    expect(validateProfile(profile)).toEqual([]);
  });

  it("names every missing field and a bad role", () => {
    const problems = validateProfile({ clientId: "x", role: "engineer" });
    expect(problems).toContain("profile.business is required");
    expect(problems).toContain("profile.keywords is required");
    expect(problems).toContain("profile.role must be gc, architect or owner");
  });

  it("refuses a profile that carries owner-only wording", () => {
    expect(validateProfile({ ...profile, niche: "Work under clause 3.2 of my VB&S contract" }).join(" ")).toContain("owner-only");
  });

  it("lets a London client say London in their own profile", () => {
    expect(validateProfile({ ...profile, niche: "Schools in London" })).toEqual([]);
  });

  it("refuses a second client in the same niche and region unless disclosed", () => {
    const registry = [{ ...profile, clientId: "other" }];
    expect(() => sharedPack(profile, registry)).toThrow(/already has the Institutional renovation pack/);
    expect(sharedPack(profile, registry, { disclosed: true })).toEqual(["other"]);
    expect(sharedPack({ ...profile, region: "Quebec" }, registry)).toEqual([]);
  });

  it("ships no owner-only text and injects the profile once", () => {
    const html = buildClientCopy(template, profile);
    expect(OWNER_ONLY_PATTERN.test(template)).toBe(false);
    expect(html.split("window.__PROFILE__=").length).toBe(2);
    expect(html).toContain("Demo Contracting");
    expect(html).not.toContain("/*PROFILE*/");
  });

  it("does not expand $ patterns from the profile into the page", () => {
    const html = buildClientCopy(template, { ...profile, niche: "Save $& and $' on roofs $$" });
    expect(html).toContain("Save $& and $' on roofs $$");
    expect(html.split("window.__PROFILE__=").length).toBe(2);
  });

  it("escapes a closing script tag in the profile", () => {
    const html = buildClientCopy(template, { ...profile, business: "</script><b>x" });
    expect(html).not.toContain("</script><b>x");
  });

  it("refuses a template that carries owner markers or owner text", () => {
    expect(() => buildClientCopy(template + "/*OWNER_ONLY_START*/", profile)).toThrow(/owner markers/);
    expect(() => buildClientCopy(template + "<p>VB&S</p>", profile)).toThrow(/Owner-only/);
  });
});
