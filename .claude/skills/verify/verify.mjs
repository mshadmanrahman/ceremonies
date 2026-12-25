/**
 * Clicks through Ceremonies the way a team would: two people, two browsers, one retro, one estimate.
 * Usage (from the repo root): node .claude/skills/verify/verify.mjs
 *
 * Nothing here can reach live data. The room server and the site both get stand-in settings, and
 * "save this retro" lands on a small catcher inside this script instead of the real database.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { createRoomPass } from "../../../src/lib/room-pass.ts";

// Works from any folder: everything below runs from the repo root.
process.chdir(new URL("../../../", import.meta.url).pathname);

const WEB = 3461, ROOMS = 1961, CATCHER = 3462;
const BASE = `http://localhost:${WEB}`;
const tmp = mkdtempSync(join(tmpdir(), "ceremonies-verify-"));
const results = [];
const saves = [];
const estimateSaves = [];

async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`PASS  ${name}`); }
  catch (e) {
    results.push(false);
    console.log(`FAIL  ${name}\n      ${String(e.message).split("\n").slice(0, 3).join("\n      ")}`);
  }
}
const must = (ok, why) => { if (!ok) throw new Error(why); };

async function until(fn, why, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    if (await fn()) return;
  }
  throw new Error(why);
}

const catcher = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d)).on("end", () => {
    if (req.url === "/api/retros/save") saves.push(JSON.parse(body));
    if (req.url === "/api/estimation/save") estimateSaves.push(JSON.parse(body));
    res.setHeader("Content-Type", "application/json").end('{"retroId":"verify"}');
  });
});

const children = [];
function start(args, env) {
  const child = spawn("npx", args, { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  child.log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (child.log += d));
  children.push(child);
  return child;
}
async function ready(url, child) {
  await until(async () => {
    must(child.exitCode === null, `server stopped early:\n${child.log.slice(-600)}`);
    return fetch(url).then(() => true, () => false);
  }, `no answer from ${url}:\n${child.log.slice(-600)}`, 90_000);
}

let browser;
async function person(name, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  page.who = name; page.frames_ = []; page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => page.frames_.push(String(f.payload))));
  return page;
}
async function join_(page, button) {
  await page.getByPlaceholder("Your name").fill(page.who);
  await page.getByRole("button", { name: button }).click();
}
const click = (page, name) => page.getByRole("button", { name }).first().click();
const sees = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor();

const statesOf = (page) => page.frames_.flatMap((f) => { try { return [JSON.parse(f).state ?? {}]; } catch { return []; } });
/** Joins a room without a page, sending whatever key we like, and returns the first sync. */
function joinRaw(party, room, name, key) {
  return new Promise((ok, no) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ROOMS}/parties/${party}/${room}?${new URLSearchParams({ name, anonId: key })}`);
    const timer = setTimeout(() => { ws.close(); no(new Error(`${name} got no answer from the room`)); }, 10_000);
    ws.onmessage = (e) => {
      const d = JSON.parse(e.data);
      if (d.type === "sync") { clearTimeout(timer); ws.close(); ok(d); }
    };
  });
}
/** What Bob is told about Alice must not let him join as her. Her own key must. */
async function cannotPoseAs(alice, bob, party, keyName) {
  const room = new URL(alice.url()).pathname.split("/").pop();
  const key = await alice.evaluate((k) => localStorage.getItem(k), `${keyName}-${room}`);
  must(key, "Alice's browser has no private key for this room");
  must(!bob.frames_.some((f) => f.includes(key)), "Alice's private key was sent to Bob's browser");
  const shownId = statesOf(bob).flatMap((s) => s.participants ?? []).findLast((p) => p.name === "Alice")?.id;
  must(shownId, "Bob's browser was never told about Alice");
  const thief = await joinRaw(party, room, "Mallory", shownId);
  must(thief.you !== shownId, "joining with the id everyone sees made Mallory into Alice");
  must(thief.state.facilitatorId !== thief.you, "Mallory took over the room");
  const again = await joinRaw(party, room, "Alice", key);
  must(again.you === shownId, "Alice's own browser did not come back as Alice");
}

/** Join a fresh room, send some messages, and return what the room says last. */
async function talk(party, room, name, key, messages, query = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${ROOMS}/parties/${party}/${room}?${new URLSearchParams({ name, anonId: key, ...query })}`);
  const got = [];
  ws.onmessage = (e) => got.push(JSON.parse(e.data));
  try {
    await until(() => got.some((d) => d.type === "sync"), `${name} got no answer from the room`);
    const you = got.find((d) => d.type === "sync").you;
    for (const m of messages) ws.send(JSON.stringify(m));
    ws.send('{"type":"PING"}');
    if (party === "retro") await until(() => got.some((d) => d.type === "pong"), `${name} got no reply`);
    else await until(() => got.some((d) => d.type === "save_result"), `${name}'s save got no reply`);
    return { you, state: got.findLast((d) => d.state).state };
  } finally { ws.close(); }
}
const pass = (party, room, user, now) => ({ type: "IDENTIFY", pass: createRoomPass("verify", party, room, user, now) });
const START = { type: "START_RETRO", facilitatorId: "x" };

