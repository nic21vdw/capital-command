import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildClientCopy, buildDiscoveryAudit, DISCOVERY_VALUE_LINE, OWNER_ONLY_PATTERN, sharedPack, validateAudit, validateProfile, type ClientProfile } from "../../../tools/lead-app/build-client-copy.mjs";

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

const auditTemplate = readFileSync(path.join(process.cwd(), "tools", "lead-app", "discovery-audit.html"), "utf8");
const sampleAudit = JSON.parse(readFileSync(path.join(process.cwd(), "tools", "lead-app", "samples", "demo-discovery-audit.json"), "utf8"));

describe("Discovery Audit builder", () => {
  it("accepts the sample audit and injects it once", () => {
    expect(validateAudit(sampleAudit)).toEqual([]);
    const out = buildDiscoveryAudit(auditTemplate, sampleAudit);
    expect(out).not.toContain("/*AUDIT*/null");
    expect(out).toContain("Demo Contracting (sample client)");
    expect(out.match(OWNER_ONLY_PATTERN)).toBeNull();
  });

  it("lets only the agreed value line through", () => {
    expect(validateAudit({ ...sampleAudit, valueLine: DISCOVERY_VALUE_LINE })).toEqual([]);
    expect(buildDiscoveryAudit(auditTemplate, sampleAudit)).toContain("Normally $1,500, free for the first few firms.");
    expect(validateAudit({ ...sampleAudit, valueLine: "Normally $2,500, free this month." }).join(" ")).toContain("valueLine must be exactly");
    expect(validateAudit({ ...sampleAudit, lede: "This audit is normally $1,500." }).join(" ")).toContain("states a price");
    expect(validateAudit({ ...sampleAudit, summary: ["The dashboard costs $2,000 to set up."] }).join(" ")).toContain("states a price");
  });

  it("refuses a stated price", () => {
    const priced = { ...sampleAudit, beyond: { ...sampleAudit.beyond, offer: "The operations audit is paid, with consent, then $2,000/month for the dashboard." } };
    expect(validateAudit(priced).join(" ")).toContain("states a price");
  });

  it("insists the operations audit is called paid and consent-based", () => {
    const free = { ...sampleAudit, beyond: { items: ["Your files"], offer: "We can look inside your files for free." } };
    expect(validateAudit(free).join(" ")).toContain("paid and needs consent");
  });

  it("refuses owner-only and licence wording anywhere in the audit", () => {
    const leak = { ...sampleAudit, summary: ["A licensed engineer will seal your drawings."] };
    expect(validateAudit(leak).join(" ")).toContain("owner-only");
  });

  it("needs a basis for every finding and refuses reserved or repeated section ids", () => {
    const [first] = sampleAudit.sections;
    const bad = { ...sampleAudit, sections: [{ ...first, id: "plan", findings: [{ title: "Unsourced claim" }] }, { ...first }, { ...first }] };
    const text = validateAudit(bad).join(" ");
    expect(text).toContain("needs a basis");
    expect(text).toContain('"plan" is taken');
    expect(text).toContain(`"${first.id}" is taken`);
  });

  it("refuses links that are not https and escapes script tags", () => {
    expect(validateAudit({ ...sampleAudit, sources: [{ label: "x", url: "http://example.com" }] }).join(" ")).toContain("https");
    const out = buildDiscoveryAudit(auditTemplate, { ...sampleAudit, lede: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("</script><script>alert(1)");
  });

  it("only takes an https audit link in a client profile", () => {
    expect(validateProfile({ ...profile, auditUrl: "javascript:alert(1)" })).toContain("profile.auditUrl must be an https link");
    expect(validateProfile({ ...profile, auditUrl: "https://claude.ai/artifact/abc" })).toEqual([]);
  });
});
