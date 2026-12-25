import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A short-lived note from the site to a live room: "this browser is signed in
 * as this account". Rooms can't read a Clerk session, and an account id typed by
 * a browser proves nothing, so the site signs it and the room checks the signature.
 *
 * Each pass works for one room and expires quickly.
 */

export type RoomParty = "retro" | "estimation";

const LIFETIME_MS = 60_000;

function signature(
  secret: string,
  party: RoomParty,
  room: string,
  userId: string,
  expiresAt: number,
): Buffer {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["room-pass:v1", party, room, userId, expiresAt]))
    .digest();
}

export function createRoomPass(
  secret: string | undefined,
  party: RoomParty,
  room: string,
  userId: string,
  now = Date.now(),
): string {
  if (!secret) throw new Error("INTERNAL_API_SECRET is not set");
  const expiresAt = now + LIFETIME_MS;
  const sig = signature(secret, party, room, userId, expiresAt);
  return [
    Buffer.from(userId).toString("base64url"),
    expiresAt,
    sig.toString("base64url"),
  ].join(".");
}

/** The account id a pass proves, or null when it proves nothing. */
export function readRoomPass(
  secret: string | undefined,
  party: RoomParty,
  room: string,
  pass: unknown,
  now = Date.now(),
): string | null {
  if (!secret || typeof pass !== "string") return null;
  const [user, expiry, sig, ...rest] = pass.split(".");
  if (!user || !expiry || !sig || rest.length > 0) return null;

  const expiresAt = Number(expiry);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;

  const userId = Buffer.from(user, "base64url").toString();
  const expected = signature(secret, party, room, userId, expiresAt);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return userId;
}