try {
  await new Promise((ok, no) => catcher.once("error", no).listen(CATCHER, ok));
  const envFile = join(tmp, "rooms.env");
  writeFileSync(envFile, `INTERNAL_API_SECRET=verify\nNEXT_PUBLIC_APP_URL=http://localhost:${CATCHER}\n`);
  const rooms = start(["wrangler", "dev", "--port", ROOMS, "--inspector-port", "0", "--env-file", envFile,
    "--var", `NEXT_PUBLIC_APP_URL:http://localhost:${CATCHER}`, "--persist-to", join(tmp, "state")]);
  const web = start(["next", "dev", "-p", WEB], {
    NEXT_PUBLIC_PARTYKIT_HOST: `127.0.0.1:${ROOMS}`, INTERNAL_API_SECRET: "verify",
    DATABASE_URL: "postgresql://verify:verify@verify.invalid/verify",
  });
  await Promise.all([ready(`http://127.0.0.1:${ROOMS}/`, rooms), ready(`${BASE}/robots.txt`, web)]);

  // Falls back to installed Chrome when this Playwright version has no browser downloaded.
  browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
  const alice = await person("Alice", false);
  const bob = await person("Bob", true);

  // ── Retro ──
  await check("Retro: Alice starts from the home page and Bob joins by link on a phone", async () => {
    await alice.goto(BASE, { timeout: 60_000 });
    await alice.getByRole("link", { name: "Run a retro" }).click();
    await alice.waitForURL(/\/retro\/\w+/, { timeout: 60_000 });
    await bob.goto(alice.url(), { timeout: 60_000 });
    await join_(alice, "Join retro");
    await sees(alice, "Alice");
    await join_(bob, "Join retro");
    await sees(alice, "Bob"); await sees(bob, "Alice");
  });
  await check("Retro: both add a card", async () => {
    await click(alice, "Start retro");
    for (const p of [alice, bob]) {
      await p.getByPlaceholder(/What made you/).fill(`${p.who} card about deploys`);
      await click(p, "Add card");
      await sees(p, `${p.who} card about deploys`);
    }
  });
  await check("Retro: nobody can tell who wrote a card, even from the raw messages", async () => {
    const states = bob.frames_.flatMap((f) => { try { return [JSON.parse(f).state ?? {}]; } catch { return []; } });
    const last = states.filter((s) => s.cards?.length).at(-1);
    must(last, "Bob's browser received no cards");
    const known = (state, except) => state.cards.map((c) => state.participants.find((p) => p.id === c.anonymousId)?.name).filter((n) => n && n !== except);
    must(!known(last, "Bob").length, `Bob's browser was sent the author of a card by: ${known(last, "Bob")}`);
    const open = await fetch(`http://127.0.0.1:${ROOMS}/parties/retro/${new URL(alice.url()).pathname.split("/").pop()}`).then((r) => r.json());
    must(open.cards?.length === 2, "the room address did not return the two cards");
    must(!known(open).length, `the room's web address gives away the authors: ${known(open)}`);
  });
  await check("Retro: nobody can join as Alice with the id they see, but her own browser can", async () => {
    await cannotPoseAs(alice, bob, "retro", "retro-anon");
    must(!statesOf(bob).some((s) => s.createdBy), "Bob's browser was sent the creator's account id");
  });
  await check("Retro: the room says someone is typing, never who", async () => {
    const msgs = bob.frames_.flatMap((f) => { try { return [JSON.parse(f)]; } catch { return []; } });
    const typing = msgs.filter((m) => m.type === "typing_update").flatMap((m) => m.participantIds);
    must(typing.length, "Bob was never told that someone is typing");
    const people = new Set(msgs.flatMap((m) => m.state?.participants ?? []).map((p) => p.id));
    must(!typing.some((id) => people.has(id)), "Bob's browser was told who is typing");
  });
  await check("Retro: group, vote, discuss, add an action, close", async () => {
    await click(alice, /Move to grouping|Start grouping|grouping/i);
    await click(alice, "Move to labeling");
    await click(alice, "Move to voting");
    for (const p of [alice, bob]) {
      const add = p.getByRole("button", { name: "Add vote" });
      await add.first().waitFor();
      // The button disappears once someone has used all their votes.
      for (let i = 0; i < 12 && (await add.count()) && (await add.first().isEnabled({ timeout: 1000 }).catch(() => false)); i++) { await add.first().click(); await p.waitForTimeout(200); }
    }
    await click(alice, "Start discussion");
    const box = alice.getByPlaceholder("Add an action item...").first();
    await box.fill("Write the deploy checklist"); await box.press("Enter");
    await sees(bob, "Write the deploy checklist");
    await click(alice, "Close retro");
    await sees(bob, /Write the deploy checklist/);
  });
  await check("Retro: nobody can tell who voted for what, even from the raw messages", async () => {
    const states = bob.frames_.flatMap((f) => { try { return [JSON.parse(f).state ?? {}]; } catch { return []; } }).filter((s) => s.votes?.length);
    must(states.length, "Bob's browser received no votes");
    for (const s of states) {
      const me = s.participants.find((p) => p.name === "Bob")?.id;
      must(!s.votes.some((v) => v.odiedId && v.odiedId !== me && v.groupId), "Bob's browser was sent another person's vote");
    }
    must(states.at(-1).groups.some((g) => g.voteCount > 0), "the totals never reached Bob");
  });
  await check("Retro: a signed-out facilitator is offered an account, nobody else is, and nothing is saved yet", async () => {
    await sees(alice, "This retro isn't saved yet");
    for (const name of ["Create account and save", "I have an account"]) must(await alice.getByRole("button", { name }).isVisible(), `Alice has no "${name}" button`);
    await alice.waitForTimeout(1000);
    must(!(await bob.getByText(/isn't saved yet|Create account and save|Save to history/).count()), "Bob was offered the save");
    must(saves.length === 0, `a signed-out retro was saved ${saves.length} times`);
  });
  await check("Retro: it saves once, whole, when the facilitator signs in, and never for a guest", async () => {
    const room = new URL(alice.url()).pathname.split("/").pop();
    const keyOf = (page) => page.evaluate((k) => localStorage.getItem(k), `retro-anon-${room}`);
    await talk("retro", room, "Bob", await keyOf(bob), [pass("retro", room, "user_bob")]);
    await alice.waitForTimeout(1000);
    must(saves.length === 0, "a signed-in guest saved Alice's retro");
    const signedIn = [pass("retro", room, "user_alice")];
    await talk("retro", room, "Alice", await keyOf(alice), signedIn);
    await until(() => saves.length > 0, "nothing was saved after Alice signed in");
    await until(() => statesOf(alice).at(-1)?.saved, "the room never said it was saved");
    await talk("retro", room, "Alice", await keyOf(alice), signedIn);
    await alice.waitForTimeout(1000);
    must(saves.length === 1, `the retro was saved ${saves.length} times`);
    must(saves[0].createdBy === "user_alice", `saved under ${saves[0].createdBy}`);
    const sent = JSON.stringify(saves[0].state);
    for (const text of ["Alice card about deploys", "Bob card about deploys", "Write the deploy checklist"]) must(sent.includes(text), `missing from the save: ${text}`);
  });

  // ── Search pages ──
  await check("Search pages: each explains its tool and opens a new room", async () => {
    for (const [path, button, room] of [["/retrospective-tool", "Run a retro", "retro"], ["/planning-poker", "Start estimating", "estimation"]]) {
      const res = await bob.goto(`${BASE}${path}`, { timeout: 60_000 });
      must(res.status() === 200, `${path} answered ${res.status()}`);
      const link = bob.getByRole("link", { name: button });
      const first = await link.getAttribute("href");
      must(first.startsWith(`/${room}/`), `${path} opens ${first}`);
      const extra = await bob.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      must(extra <= 0, `${path} is ${extra}px too wide on a phone`);
      await bob.reload();
      must((await link.getAttribute("href")) !== first, `${path} gives every visitor the same room`);
    }
  });

  await check("A team's last retro is not readable without signing in", async () => {
    const res = await fetch(`${BASE}/api/retros/previous-actions?teamId=00000000-0000-4000-8000-000000000000`);
    must(res.status === 401, `a signed-out visitor got ${res.status}, expected 401`);
  });

  await check("Retro: only a pass signed by the site makes someone the creator", async () => {
    const room = `verify-creator-${Date.now().toString(36)}`;
    const alice1 = await talk("retro", room, "Alice", "alice-laptop", [pass("retro", room, "user_alice"), START]);
    must(alice1.state.phase === "writing", "Alice's retro did not start");
    const [user, expiry, sig] = pass("retro", room, "user_mallory").pass.split(".");
    const fakes = {
      "the account id in the link": [[], { userId: "user_alice" }],
      "the account id as a pass": [[{ type: "IDENTIFY", pass: "user_alice" }]],
      "her own pass with Alice's id": [[{ type: "IDENTIFY", pass: [Buffer.from("user_alice").toString("base64url"), expiry, sig].join(".") }]],
      "her own pass": [[{ type: "IDENTIFY", pass: [user, expiry, sig].join(".") }]],
      "Alice's pass for another room": [[pass("retro", "another-room", "user_alice")]],
      "Alice's pass for an estimate": [[pass("estimation", room, "user_alice")]],
      "Alice's expired pass": [[pass("retro", room, "user_alice", Date.now() - 120_000)]],
    };
    for (const [how, [messages, query]] of Object.entries(fakes)) {
      const m = await talk("retro", room, "Mallory", `mallory-${how}`, messages, query);
      must(m.state.facilitatorId === alice1.you, `Mallory took over the room with ${how}`);
    }
    const alice2 = await talk("retro", room, "Alice", "alice-phone", [pass("retro", room, "user_alice")]);
    must(alice2.state.facilitatorId === alice2.you, "Alice could not take her room back on another device");
  });
  await check("Saves: the owner is the proven account, never one the browser names", async () => {
    const owner = async (name, messages) => {
      const room = `verify-owner-${name}-${Date.now().toString(36)}`;
      const n = saves.length, m = estimateSaves.length;
      const me = [{ ...START, createdBy: "user_victim" }, ...["grouping", "voting", "discussing", "closed"].map(() => ({ type: "ADVANCE_PHASE", facilitatorId: "x" })), { type: "CLOSE_RETRO", facilitatorId: "x" }];
      await talk("retro", room, name, name, [...messages("retro", room), ...me]);
      if (name === "member") await until(() => saves.length > n, "a signed-in facilitator's retro was not saved");
      else await new Promise((ok) => setTimeout(ok, 1000));
      await talk("main", room, name, name, [...messages("estimation", room), { type: "SAVE_SESSION", teamId: "", clerkUserId: "user_victim" }]);
      must(estimateSaves.length > m, `${name}'s estimate was not saved`);
      return [saves[n]?.createdBy, estimateSaves.at(-1).createdBy];
    };
    const guest = await owner("guest", () => []);
    must(guest[0] === undefined, `a signed-out facilitator's retro was saved under: ${guest[0]}`);
    must(!guest.includes("user_victim"), `a guest saved a session as someone else: ${guest}`);
    const signedIn = await owner("member", (party, room) => [pass(party, room, "user_member")]);
    must(signedIn.every((o) => o === "user_member"), `a signed-in person's sessions were saved under: ${signedIn}`);
  });
  await check("Saves: the site refuses a retro with no account, or without the room server's secret", async () => {
    const post = (secret) => fetch(`${BASE}/api/retros/save`, { method: "POST", headers: { "Content-Type": "application/json", "X-Internal-Secret": secret }, body: JSON.stringify({ roomCode: "verify", state: {} }) });
    const [guest, stranger] = [await post("verify"), await post("wrong")];
    must(guest.status === 400, `a save with no account got ${guest.status}, expected 400`);
    must(stranger.status === 401, `a save with the wrong secret got ${stranger.status}, expected 401`);
  });
  await check("A pass is only given to someone who is signed in", async () => {
    const res = await fetch(`${BASE}/api/room-pass?party=retro&room=verify`);
    must(res.status === 401, `a signed-out visitor got ${res.status}, expected 401`);
  });

  // ── Estimation ──
  await check("Estimate: votes stay hidden until the reveal, then both see them", async () => {
    await alice.goto(BASE);
    await alice.getByRole("link", { name: "Start estimating" }).first().click();
    await alice.waitForURL(/\/estimation\/\w+/, { timeout: 60_000 });
    await bob.goto(alice.url(), { timeout: 60_000 });
    await join_(alice, "Join room"); await sees(alice, /^1 player$/);
    await join_(bob, "Join room"); await sees(alice, /^2 players$/);
    await alice.getByPlaceholder(/INS-1234/).fill("INS-1234");
    await click(alice, "Start");
    await sees(alice, "Bob");
    const pick = (p, n) => p.getByRole("button", { name: n, exact: true }).click();
    await pick(alice, "5");
    await until(() => bob.frames_.some((f) => { try { return JSON.parse(f).state?.votes?.length; } catch { return false; } }), "Bob was never told that Alice voted");
    const seen = bob.frames_.map((f) => { try { return JSON.parse(f).state; } catch { return null; } }).filter((s) => s?.votes?.length);
    must(seen.length, "Bob was never told that Alice voted");
    must(!seen.some((s) => s.phase === "voting" && s.votes.some((v) => String(v.value) === "5")), "Alice's vote reached Bob's browser before the reveal");
    await pick(bob, "8");
    await click(alice, "Reveal cards");
    for (const p of [alice, bob]) await until(async () => { const t = await p.locator(".card-flip-inner.flipped").allInnerTexts(); return t.join().includes("5") && t.join().includes("8"); }, `${p.who} did not see both votes after the reveal`);
  });
  await check("Estimate: nobody can join as Alice with the id they see, but her own browser can", async () => {
    await cannotPoseAs(alice, bob, "main", "estimation-anon");
  });
  await check("No page errors, and the phone never scrolls sideways", async () => {
    must(![...alice.errors, ...bob.errors].length, [...alice.errors, ...bob.errors].join(" | "));
    const extra = await bob.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    must(extra <= 0, `phone page is ${extra}px too wide`);
  });
} catch (e) {
  results.push(false);
  console.log(`FAIL  could not finish: ${e.message}`);
} finally {
  await browser?.close();
  for (const c of children) { try { process.kill(-c.pid, "SIGTERM"); } catch { /* already gone */ } }
  catcher.close();
  rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
