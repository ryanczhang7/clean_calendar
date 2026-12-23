// The service-role check of the functions no browser calls (CAL-028, moved
// here by CAL-177). The gateway (`verify_jwt = true`) has already verified the
// token's signature; this only reads its role.

import { bearer } from "./owner.ts";

function base64UrlDecode(segment: string): string {
  const b64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** A bearer JWT whose payload's `role` is exactly `service_role`. No signature check: the gateway did it. */
export function isServiceRole(req: Request): boolean {
  const header = bearer(req);
  if (header === null) return false;
  const token = header.replace(/^Bearer\s+/i, "").trim();
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const claims: unknown = JSON.parse(base64UrlDecode(parts[1]!));
    return typeof claims === "object" && claims !== null &&
      !Array.isArray(claims) &&
      (claims as Record<string, unknown>).role === "service_role";
  } catch {
    return false;
  }
}
