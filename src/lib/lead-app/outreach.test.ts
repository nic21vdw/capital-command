import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildEditor, buildExport, buildExportFragment } from "../../../tools/lead-app/outreach/build.mjs";
import { draftEmail, exportHtml, exportProblems, parseRows, validateDoc } from "../../../tools/lead-app/outreach/render.mjs";

const dir = path.join(process.cwd(), "tools", "lead-app", "outreach", "examples");
const load = (mode: string) => JSON.parse(readFileSync(path.join(dir, `${mode}-fictional.json`), "utf8"));

describe("outreach exports", () => {
  for (const mode of ["architect", "gc"]) {
    it(`${mode}: the fictional example exports with no internal notes and no owner controls`, () => {
      const doc = load(mode);
      const html = buildExport(doc);
      expect(html).toMatch(/fictional firm/i);
      expect(html).not.toContain(doc.internal.fitNotes);
      for (const c of doc.internal.sourceChecks) expect(html).not.toContain(c.note);
      expect(html).not.toMatch(/<(textarea|select|form)\b/i);
      expect(html.match(/<script\b/gi)?.length).toBe(1);
      expect(html).toContain("https://cal.com/colateral/free-discovery-audit");
      expect(html).not.toMatch(/drafts|Private workspace|Never exported/);
      expect(html).not.toMatch(/—/);
    });
  }

  it("marks unverified and missing details instead of hiding them", () => {
    const doc = load("architect");
    doc.projects[0].scope = "";
    const { html } = exportHtml(doc);
    expect(html).toContain("Not stated in the public record");
    expect(html).toContain("to confirm");
  });

  it("refuses an invented client, an uncleared photo and a project with no citation", () => {
    const doc = load("architect");
    doc.projects[1].client = "Some Board";
    doc.projects[2].image = { url: "https://example.com/p.jpg", permission: false };
    doc.projects[0].citations = [];
    const problems = validateDoc(doc);
    expect(problems.join(" ")).toMatch(/client name needs the public page/);
    expect(problems.join(" ")).toMatch(/placeholder unless the image is permission-cleared/);
    expect(problems.join(" ")).toMatch(/at least one https citation/);
    expect(() => buildExport(doc)).toThrow(/Export refused/);
  });

  it("needs an official source and a checked date for the GC brief, and no bid pricing", () => {
    const doc = load("gc");
    doc.opportunity.sourceUrl = "http://example.com/x";
    doc.opportunity.checked = "";
    doc.confirm.push({ text: "Our bid price of $1.2M is competitive", url: "" });
    const problems = validateDoc(doc).join(" ");
    expect(problems).toMatch(/official source link/);
    expect(problems).toMatch(/checked/);
    expect(problems).toMatch(/bid pricing/);
  });

  it("only adds a reference with a reason, and only exports once approved", () => {
    const doc = load("gc");
    doc.reference.reason = "";
    doc.approved = false;
    const problems = validateDoc(doc).join(" ");
    expect(problems).toMatch(/say why/);
    expect(problems).toMatch(/approved/);
  });

  it("refuses owner-only wording in the export", () => {
    const doc = load("architect");
    doc.intro = "Prepared by Nic at VB&S.";
    expect(exportHtml(doc).problems.join(" ")).toMatch(/Owner-only wording/);
  });

  it("refuses any script other than the prospect script", () => {
    const doc = load("gc");
    const { html } = exportHtml(doc);
    expect(exportProblems(doc, html.replace("</body>", "<script>alert(1)</script></body>")).join(" ")).toMatch(/unknown script/);
  });

  it("drops the audit button when it is switched off", () => {
    expect(buildExport({ ...load("gc"), cta: false })).not.toContain("cal.com");
  });

  it("drops the quiet CoLateral line when it is switched off", () => {
    const doc = load("gc");
    doc.quietLine = false;
    expect(buildExport(doc)).not.toContain("colateralai.com");
  });

  it("escapes values and keeps only https links", () => {
    const doc = load("architect");
    doc.projects[0].proof = '<img src=x onerror="alert(1)">';
    doc.projects[0].citations.push({ label: "bad", url: "javascript:alert(1)" });
    const { html } = exportHtml(doc);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("javascript:");
  });

  it("is one page per prospect: three projects, their sheet, then what to do this week", () => {
    for (const mode of ["architect", "gc"]) {
      const html = buildExport(load(mode));
      const order = ["3 projects worth your time", "Why now", "Who to contact", "First email", mode === "architect" ? "Selected Work for" : "Bid Readiness Brief", "What to do this week", "<h3>Sources</h3>"].map((t) => html.indexOf(t));
      expect(order.every((i) => i > -1)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    }
  });

  it("numbers sources in the order they first appear", () => {
    const html = buildExport(load("gc"));
    const first = html.slice(html.indexOf('<section class="leads"')).match(/>\[(\d+)\]</);
    expect(first?.[1]).toBe("1");
  });

  it("needs a source, a checked date, why now, fit, a contact and an email with the unsubscribe line for each project", () => {
    const doc = load("gc");
    doc.leads[0] = { ...doc.leads[0], sourceUrl: "", checked: "", whyNow: "", fit: "", contactOrg: "", emailBody: "Hello" };
    const problems = validateDoc(doc).join(" ");
    for (const want of [/public source/, /checked the source/, /why now/, /fits this firm/, /who to contact/, /unsubscribe/]) expect(problems).toMatch(want);
    expect(validateDoc({ ...load("gc"), leads: [] }).join(" ")).toMatch(/at least one project/);
  });

  it("drafts the first email by role and route, with placeholders and the unsubscribe line", () => {
    const arch = draftEmail({ mode: "architect", inputs: { firmName: "Studio X" } }, { title: "New School", kind: "School", place: "Brampton", route: "owner" });
    expect(arch.subject).toBe("Design services for New School");
    expect(arch.body).toMatch(/the board selects the design team/);
    const gc = draftEmail({ mode: "gc", inputs: { firmName: "Builder Y" } }, { title: "Jail", route: "io-active" });
    expect(gc.subject).toMatch(/Subcontract pricing/);
    for (const m of [arch, gc]) { expect(m.body).toMatch(/\[Your name\]/); expect(m.body).toMatch(/unsubscribe/); }
  });

  it("reads pipe rows", () => {
    expect(parseRows("Addendum 1 | Jan 12 | Footings | Concrete | https://a.b\n\n", ["doc", "date", "change", "trades", "url"])).toEqual([{ doc: "Addendum 1", date: "Jan 12", change: "Footings", trades: "Concrete", url: "https://a.b" }]);
  });
});

describe("outreach editor", () => {
  it("builds with the renderer and both examples inlined", async () => {
    const html = await buildEditor();
    expect(html).not.toContain("/*RENDER*/");
    expect(html).not.toContain("/*EXAMPLES*/");
    expect(html).not.toMatch(/^export\s/m);
    expect(html).toContain("Harbourline Builders (fictional)");
    expect(html).toContain("Northbank Studio Architects (fictional)");
    expect(html).toMatch(/"route":"owner"/);
    expect(html).toContain("Mount Pleasant Secondary School");
  });

  it("makes an artifact fragment with a title and no document skeleton", () => {
    const frag = buildExportFragment(load("gc"));
    expect(frag.startsWith("<title>")).toBe(true);
    expect(frag).not.toMatch(/<!doctype|<html|<body/i);
  });
});
