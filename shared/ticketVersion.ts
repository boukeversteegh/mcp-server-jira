import { createHash } from "node:crypto";
import { Version3Client } from "jira.js";
import { canonical, contentVersion } from "./contentVersion.js";
import { convertADFToMarkdown, formatFieldValue } from "./helpers.js";

/**
 * Ticket version: the lock for add-comment.
 *
 * A new comment is a reaction to the whole ticket, so it must be based on the latest state of
 * all of it: the description, every comment, and the fields and status. The content versions in
 * contentVersion.ts cover one piece each and keep guarding the overwrites (update-description,
 * update-comment); the ticket version combines them with the fields into one token that
 * get-ticket-details reports and add-comment requires.
 *
 * Like the content versions it is a hash of the content, not Jira's `updated` timestamp. It must
 * be the same for two reads of an unchanged ticket, so fields that move without anyone changing
 * the ticket are left out — see EXCLUDED_FIELDS and EXCLUDED_FIELD_TYPES.
 */

/**
 * System fields that are not part of the ticket version, with the reason. A field belongs here
 * when its value changes without a substantive change to the ticket, or when it is covered
 * separately.
 */
export const EXCLUDED_FIELDS: Record<string, string> = {
  description: "covered separately, as the description's content version",
  comment:
    "covered separately: every comment is fetched (all pages) and hashed by id and body",
  updated: "moves on every change, including the excluded ones",
  lastViewed: "set whenever the requesting user opens the ticket",
  watches: "watching is not a change to the ticket",
  votes: "voting is not a change to the ticket",
  worklog: "time logging, not ticket content",
  timetracking: "aggregate of the time-logging fields",
  timespent: "moves when time is logged",
  aggregatetimespent: "moves when time is logged, also on sub-tasks",
  timeestimate: "remaining estimate, moves when time is logged",
  aggregatetimeestimate: "remaining estimate including sub-tasks",
  aggregatetimeoriginalestimate: "sum over sub-tasks",
  progress: "derived from logged time",
  aggregateprogress: "derived from logged time, also on sub-tasks",
  workratio: "derived from logged time",
  statuscategorychangedate: "derived from status, which is included",
};

/**
 * Custom field types (`schema.custom`, or `schema.type` where Jira reports the type there) that
 * are not part of the ticket version, with the reason.
 */
export const EXCLUDED_FIELD_TYPES: Record<string, string> = {
  "com.atlassian.servicedesk:sd-sla-field":
    "SLA timers: a running cycle reports its elapsed and remaining time, which differs on every read",
  "sd-servicelevelagreement":
    "SLA timers (same as sd-sla-field, as reported in schema.type)",
  "com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf":
    "Development panel summary: a serialized Java object whose identity hash differs on every read, and which moves with builds and branches",
  "com.pyxis.greenhopper.jira:gh-lexo-rank":
    "Rank: moves when the board is reordered",
  "com.atlassian.jira.ext.charting:timeinstatus":
    "[CHART] Time in Status: derived from status changes",
  "com.atlassian.jira.ext.charting:firstresponsedate":
    "[CHART] Date of First Response: derived from comments",
};

/**
 * Keys dropped anywhere inside a field value: links and icons that identify the same thing in
 * another way and are not content.
 */
const DROPPED_KEYS = new Set(["self", "avatarUrls", "iconUrl", "_links"]);

export interface FieldInfo {
  name?: string;
  custom?: string;
  type?: string;
}

export interface CommentState {
  id: string;
  hash: string;
  author: string;
  created?: string;
  updated?: string;
  preview: string;
}

export interface FieldState {
  name: string;
  hash: string;
  display: string;
}

export interface TicketSnapshot {
  issueKey: string;
  version: string;
  description: string;
  comments: CommentState[];
  fields: Record<string, FieldState>;
}

