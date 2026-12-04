export const MODES = {
  architect: { label: "Architect", title: (d) => `Selected Work for ${d.inputs?.sector || "[Sector]"}` },
  gc: { label: "General contractor", title: () => "One Opportunity + Bid Readiness Brief" }
};

export const EXPORT_BLOCK = /VB&S|\bvbs\b|clause\s*3\.2|\bNic\b|\bEIT\b|P\.?\s?Eng\b|Engineer-in-Training|\blawyer\b|internal only|fit note/i;
export const QUIET_LINE = {
  architect: "Prepared by CoLateral from public sources. A free walkthrough of the portfolio workflow behind this sheet is available at colateralai.com.",
  gc: "Prepared by CoLateral from the official posting. A free walkthrough of the drawing and addenda workflow behind this brief is available at colateralai.com."
};

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const str = (v) => String(v ?? "").trim();
export const httpsUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(str(u)) ? str(u) : "");
const list = (v) => (Array.isArray(v) ? v : []);
const MISSING = { architect: "Not stated in the public record", gc: "Not stated in the posting" };
let missingText = MISSING.architect;

export function parseRows(text, keys) {
  return String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const cells = line.split("|").map((c) => c.trim());
    return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? ""]));
  });
}

function prettyDate(iso) {
  const m = str(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return str(iso);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function validateDoc(doc) {
  const problems = [];
  const mode = doc?.mode;
  if (!MODES[mode]) return ["Pick a mode: architect or gc."];
  const i = doc.inputs || {};
  if (!str(i.firmName)) problems.push("Add the firm's name.");
  if (str(i.firmUrl) && !httpsUrl(i.firmUrl)) problems.push("The firm URL must start with https://.");
  if (!str(i.sector)) problems.push(mode === "architect" ? "Add the sector the sheet is for." : "Add the firm's trade or sector.");
  if (mode === "architect") {
    const projects = list(doc.projects);
    if (projects.length !== 3) problems.push("Use exactly three completed projects.");
    projects.forEach((p, n) => {
      const at = `Project ${n + 1}`;
      if (!str(p.name)) problems.push(`${at}: add the project name.`);
      if (!str(p.role)) problems.push(`${at}: add the firm's role.`);
      if (!str(p.proof)) problems.push(`${at}: add one concrete proof point.`);
      const cites = list(p.citations).filter((c) => httpsUrl(c.url));
      if (!cites.length) problems.push(`${at}: add at least one https citation.`);
      if (list(p.citations).some((c) => str(c.url) && !httpsUrl(c.url))) problems.push(`${at}: every citation must be an https link.`);
      if (str(p.client) && !httpsUrl(p.clientSource)) problems.push(`${at}: a client name needs the public page that names it.`);
      if (str(p.image?.url) && !(p.image.permission === true && httpsUrl(p.image.url))) problems.push(`${at}: use a placeholder unless the image is permission-cleared with an https link.`);
    });
    if (str(doc.focus?.url) && !httpsUrl(doc.focus.url)) problems.push("The focus link must be an https link.");
  } else {
    const o = doc.opportunity || {};
    if (!str(o.title)) problems.push("Add the opportunity title.");
    if (!httpsUrl(o.sourceUrl)) problems.push("Add the official source link (https).");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(o.checked))) problems.push("Add the date the posting was checked (YYYY-MM-DD).");
    if (!list(doc.addenda).length && !str(doc.addendaNote)) problems.push("Check 1: list the drawings and addenda, or say none were issued.");
    if (!list(doc.gates).length) problems.push("Check 2: list the gates (site visit, prequalification, bonding).");
    if (!list(doc.confirm).length) problems.push("Check 3: list what to confirm before deciding to bid.");
    if (doc.reference?.include && !str(doc.reference.reason)) problems.push("Only add a reference if the package asks for it or it clearly helps: say why.");
    if (doc.reference?.include && str(doc.reference.url) && !httpsUrl(doc.reference.url)) problems.push("The reference source must be an https link.");
    if (doc.reference?.include && httpsUrl(doc.reference.url) && !/^\d{4}-\d{2}-\d{2}$/.test(str(doc.reference.checked))) problems.push("Add the date you checked the reference source (YYYY-MM-DD).");
    for (const row of [...list(doc.addenda), ...list(doc.gates), ...list(doc.confirm)]) if (str(row.url) && !httpsUrl(row.url)) problems.push(`Every citation must be an https link: ${row.url}`);
    if (/\b(?:bid|our|tender)\s+price\b|\bpric(?:e|es|ed|ing)\b[^.]{0,40}\$\s?\d|\$\s?\d[\d,.]*\s*(?:k|m)?\s*(?:bid|price)\b/i.test(JSON.stringify([doc.fit, doc.confirm, doc.reference, doc.opportunity?.summary, doc.addenda, doc.addendaNote, doc.gates]))) problems.push("Leave bid pricing out of the brief.");
  }
  if (doc.approved !== true) problems.push("Tick approved once every fact has been checked.");
  return problems;
}

