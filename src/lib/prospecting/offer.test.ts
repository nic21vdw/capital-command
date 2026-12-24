import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { noEmDashes } from "@/lib/prospecting/drafts";
import { BUILDING_DESIGN_PRESET } from "@/lib/prospecting/model";

const doc = readFileSync(path.join(process.cwd(), "docs", "b2b-offer.md"), "utf8");
const script = doc.slice(doc.indexOf("## The script"), doc.indexOf("## DM rules")).replace(/^>\s?/gm, "").replace(/\s+/g, " ");
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

describe("the building design preset follows docs/b2b-offer.md", () => {
  it("carries Nic's script in its own words and order", () => {
    for (const phrase of ["I work in building design in London, and I build tools for architecture and GC firms", "free sample of leads, plus a quick diagnosis of your website and SEO", "map out, from the outside, how a dashboard inside the tools you already use could keep your fee and invoice tracking up to date", "Worth a 15 minute call this week to see the sample?"]) {
      expect(words(script)).toContain(words(phrase));
    }
    const preset = words(`${BUILDING_DESIGN_PRESET.oneLiner} ${BUILDING_DESIGN_PRESET.pitch.valueProp} ${BUILDING_DESIGN_PRESET.pitch.callToAction}`);
    const order = ["building design", "free sample of leads", "website and seo", "from the outside", "fee and invoice tracking", "15 minute call"].map((phrase) => preset.indexOf(phrase));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("never offers the audit of their files for free", () => {
    const { oneLiner, offer, pitch } = BUILDING_DESIGN_PRESET;
    expect(`${oneLiner} ${offer} ${pitch.valueProp} ${pitch.callToAction}`).not.toMatch(/audit/i);
    expect(doc).toMatch(/paid audit/i);
  });
  it("states no price anywhere the drafts read", () => {
    expect(JSON.stringify(BUILDING_DESIGN_PRESET)).not.toMatch(/\$|per month|\/mo/i);
  });
  it("drafts carry no em dashes", () => {
    expect(noEmDashes("Leads — tenders and permits – in one place")).toBe("Leads, tenders and permits - in one place");
  });
});
