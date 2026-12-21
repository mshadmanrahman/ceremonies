#!/usr/bin/env node
/**
 * Makes sure Sentry emails on every new or returning error in the ceremonies project.
 *
 * Why: out of the box the project only alerts on issues Sentry rates high priority.
 * A Clerk script-load error ran 11 times up to 2026-12-14 and nobody was told.
 *
 * What it manages: one Sentry alert (a "workflow" in Sentry's API) named below,
 * attached to the project's Issue Stream monitor:
 *   when:   a new issue is first seen, or a resolved issue comes back
 *   then:   email the issue owners, falling back to every active member
 *   at most once per issue every 30 minutes
 * Nothing else in Sentry is read for writing, changed or deleted.
 *
 * Dry run by default: prints what exists and what it would create.
 *   node scripts/sentry-error-alert.mjs           # dry run
 *   node scripts/sentry-error-alert.mjs --apply   # create it if missing
 * Needs SENTRY_AUTH_TOKEN and SENTRY_ORG (see .env.example). SENTRY_PROJECT defaults to "ceremonies".
 * Undo: delete the alert named below in Sentry > Alerts, or DELETE /organizations/{org}/workflows/{id}/.
 */
const NAME = "Email on every new or returning error";
const token = process.env.SENTRY_AUTH_TOKEN;
const org = process.env.SENTRY_ORG;
const project = process.env.SENTRY_PROJECT || "ceremonies";
const apply = process.argv.includes("--apply");
if (!token || !org) {
  console.error("SENTRY_AUTH_TOKEN and SENTRY_ORG must be set");
  process.exit(2);
}

async function api(path, init = {}) {
  const res = await fetch(`https://sentry.io/api/0${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const proj = await api(`/projects/${org}/${project}/`);
const detectors = await api(`/organizations/${org}/detectors/?project=${proj.id}`);
const stream = detectors.find((d) => d.type === "issue_stream");
if (!stream) {
  console.error(`no Issue Stream monitor on project ${project}; detectors: ${detectors.map((d) => d.type).join(", ")}`);
  process.exit(2);
}

const workflows = await api(`/organizations/${org}/workflows/`);
for (const w of workflows) {
  const conds = w.triggers?.conditions?.map((c) => c.type).join(", ") ?? "";
  console.log(`exists: "${w.name}" (${w.enabled ? "on" : "off"}) when [${conds}] monitors [${w.detectorIds?.join(", ")}]`);
}
const existing = workflows.find((w) => w.name === NAME);
if (existing) {
  console.log(`\nOK: "${NAME}" already exists (id ${existing.id}, ${existing.enabled ? "on" : "off"}). Nothing to do.`);
  process.exit(0);
}

const body = {
  name: NAME,
  enabled: true,
  environment: null,
  config: { frequency: 30 },
  triggers: {
    logicType: "any-short",
    conditions: [
      { type: "first_seen_event", comparison: true, conditionResult: true },
      { type: "regression_event", comparison: true, conditionResult: true },
    ],
    actions: [],
  },
  actionFilters: [
    {
      logicType: "any-short",
      conditions: [],
      actions: [
        {
          type: "email",
          integrationId: null,
          data: { fallthroughType: "ActiveMembers" },
          config: { targetType: "issue_owners", targetIdentifier: null },
        },
      ],
    },
  ],
  detectorIds: [stream.id],
};

if (!apply) {
  console.log(`\nDRY RUN: would create "${NAME}" on monitor ${stream.id} (${stream.name}):\n${JSON.stringify(body, null, 2)}`);
  console.log("\nRun with --apply to create it.");
  process.exit(0);
}
const created = await api(`/organizations/${org}/workflows/`, { method: "POST", body: JSON.stringify(body) });
console.log(`CREATED: "${created.name}" id ${created.id}, enabled ${created.enabled}, monitors [${created.detectorIds}]`);
