import { createHmac, randomUUID } from "node:crypto";

/**
 * Participant identity.
 *
 * Each browser holds a private key and sends it when it connects. Everyone else
 * only ever sees the public id made from it, so an id seen in room state can't
 * be used to connect as that person. The salt is random per room, stays in
 * storage and is never sent to a client.
 */

const SALT_KEY = "identity:salt";
const PUBLIC_PREFIX = "p_";

export async function loadSalt(storage: DurableObjectStorage): Promise<string> {
  const saved = await storage.get<string>(SALT_KEY);
  if (saved) return saved;
  const salt = randomUUID();
  await storage.put(SALT_KEY, salt);
  return salt;
}

/** Always hashes, even a value that already looks public: that is what stops reuse. */
export function publicIdFor(privateKey: string, salt: string): string {
  const digest = createHmac("sha256", salt).update(privateKey).digest("hex");
  return PUBLIC_PREFIX + digest.slice(0, 32);
}

/** For ids in rooms saved before public ids existed. Empty and public ids are kept. */
export function migrateId(id: string, salt: string): string {
  return !id || id.startsWith(PUBLIC_PREFIX) ? id : publicIdFor(id, salt);
}
