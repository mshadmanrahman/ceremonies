/**
 * Regression: facilitator must not move to whoever reconnects first after all
 * sockets drop (retro b4xnde, 2026-09-24). Usage: node tests/retro-facilitator-hijack.mjs [host]
 * The room must run with the same INTERNAL_API_SECRET as this script (default "verify").
 */
import { createRoomPass } from "../src/lib/room-pass.ts";
const SECRET = process.env.INTERNAL_API_SECRET || "verify";
const HOST = process.argv[2] || "127.0.0.1:1999";
const ROOM = `hijack-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The room shows everyone a public id made from the private key, so learn it from the sync.
const ids = {}; const id = (key) => ids[key];
function join(name, anonId, userId) {
  const qs = new URLSearchParams({ name, anonId });
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://${HOST}/parties/retro/${ROOM}?${qs}`);
    const c = { ws, state: null };
    ws.addEventListener("message", (e) => { const d = JSON.parse(e.data); if (d.state) c.state = d.state; if (d.type === "sync") { c.id = ids[anonId] = d.you; if (userId) ws.send(JSON.stringify({ type: "IDENTIFY", pass: createRoomPass(SECRET, "retro", ROOM, userId) })); res(c); } });
    ws.addEventListener("error", rej);
  });
}
const close = async (c) => { c.ws.close(); await sleep(400); };
let pass = true; const check = (n, ok) => { console.log(`${ok ? "PASS" : "FAIL"}: ${n}`); pass &&= ok; };
let shadman = await join("Shadman", "anon-shadman", "user_creator");
shadman.ws.send(JSON.stringify({ type: "START_RETRO", facilitatorId: shadman.id, teamId: "" }));
await sleep(300);
let katja = await join("Katja", "anon-katja", "user_katja");
await sleep(300);
check("Shadman is facilitator at start", katja.state.facilitatorId === id("anon-shadman"));
// Everyone drops at once, Katja reconnects first
await close(shadman); await close(katja);
katja = await join("Katja", "anon-katja", "user_katja"); await sleep(300);
check("Katja reconnecting first does NOT take facilitator", katja.state.facilitatorId === id("anon-shadman"));
shadman = await join("Shadman", "anon-shadman", "user_creator"); await sleep(300);
check("Shadman still facilitator after reconnect", shadman.state.facilitatorId === id("anon-shadman"));
// Creator on a new device (different anonId) can reclaim
await close(shadman);
const shadman2 = await join("Shadman", "anon-shadman-laptop2", "user_creator"); await sleep(300);
check("Creator on another device reclaims", shadman2.state.facilitatorId === id("anon-shadman-laptop2"));
// Explicit transfer is respected
shadman2.ws.send(JSON.stringify({ type: "TRANSFER_FACILITATION", targetId: id("anon-katja"), facilitatorId: shadman2.id })); await sleep(300);
await close(shadman2);
const shadman3 = await join("Shadman", "anon-shadman", "user_creator"); await sleep(300);
check("After explicit transfer, creator does not snatch it back", shadman3.state.facilitatorId === id("anon-katja"));
katja.ws.close(); shadman3.ws.close();
console.log(pass ? "RESULT: ALL PASS" : "RESULT: FAILURES"); process.exit(pass ? 0 : 1);