function mark(value, status) {
  const v = str(value);
  if (!v) return `<span class="miss">${missingText}</span>`;
  return esc(v) + (status === "unverified" ? ' <span class="tbc">to confirm</span>' : "");
}
const cite = (c, n) => (httpsUrl(c.url) ? `<a href="${esc(httpsUrl(c.url))}" target="_blank" rel="noopener">[${n}]</a>` : "");

function sourcesBlock(sources) {
  if (!sources.length) return "";
  return `<section class="sources"><h3>Sources</h3><ol>${sources.map((s) => `<li>${esc(s.label || s.url)}${s.checked ? `, checked ${esc(prettyDate(s.checked))}` : ""}. <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a></li>`).join("")}</ol></section>`;
}

function collect() {
  const sources = [];
  const add = (label, url, checked) => {
    const u = httpsUrl(url);
    if (!u) return "";
    let n = sources.findIndex((s) => s.url === u) + 1;
    if (!n) { sources.push({ label, url: u, checked }); n = sources.length; }
    return cite({ url: u }, n);
  };
  return { sources, add };
}

function architectBody(doc) {
  const i = doc.inputs || {};
  const { sources, add } = collect();
  const focus = str(doc.focus?.text) ? `<p class="focus"><b>${httpsUrl(doc.focus.url) ? "Prepared with this pursuit in mind" : "Target market"}:</b> ${esc(doc.focus.text)} ${add("Pursuit source", doc.focus.url, doc.focus.checked)}</p>` : "";
  const projects = list(doc.projects).map((p, n) => {
    const s = p.status || {};
    const marks = list(p.citations).map((c) => add(c.label || p.name, c.url, c.checked)).join(" ");
    const img = p.image?.permission === true && httpsUrl(p.image.url)
      ? `<figure><img src="${esc(httpsUrl(p.image.url))}" alt="${esc(p.name)}">${str(p.image.credit) ? `<figcaption>${esc(p.image.credit)}</figcaption>` : ""}</figure>`
      : doc.placeholders === false ? "" : `<div class="ph" role="img" aria-label="Image placeholder">Image placeholder: add a permission-cleared photo of ${esc(p.name || "this project")}</div>`;
    const clientCite = list(p.citations).find((c) => httpsUrl(c.url) && httpsUrl(c.url) === httpsUrl(p.clientSource));
    const client = str(p.client) && httpsUrl(p.clientSource) ? `${esc(p.client)} ${add(clientCite?.label || "Page naming the client", p.clientSource, clientCite?.checked)}` : "";
    return `<article class="proj${img ? "" : " noimg"}">${img}<div class="pbody"><div class="pnum">${String(n + 1).padStart(2, "0")}</div><h2>${esc(p.name)}</h2>
<p class="pmeta">${[client, esc(p.location), esc(p.year)].filter(Boolean).join(" · ")}</p>
<dl><div><dt>Firm role</dt><dd>${mark(p.role, s.role)}</dd></div><div><dt>Scope</dt><dd>${mark(p.scope, s.scope)}</dd></div><div class="proof"><dt>Proof point</dt><dd>${mark(p.proof, s.proof)}</dd></div></dl>
<p class="cites">Sources ${marks}</p></div></article>`;
  }).join("");
  return `<header class="top"><div><p class="kicker">${esc(i.firmName)}${str(i.geography) ? ` · ${esc(i.geography)}` : ""}</p><h1>${esc(MODES.architect.title(doc))}</h1>${str(doc.intro) ? `<p class="lede">${esc(doc.intro)}</p>` : ""}${focus}</div></header>
<section class="projects">${projects}</section>${sourcesBlock(sources)}`;
}

