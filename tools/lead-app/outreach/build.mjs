import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FONT_LINK, exportHtml, renderExport } from "./render.mjs";
import { loadSources, ontarioPipeline } from "../ontario.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

export async function loadExamples() {
  const [architect, gc] = await Promise.all(["architect", "gc"].map(async (m) => JSON.parse(await readFile(join(HERE, "examples", `${m}-fictional.json`), "utf8"))));
  return { architect, gc };
}

const routeOf = (item) => (!item.id.startsWith("io-") ? "owner" : /^Active/.test(item.stage) ? "io-active" : /^Pre-procurement/.test(item.stage) ? "io-pre" : "io-plan");
export async function loadCandidates(sources) {
  const src = sources || (await loadSources());
  const pick = (role) => ontarioPipeline(role, src).map((item) => ({ id: item.id, kind: item.kind, title: item.title, owner: item.owner, place: item.place, budget: item.budget, stage: item.stage, why: item.why, route: routeOf(item), sourceUrl: item.sourceUrl, sourceLabel: item.id.startsWith("io-") ? "Infrastructure Ontario Market Update" : "Ontario Builds" }));
  return { architect: pick("architect"), gc: pick("gc") };
}

export async function buildEditor() {
  const [template, render, examples, candidates] = await Promise.all([readFile(join(HERE, "editor.html"), "utf8"), readFile(join(HERE, "render.mjs"), "utf8"), loadExamples(), loadCandidates()]);
  const code = render.replace(/^export\s+/gm, "");
  if (["/*RENDER*/", "/*EXAMPLES*/null", "/*CANDIDATES*/null"].some((slot) => template.split(slot).length !== 2)) throw new Error("editor.html is missing a slot");
  return template.replace("/*RENDER*/", () => code).replace("/*EXAMPLES*/null", () => json(examples)).replace("/*CANDIDATES*/null", () => json(candidates));
}

export function buildExport(doc) {
  const { html, problems } = exportHtml(doc);
  if (problems.length) throw new Error(`Export refused:\n- ${problems.join("\n- ")}`);
  return html;
}

export function buildExportFragment(doc) {
  buildExport(doc);
  const { title, css, body } = renderExport(doc);
  const safeTitle = title.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
  return `<title>${safeTitle}</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n${FONT_LINK}\n<style>${css}</style>\n${body}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "editor" && a) await writeFile(a, await buildEditor());
  else if (cmd === "export" && a && b) await writeFile(b, buildExport(JSON.parse(await readFile(a, "utf8"))));
  else if (cmd === "fragment" && a && b) await writeFile(b, buildExportFragment(JSON.parse(await readFile(a, "utf8"))));
  else { console.error("usage: node tools/lead-app/outreach/build.mjs editor <out.html> | export <doc.json> <out.html> | fragment <doc.json> <out.html>"); process.exit(1); }
}
