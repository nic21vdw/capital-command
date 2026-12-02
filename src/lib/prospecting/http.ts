import { NextRequest, NextResponse } from "next/server";
import { allowsRequestOrigin } from "@/lib/request-origin";

export function failure(error: unknown, status = 500) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
}

export function refuseForeignOrigin(request: NextRequest) {
  return allowsRequestOrigin(request) ? null : NextResponse.json({ error: "Client Discovery can only be changed from this app." }, { status: 403 });
}

export async function jsonBody<T = Record<string, unknown>>(request: NextRequest): Promise<T | null> {
  return (await request.json().catch(() => null)) as T | null;
}

export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}
