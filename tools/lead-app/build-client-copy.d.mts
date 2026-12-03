export type ClientProfile = Record<string, unknown> & { clientId?: string; niche?: string; region?: string };
export const OWNER_ONLY_PATTERN: RegExp;
export const REQUIRED_PROFILE: string[];
export function validateProfile(profile: ClientProfile): string[];
export function sharedPack(profile: ClientProfile, registry?: ClientProfile[], options?: { disclosed?: boolean }): string[];
export function buildClientCopy(source: string, profile: ClientProfile, options?: { registry?: ClientProfile[]; disclosed?: boolean }): string;