function gcBody(doc) {
  const i = doc.inputs || {};
  const o = doc.opportunity || {};
  const { sources, add } = collect();
  const postLabel = `Official posting${str(o.reference) ? `, ${str(o.reference)}` : ""}`;
  const label = (url, what) => (httpsUrl(url) && httpsUrl(url) === httpsUrl(o.sourceUrl) ? postLabel : `Package document: ${what}`);
  const main = add(postLabel, o.sourceUrl, o.checked);
  const fact = (label, value, status) => `<div><dt>${label}</dt><dd>${mark(value, status)}</dd></div>`;
  const s = o.status || {};
  const addenda = list(doc.addenda).length
    ? `<table><thead><tr><th>Document</th><th>Issued</th><th>What changed</th><th>Trades affected</th></tr></thead><tbody>${list(doc.addenda).map((r) => `<tr><td>${mark(r.doc)} ${add(r.doc, r.url, o.checked)}</td><td>${mark(r.date)}</td><td>${mark(r.change, /confirm/i.test(str(r.status)) ? "unverified" : "")}</td><td>${mark(r.trades)}</td></tr>`).join("")}</tbody></table>`
    : "";
  const gates = `<ul class="gates">${list(doc.gates).map((g) => `<li><b>${esc(g.gate)}</b><span class="g ${/^required$/i.test(str(g.state)) ? "req" : /^not required$/i.test(str(g.state)) ? "no" : "unk"}">${esc(str(g.state) || "Unconfirmed")}</span><div>${mark(g.detail)} ${add(str(g.source) || label(g.url, g.gate), g.url, o.checked)}</div></li>`).join("")}</ul>`;
  const confirm = `<ol class="confirm">${list(doc.confirm).map((c) => `<li>${esc(c.text)} ${add(label(c.url, "confirm item"), c.url, o.checked)}</li>`).join("")}</ol>`;
  const ref = doc.reference?.include ? `<section class="check"><h2>Reference for the package</h2><p class="why">${esc(doc.reference.reason)}</p><p>${mark(doc.reference.text, doc.reference.status)} ${add(doc.reference.label || "Reference source", doc.reference.url, doc.reference.checked)}</p></section>` : "";
  return `<header class="top"><div><p class="kicker">Prepared for ${esc(i.firmName)}${str(i.sector) ? ` · ${esc(i.sector)}` : ""}${str(i.geography) ? ` · ${esc(i.geography)}` : ""}</p><h1>${esc(MODES.gc.title(doc))}</h1></div></header>
<section class="opp"><h2>${esc(o.title)} ${main}</h2><dl class="ofacts">${fact("Owner", o.owner, s.owner)}${fact("Location", o.location, s.location)}${fact("Reference no.", o.reference, s.reference)}${fact("Closes", o.closes, s.closes)}${fact("Delivery", o.delivery, s.delivery)}${fact("Checked", prettyDate(o.checked))}</dl>${str(o.summary) ? `<p>${esc(o.summary)}</p>` : ""}<p class="fit"><b>Scope fit:</b> ${mark(doc.fit?.text, doc.fit?.status)}</p></section>
<section class="check"><h2><span>1</span>Drawings and addenda issued</h2>${addenda}${str(doc.addendaNote) ? `<p class="why">${esc(doc.addendaNote)}</p>` : ""}</section>
<section class="check"><h2><span>2</span>Gates before you can bid</h2>${gates}</section>
<section class="check"><h2><span>3</span>Confirm before you decide to bid</h2>${confirm}</section>
${ref}<p class="limits">This brief does not include bid pricing, quantity takeoff, compliance certification or submission. Read the official posting and every addendum before deciding.</p>${sourcesBlock(sources)}`;
}

