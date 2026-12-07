
export const EIT_RULE =
  "Who Nic is: he works in building design in Ontario and builds operations tools. Never describe his credentials at all: never call him an engineer, an EIT, an engineer-in-training, a professional engineer or a P.Eng, never say or imply he or CoLateral can stamp, seal, sign off or certify drawings, and never present CoLateral's work as engineering work. Do not mention engineering, licences, stamps or seals at all unless it is about the prospect's own engineer.";


export function eitProblems(text: string): string[] {
  const out: string[] = [];
  const all = String(text ?? "").replace(/engineers?[-\s]*\(?\s*in[-\s]training\)?/gi, "EIT").replace(/\bP\s*\.?\s*Eng\b\.?/g, "PEng").replace(/\bP\.E\.?(?!\w)/g, "PE");
  const parts = all.split(/[.?!;\n]+/);
  const NEG = "(?:not|never|isn't|aren't|am not|'m not|no longer|nor|(?:don't|do not|doesn't|does not|won't|will not)\\s+(?:do|offer|provide|sell|claim to be))\\s+(?:an?\\s+|the\\s+|any\\s+)?(?:licen[cs]ed\\s+|professional\\s+|registered\\s+|structural\\s+|practi[cs]ing\\s+)?";
  const negRe = new RegExp("\\b" + NEG + "(?:engineers?|engineering(?:\\s+(?:firm|company|work|services|design|advice))?|PEng|PE)\\b", "gi");
  const SELF = "\\b(?:i am|i'm|im|i was|i've been|i work as|i worked as|i'm working as|nic is|nic's|as|being|we are|we're|our team of|our|my|am i|je suis)\\s+(?:(?:one of the|one of our|an?|the|your)\\s+)?(?:\\w+\\s+){0,3}(?:engineers?|ing[ée]nieurs?)\\b";
  const selfRe = new RegExp(SELF, "i");
  const firstPerson = /\b(i|i'm|im|i've|i'd|i'll|me|my|nic|we|we're|our|us)\b/i;
  const others = (p: string) => p
    .replace(/\b(?!nic's)\w+'s\s+(\w+\s+)?engineers?\b/gi, "")
    .replace(/\bengineers?\s+of\s+record\b/gi, "")
    .replace(/\b(an?\s+|the\s+|some\s+)?(\w+\s+)?engineers?\s+(from|at|on|in|with|for)\s+(your|their|the|a|an|each|every|this|that)\b/gi, "")
    .replace(/\bloop(ing)?\s+in\s+(an?\s+|the\s+|your\s+)?(\w+\s+)?engineers?\b/gi, "")
    .replace(/\b(your|their|his|her|its|the|other|with|hire|hiring|and|from|chase|chasing|chases|know how slow)\s+(an?\s+)?(\w+\s+){0,2}engineers?\b/gi, "");
  const claim = (raw: string) => {
    if (/\b(?:licen[cs]ed|professional|registered|chartered|certified) one\b/i.test(raw) && firstPerson.test(raw)) return true;
    const p = raw.replace(negRe, "");
    if (selfRe.test(p.replace(/\bsuch as\b/gi, ""))) return true;
    if (/\b(built|run|made|founded|led|designed|created|developed|written|coded|started|owned)\s+by\s+(an?\s+|one\s+)?(\w+\s+){0,2}engineers?\b/i.test(p)) return true;
    if (firstPerson.test(p) && /\b(background|career|degree|years|day job|trained|training|experience|studied|work(ed)? in)\b/i.test(p) && /\bengineering\b/i.test(others(p))) return true;
    if (/\bengineering\s+(licen[cs]e|ticket|designation|credentials?)\b|\blicen[cs]e to practi[cs]e\b|\b(licen[cs]ed|registered) to practi[cs]e\b|\bpracti[cs]e engineering\b|\bpracti[cs]ing engineers?\b/i.test(p)) return true;
    if (/\blicen[cs]ed professional\b/i.test(p) && firstPerson.test(p)) return true;
    if (/\bdesign(s|ing)? buildings for a living\b/i.test(p)) return true;
    if (/\bPEng\b|\bPE\b(?!\s?(ratio|fund|firm|backed|pipe))/.test(p)) return true;
    const q = others(p);
    if (/^\s*(an?\s+)?(\w+\s+)?engineer\b/i.test(q)) return true;
    if (/\ban?\s+(\w+\s+)?engineer\b/i.test(q) && firstPerson.test(q)) return true;
    if (/\b(licen[cs]ed|registered|chartered)\s+engineers?\b/i.test(q)) return true;
    return false;
  };
  if (/\bEIT\b/.test(all)) out.push("Don't mention EIT or engineer-in-training. Leave Nic's credentials out.");
  if (parts.some(claim)) out.push("Never call Nic an engineer or a P.Eng.");
  const benign = (raw: string) => raw
    .replace(/\b(drawings?|plans?|sets?|submittals?|reports?)\s+(were|are|is|was|get|got)\s+(stamped|sealed|signed|certified)\s+by\s+(the|your|their)\s+(\w+'s\s+)?(\w+\s+)?engineers?(\s+of record)?\b/gi, "")
    .replace(/\b(your|their|the|\w+'s)\s+(\w+\s+){0,2}engineers?(\s+of record)?\s+(can\s+|will\s+|then\s+)?(stamps?|seals?|signs?( off)?|certif\w*)(\s+(on\s+)?(the|your|their|each|all|them|it))?(\s+(drawings?|plans?|sets?|permit sets?|submittals?|calcs?|calculations?|reports?))?/gi, "")
    .replace(/\bsealed\s+(bids?|tenders?|quotes?|proposals?|envelopes?|submissions?)\b|\bseal(s|ed|ing)? the deal\b|-stamp\w*|\btime\s?stamps?\b|\bstamp\w*\s+(each|every|the|an?)?\s*(invoice|email|entry|item|record|message|follow-up)s?\s+with\s+(the\s+)?(date|time)\b|\bsign(s|ing)? off with\b|\bsigns? off on nothing\b|\bcertified payroll\b|\b(leed|passive house|zero carbon)\b[^.?!;]{0,20}certif\w*|certif\w*[^.?!;]{0,20}\b(leed|passive house|zero carbon)\b|\blicen[cs]ed\s+(general\s+)?contractors?\b|\bengineered\s+(wood|timber|lumber|floor\w*|joists?)\b|\bsealants?\b|\b(b corp|leed|well|passive house|zero carbon|iso)\s+certif\w*|\bcertif\w*\s+as\s+an?\s+b corp\b|\b(oaa|architect\w*)\s+licen\w*|\blicen[cs]ed architect\w*|\b(steel\s+)?beam\s+(replacement|repairs?|scope|work|package)\b|\bstructural\s+(repairs?|rehabilitation|rehab|upgrades?|steel|work|package|scope|retrofits?|framing package)\b/gi, "");
  const STAMP = "(?<![-\\w])(?:stamp|stamps|stamped|stamping|seal|seals|sealed|sealing|sign(?:s|ed|ing)? off|certif(?:y|ies|ied|ying))\\b";
  const sealDocs = "drawings?|plans?|calcs?|calculations?|designs?|engineering|reports?|letters?|structur\\w*|submittals?|shop drawings?";
  const docSeal = new RegExp(`${STAMP}[^.?!;\\n]{0,40}\\b(${sealDocs})\\b|\\b(${sealDocs})\\b[^.?!;\\n]{0,30}(?<![-\\w])(stamped|sealed|signed off|certified)\\b|\\b(engineer'?s?|engineering|professional|PEng)\\s+(stamp|seal)s?\\b`, "i");
  const oursSeal = new RegExp(`\\b(i|i'll|i'd|i can|we|we'll|we'd|we can|nic|colateral|us|our)\\b(\\s+[\\w']+){0,3}\\s+${STAMP}|\\bmy\\s+(\\w+\\s+)?(stamp|seal)s?\\b|${STAMP}[^.?!;\\n]*\\b(or|and)\\s+(we|i|nic|colateral)\\b(\\s+(can|will|could|do))?`, "i");
  const sealHit = (raw: string) => {
    if (new RegExp(STAMP, "i").test(raw) && /\b(or|and|but)\s+(we|i|nic|colateral)\s+(can|will|could|would|do)(\s+(it|too|that))?\s*,?\s*$/i.test(raw)) return true;
    const p = benign(raw);
    if (oursSeal.test(p)) return true;
    if (!docSeal.test(p)) return false;
    return !/\b\w+'s\s+(\w+\s+)?engineers?\b|\b(your|their|the)\s+(\w+\s+)?engineers?\b|\bengineers?\s+of\s+record\b/i.test(p);
  };
  if (parts.some(sealHit)) out.push("Never mention stamping, sealing or certifying drawings.");
  const work = /\bengineering (services|work|design|designs|review|reviews|firm|company|consulting|calcs|calculations|support|analysis|advice|expertise)\b|\bstructural (design|engineering|review|calcs|calculations|drawings|analysis)\b|\b(check|review|verify)\w*\s+(your |their |the )?(structural |engineering )?(calcs|calculations|structural drawings|designs)\b|\b(we|i|colateral) (design|engineer|calculate|check)s? (your )?(structures|beams|foundations|buildings)\b/i;
  if (parts.some((p: string) => work.test(p.replace(negRe, "")))) out.push("Don't present CoLateral as engineering work.");
  const safe = (raw: string) => benign(raw).replace(negRe, "")
    .replace(/\bwe are not engineers\b|\bnot engineers\b/gi, "")
    .replace(/\b(?!nic's)\w+'s\s+(\w+\s+)?engineers?\b/gi, "")
    .replace(/\bengineers?\s+of\s+record\b/gi, "")
    .replace(/\b(an?\s+|the\s+|some\s+)?(\w+\s+)?engineers?\s+(from|at|on|in|with|for)\s+(your|their|the|a|an|each|every|this|that)\b/gi, "")
    .replace(/\bloop(ing)?\s+in\s+(an?\s+|the\s+|your\s+)?(\w+\s+)?engineers?\b/gi, "")
    .replace(/\b(your|their|his|her|its|the|other|with|hire|hiring|and|from|chase|chasing|chases|track|tracking|tracks|know how slow)\s+(an?\s+)?(\w+\s+){0,2}engineers?\b/gi, "")
    .replace(/\b(\w+\s+)?engineers\b/gi, "");
  const risky = (raw: string) => {
    const p = safe(raw);
    return /\bengineer\w*|ing[ée]nieur\w*|\bPEO\b|\bprofessional engineers ontario\b|\blicen[cs]\w*|\biron ring\b|\bstamp\w*|\bseal\w*|\bcertif\w*|\bbeams?\b|\bstructural\s+(guy|person|background|by training|side|world)\b|\bdesign(s|ing)?\s+(steel|concrete|wood|timber|masonry|foundations?|structures?)\b|\bsign(s|ed|ing)?\b(\s+\w+){0,2}\s+(drawings?|plans?|permit|set|calcs?)\b|\bstructur\w*|\bdesigner of record\b|\bapprov\w*(\s+\w+){0,3}\s+(drawings?|plans?|permits?|permit sets?|calcs?)\b|\bsigns? off on\s+(the\s+|your\s+|their\s+)?(framing|drawings?|designs?|structures?|plans?|calcs?|permits?|loads?|foundations?)\b|\bqualified to\b|\bin eng\b|\b(accredited|certified|licen[cs]ed|registered|chartered) professional\b/i.test(p) || /\bPEng\b|\bPE\b|\bEngr\b|\bEng\b|^\s*Ing\b|\bIng\.\s/.test(p);
  };
  if (!out.length && parts.some(risky)) out.push("Leave out engineering, licences, stamps and seals unless it is plainly about their engineer.");
  return out;
}

export function eitProblem(...texts: Array<string | undefined>): string | null {
  return eitProblems(texts.filter(Boolean).join("\n"))[0] ?? null;
}
