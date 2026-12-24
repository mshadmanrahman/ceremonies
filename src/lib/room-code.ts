/** A short random code for a new room's address. */
export function roomCode(): string {
  return Math.random().toString(36).slice(2, 8);
}