/** Why a field is left out of the ticket version, or null when it is included. */
export function exclusionReason(
  fieldId: string,
  info?: FieldInfo,
): string | null {
  if (EXCLUDED_FIELDS[fieldId]) return EXCLUDED_FIELDS[fieldId];
  if (info?.custom && EXCLUDED_FIELD_TYPES[info.custom])
    return EXCLUDED_FIELD_TYPES[info.custom];
  if (info?.type && EXCLUDED_FIELD_TYPES[info.type])
    return EXCLUDED_FIELD_TYPES[info.type];
  return null;
}

/**
 * Reduce a field value to what identifies its content: users by account ID, referenced issues by
 * key (their status and summary belong to the other ticket), without self links and icons.
 */
export function normalizeFieldValue(value: any): any {
  if (value === null || typeof value !== "object") return value ?? null;
  if (Array.isArray(value)) return value.map(normalizeFieldValue);
  if (typeof value.accountId === "string") return `user:${value.accountId}`;
  if (
    typeof value.key === "string" &&
    value.fields &&
    typeof value.fields === "object"
  )
    return `issue:${value.key}`;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROPPED_KEYS.has(k)) continue;
    out[k] = normalizeFieldValue(v);
  }
  return out;
}

function hash(value: any): string {
  return createHash("sha256")
    .update(canonical(value))
    .digest("hex")
    .slice(0, 12);
}

function oneLine(text: string, max = 100): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function commentState(comment: any): CommentState {
  const body = comment?.body ?? null;
  const text =
    typeof body === "string" ? body : body ? convertADFToMarkdown(body) : "";
  return {
    id: String(comment?.id),
    // The visibility restriction is part of what was said to whom.
    hash: hash({ body, visibility: comment?.visibility ?? null }),
    author: comment?.author?.displayName || "Unknown user",
    created: comment?.created,
    updated: comment?.updated,
    preview: oneLine(text),
  };
}

function fieldDisplay(value: any): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (typeof value.name === "string") return oneLine(value.name);
    if (typeof value.value === "string") return oneLine(value.value);
    if (typeof value.key === "string") return value.key;
  }
  if (Array.isArray(value) && value.length === 0) return "Not set";
  if (Array.isArray(value)) return oneLine(value.map(fieldDisplay).join(", "));
  return oneLine(formatFieldValue(value));
}

function isEmpty(value: any): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0) ||
    value === ""
  );
}

/**
 * Build the snapshot of a ticket from its fields (as returned with `fields=*all`) and the complete
 * list of its comments. `catalog` maps field IDs to their name and type, from GET /field.
 */
export function buildTicketSnapshot(
  issueKey: string,
  fields: Record<string, any>,
  comments: any[],
  catalog: Map<string, FieldInfo> = new Map(),
): TicketSnapshot {
  const description = contentVersion(fields?.description ?? null);
  const commentStates = comments.map(commentState).sort(byId);

  const fieldStates: Record<string, FieldState> = {};
  for (const [id, value] of Object.entries(fields ?? {})) {
    const info = catalog.get(id);
    if (exclusionReason(id, info)) continue;
    // An empty field and an absent field are the same state: Jira omits or nulls them variously.
    if (isEmpty(value)) continue;
    fieldStates[id] = {
      name: info?.name || id,
      hash: hash(normalizeFieldValue(value)),
      display: fieldDisplay(value),
    };
  }

  return withVersion({
    issueKey,
    description,
    comments: commentStates,
    fields: fieldStates,
  });
}

function byId(a: CommentState, b: CommentState): number {
  return Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);
}

function withVersion(parts: Omit<TicketSnapshot, "version">): TicketSnapshot {
  const digest = hash({
    issueKey: parts.issueKey,
    description: parts.description,
    comments: parts.comments.map((c) => [c.id, c.hash]),
    fields: Object.fromEntries(
      Object.entries(parts.fields).map(([id, f]) => [id, f.hash]),
    ),
  });
  return { ...parts, version: `t1-${digest}` };
}