export const EXPORT_CSS = `
:root{color-scheme:light;--ink:#14202e;--ink2:#3c4d61;--muted:#6b7a8c;--line:#d9e0e8;--accent:#1f4e79;--paper:#ffffff;--ground:#eef2f6;--warn:#8a5a00;--warnbg:#fff4dc}
body{margin:0;background:var(--ground);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.sheet{max-width:8.5in;margin:24px auto;background:var(--paper);box-shadow:0 8px 30px rgba(20,32,46,.08);padding:44px max(16px,6vw) 36px;box-sizing:border-box}
@media (max-width:640px){.sheet{margin:0;padding:28px max(16px,env(safe-area-inset-right,0px)) 28px max(16px,env(safe-area-inset-left,0px))}}
h1,h2,h3{font-family:"Avenir Next","Segoe UI",system-ui,-apple-system,sans-serif;font-weight:700;line-height:1.15;margin:0;text-wrap:balance}
h1{font-size:clamp(28px,4.4vw,40px);letter-spacing:-.01em}
.kicker{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);font-weight:700;margin:0 0 10px}
.lede{color:var(--ink2);max-width:62ch;margin:12px 0 0}
.top{border-bottom:3px solid var(--accent);padding-bottom:18px;margin-bottom:20px}
.sample{display:inline-block;font-size:11.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--warn);background:var(--warnbg);border:1px solid #f0d49a;border-radius:999px;padding:3px 10px;margin-bottom:14px}
.focus{background:#f3f6fa;border-left:3px solid var(--accent);padding:10px 14px;margin:14px 0 0;color:var(--ink2)}
.proj.noimg{grid-template-columns:1fr}
.fit{background:#f3f6fa;border-left:3px solid var(--accent);padding:10px 14px;margin:12px 0 0}
.projects{display:flex;flex-direction:column;gap:22px}
.proj{display:grid;grid-template-columns:200px minmax(0,1fr);gap:20px;break-inside:avoid;padding-bottom:22px;border-bottom:1px solid var(--line)}
@media (max-width:640px){.proj{grid-template-columns:1fr}.ph{aspect-ratio:16/5}}
.ph{aspect-ratio:4/3;max-width:100%;border:1.5px dashed #b8c4d2;border-radius:6px;display:grid;place-items:center;text-align:center;padding:12px;color:var(--muted);font-size:12.5px;background:repeating-linear-gradient(135deg,#f7f9fb 0 10px,#f1f4f8 10px 20px)}
figure{margin:0}figure img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px}figcaption{font-size:11.5px;color:var(--muted);margin-top:4px}
.pbody{min-width:0}.pnum{font:700 12px/1 system-ui,sans-serif;color:var(--accent);letter-spacing:.1em}
.proj h2{font-size:21px;margin-top:4px}.pmeta{color:var(--muted);font-size:13.5px;margin:4px 0 10px}
dl{margin:0;display:grid;gap:8px}dt{font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}dd{margin:2px 0 0}
.proof dd{font-weight:600}
.cites{font-size:12.5px;color:var(--muted);margin:10px 0 0}
a{color:var(--accent)}
.miss{color:var(--muted);font-style:italic}
.tbc{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--warn);background:var(--warnbg);border-radius:4px;padding:1px 6px;white-space:nowrap}
.opp h2{font-size:24px}.ofacts{grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 18px;margin:14px 0}
@media (max-width:640px){.ofacts{grid-template-columns:repeat(2,minmax(0,1fr))}}
.check{margin-top:22px;break-inside:avoid}.check h2{font-size:18px;display:flex;align-items:center;gap:10px;margin-bottom:10px}
.check h2 span{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--accent);color:#fff;font-size:13px;flex:none}
.why{color:var(--ink2);font-size:14px}
.tablewrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}th{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.gates{list-style:none;margin:0;padding:0;display:grid;gap:10px}.gates li{border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.gates b{margin-right:8px}.g{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;border-radius:4px;padding:1px 6px}
.g.req{background:#fde8e4;color:#9b2c1a}.g.no{background:#e3f4ea;color:#1d6b3b}.g.unk{background:var(--warnbg);color:var(--warn)}
.gates div{margin-top:4px;color:var(--ink2);font-size:14px}
.confirm{padding-left:20px}.confirm li{margin-top:6px}
.limits{margin-top:22px;font-size:12.5px;color:var(--muted);border-top:1px solid var(--line);padding-top:10px}
.sources{margin-top:22px;font-size:12px;color:var(--muted)}.sources h3{font-size:13px;color:var(--ink2);margin-bottom:6px}.sources ol{padding-left:18px;margin:0}.sources li{margin-top:3px;overflow-wrap:anywhere}
.foot{margin-top:18px;font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:4px}
@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;max-width:none;padding:0}@page{size:letter;margin:.6in}}
`;

export function renderExport(doc) {
  const mode = MODES[doc?.mode] ? doc.mode : "architect";
  missingText = MISSING[mode];
  const title = `${MODES[mode].title(doc)}, ${str(doc?.inputs?.firmName) || "Firm"}`;
  const body = mode === "architect" ? architectBody(doc) : gcBody(doc).replace(/<table>/g, '<div class="tablewrap"><table>').replace(/<\/table>/g, "</table></div>");
  const foot = [
    mode === "architect" ? "Draft for the firm to review before use in a proposal. Not signed off for submission." : "",
    doc?.quietLine === false ? "" : QUIET_LINE[mode]
  ].filter(Boolean).map((t) => `<div>${esc(t)}</div>`).join("");
  const sample = doc?.fictional ? '<div class="sample">Fictional sample. Names, projects and sources are made up.</div>' : "";
  return { title, css: EXPORT_CSS, body: `<main class="sheet">${sample}${body}<footer class="foot">${foot}</footer></main>` };
}

export function exportProblems(doc, html) {
  const problems = [];
  const hit = html.match(EXPORT_BLOCK);
  if (hit) problems.push(`Owner-only wording would ship: ${hit[0]}`);
  const internal = [str(doc?.internal?.fitNotes), ...list(doc?.internal?.sourceChecks).map((c) => str(c.note))].filter((t) => t.length >= 12);
  for (const t of internal) if (html.includes(esc(t))) problems.push("Internal notes would ship in the export.");
  if (/<(?:input|textarea|button|select|script)\b/i.test(html)) problems.push("Owner controls would ship in the export.");
  return problems;
}

export function exportHtml(doc) {
  const { title, css, body } = renderExport(doc);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title><style>${css}</style></head><body>${body}</body></html>`;
  const problems = [...validateDoc(doc), ...exportProblems(doc, html)];
  return { html, problems };
}
