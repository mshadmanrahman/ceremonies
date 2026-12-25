/**
 * The private key this browser uses to rejoin a room as the same person.
 * getRandomValues, unlike randomUUID, also works over plain http on a LAN.
 */
export function createParticipantKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