/** The snapshot after one comment was added to it, without reading the ticket again. */
export function withAddedComment(
  snapshot: TicketSnapshot,
  comment: any,
): TicketSnapshot {
  // Derived from the checked snapshot rather than by re-reading Jira: a change made by someone else
  // between the check and the post must not be folded into a version the caller never saw.
  const comments = [
    ...snapshot.comments.filter((c) => c.id !== String(comment?.id)),
    commentState(comment),
  ].sort(byId);
  return withVersion({ ...snapshot, comments });
}

/** Human-readable list of what changed between two snapshots of the same ticket. */
export function describeChanges(
  before: TicketSnapshot,
  after: TicketSnapshot,
): string[] {
  const lines: string[] = [];
  const beforeComments = new Map(before.comments.map((c) => [c.id, c]));
  const afterComments = new Map(after.comments.map((c) => [c.id, c]));

  for (const c of after.comments) {
    const old = beforeComments.get(c.id);
    if (!old)
      lines.push(
        `New comment by ${c.author} at ${c.created ?? "unknown time"} (ID ${c.id}): ${c.preview}`,
      );
    else if (old.hash !== c.hash)
      lines.push(
        `Comment ${c.id} by ${c.author} was edited at ${c.updated ?? "unknown time"}: ${c.preview}`,
      );
  }
  for (const c of before.comments) {
    if (!afterComments.has(c.id))
      lines.push(`Comment ${c.id} by ${c.author} was deleted`);
  }

  if (before.description !== after.description)
    lines.push("The description changed");

  const ids = new Set([
    ...Object.keys(before.fields),
    ...Object.keys(after.fields),
  ]);
  for (const id of [...ids].sort()) {
    const b = before.fields[id];
    const a = after.fields[id];
    if (b?.hash === a?.hash) continue;
    const name = (a ?? b)!.name;
    lines.push(
      `Field ${name} changed: ${b?.display ?? "Not set"} → ${a?.display ?? "Not set"}`,
    );
  }
  return lines;
}

/**
 * Snapshots handed out by this server process, so a refusal can say what changed since the
 * version the caller read. Bounded; a version that fell out (or came from another process) is
 * still refused when stale, only without the list of changes.
 */
const MAX_REMEMBERED = 500;
const remembered = new Map<string, TicketSnapshot>();

export function rememberSnapshot(snapshot: TicketSnapshot): void {
  const key = `${snapshot.issueKey}:${snapshot.version}`;
  remembered.delete(key);
  remembered.set(key, snapshot);
  while (remembered.size > MAX_REMEMBERED)
    remembered.delete(remembered.keys().next().value!);
}

export function recallSnapshot(
  issueKey: string,
  version: string,
): TicketSnapshot | undefined {
  return remembered.get(`${issueKey}:${version}`);
}

const catalogs = new WeakMap<object, Promise<Map<string, FieldInfo>>>();

/** Field names and types, fetched once per client. A failed fetch is retried on the next call. */
export function fieldCatalog(
  jira: Version3Client,
): Promise<Map<string, FieldInfo>> {
  let catalog = catalogs.get(jira);
  if (!catalog) {
    catalog = Promise.resolve()
      .then(() => jira.issueFields.getFields())
      .then((fields: any[]) => {
        const map = new Map<string, FieldInfo>();
        for (const f of fields ?? []) {
          if (f?.id)
            map.set(f.id, {
              name: f.name,
              custom: f.schema?.custom,
              type: f.schema?.type,
            });
        }
        return map;
      })
      .catch((error: any) => {
        catalogs.delete(jira);
        throw error;
      });
    catalogs.set(jira, catalog);
  }
  return catalog;
}

/**
 * All comments of an issue. The issue's embedded `comment` field is used when it is complete;
 * otherwise every page is fetched, since a version over a partial list would not cover the
 * comments the caller never saw.
 */
