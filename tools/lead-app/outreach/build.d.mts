export function loadExamples(): Promise<{ architect: Record<string, unknown>; gc: Record<string, unknown> }>;
export function buildEditor(): Promise<string>;
export function buildExport(doc: Record<string, unknown>): string;
export function buildExportFragment(doc: Record<string, unknown>): string;
export function loadCandidates(sources?: unknown): Promise<{ architect: Record<string, string>[]; gc: Record<string, string>[] }>;