export async function fetchAllComments(
  jira: Version3Client,
  issueKey: string,
  embedded?: any,
): Promise<any[]> {
  const list = embedded?.comments;
  if (
    Array.isArray(list) &&
    typeof embedded?.total === "number" &&
    list.length >= embedded.total
  )
    return list;

  const all: any[] = [];
  let startAt = 0;
  for (;;) {
    const page: any = await jira.issueComments.getComments({
      issueIdOrKey: issueKey,
      startAt,
      maxResults: 100,
      orderBy: "created",
    });
    const comments = page?.comments ?? [];
    all.push(...comments);
    startAt += comments.length;
    if (comments.length === 0 || startAt >= (page?.total ?? 0)) break;
  }
  return all;
}

/** Read the ticket and build its snapshot. Returns the raw issue too, for callers that render it. */
export async function fetchTicketSnapshot(
  jira: Version3Client,
  issueKey: string,
): Promise<{ issue: any; comments: any[]; snapshot: TicketSnapshot }> {
  const [issue, catalog] = await Promise.all([
    jira.issues.getIssue({
      issueIdOrKey: issueKey,
      fields: ["*all"],
    }) as Promise<any>,
    fieldCatalog(jira).catch(() => new Map<string, FieldInfo>()),
  ]);
  const comments = await fetchAllComments(
    jira,
    issueKey,
    issue?.fields?.comment,
  );
  // Key by the issue's own key, so ABC-1 and abc-1 (or a moved issue) give the same version.
  const snapshot = buildTicketSnapshot(
    issue?.key ?? issueKey,
    issue?.fields ?? {},
    comments,
    catalog,
  );
  rememberSnapshot(snapshot);
  return { issue, comments, snapshot };
}

/**
 * Enforce the ticket version before a new comment. Returns an error message when the caller must
 * stop, or null when the comment may be posted, together with the snapshot the check was made on.
 */
export async function checkTicketVersion(opts: {
  jira: Version3Client;
  issueKey: string;
  expectedTicketVersion?: string | undefined;
  force?: boolean | undefined;
}): Promise<{ error: string | null; snapshot?: TicketSnapshot }> {
  const { jira, issueKey, expectedTicketVersion, force = false } = opts;
  if (force) return { error: null };

  const { snapshot } = await fetchTicketSnapshot(jira, issueKey);
  const reread =
    `Run get-ticket-details on ${snapshot.issueKey} to read the ticket as it is now (description, fields and all ` +
    `comments), reconsider your comment in that light, and post it with the "Ticket version" it reports. ` +
    `Pass force: true only when the comment is right regardless of what the ticket says.`;

  const expected = expectedTicketVersion?.trim();
  if (!expected) {
    return {
      error:
        `Error: add-comment requires expectedTicketVersion — the "Ticket version" get-ticket-details reports — so a ` +
        `comment is never based on an outdated view of the ticket. ${reread}`,
      snapshot,
    };
  }

  if (expected === snapshot.version) return { error: null, snapshot };

  if (expected.startsWith("v1-")) {
    return {
      error:
        `Error: ${expected} is a content version (of the description or of one comment), not a ticket version. ` +
        `add-comment needs the "Ticket version" (t1-…), which covers the description, the fields and all comments. ${reread}`,
      snapshot,
    };
  }

  const before = recallSnapshot(snapshot.issueKey, expected);
  const changes = before ? describeChanges(before, snapshot) : [];
  const detail =
    changes.length > 0
      ? `What changed since then:\n${changes.map((l) => `- ${l}`).join("\n")}\n`
      : before
        ? ""
        : `(The changes cannot be listed: that version was not issued by this server process, or not for this ticket.)\n`;

  return {
    error:
      `Error: ${snapshot.issueKey} changed since ticket version ${expected} was read (it is now ${snapshot.version}), ` +
      `so the comment was not posted.\n${detail}${reread}`,
    snapshot,
  };
}
