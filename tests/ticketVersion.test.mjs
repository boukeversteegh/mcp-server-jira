// Unit test: runs against a fake Jira client. No network access, nothing is written to Jira.
import {
  buildTicketSnapshot,
  checkTicketVersion,
  describeChanges,
  fetchAllComments,
  EXCLUDED_FIELDS,
} from "../dist/shared/ticketVersion.js";
import { addCommentHandler } from "../dist/tools/addComment.js";
import { getTicketDetailsHandler } from "../dist/tools/getTicketDetails.js";

const doc = (text) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const user = (name, extra = {}) => ({
  accountId: `acc-${name}`,
  displayName: name,
  avatarUrls: { "48x48": "https://a/1" },
  ...extra,
});
const comment = (
  id,
  text,
  author = "Ann",
  created = "2026-12-03T10:00:00.000+0100",
) => ({
  id: String(id),
  body: doc(text),
  author: user(author),
  created,
  updated: created,
});

const catalog = new Map([
  [
    "customfield_10019",
    { name: "Rank", custom: "com.pyxis.greenhopper.jira:gh-lexo-rank" },
  ],
  [
    "customfield_10085",
    {
      name: "Time to resolution",
      custom: "com.atlassian.servicedesk:sd-sla-field",
      type: "sd-servicelevelagreement",
    },
  ],
  [
    "customfield_10000",
    {
      name: "Development",
      custom:
        "com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf",
    },
  ],
  [
    "customfield_10045",
    {
      name: "Story points",
      custom: "com.atlassian.jira.plugin.system.customfieldtypes:float",
    },
  ],
]);

function baseFields() {
  return {
    summary: "A ticket",
    status: {
      name: "To Do",
      id: "1",
      self: "https://x/status/1",
      iconUrl: "https://x/i.png",
    },
    assignee: user("Bob"),
    description: doc("the description"),
    labels: ["a"],
    issuelinks: [
      {
        id: "9",
        type: { name: "Relates" },
        outwardIssue: {
          key: "X-2",
          fields: { summary: "Other", status: { name: "Open" } },
        },
      },
    ],
    updated: "2026-12-03T10:00:00.000+0100",
    lastViewed: "2026-12-03T10:00:00.000+0100",
    watches: { watchCount: 1, isWatching: true },
    votes: { votes: 0 },
    timetracking: {},
    customfield_10019: "0|i00abc:",
    customfield_10085: { ongoingCycle: { remainingTime: { millis: 1000 } } },
    customfield_10000:
      "{summaryBean=com.atlassian.jira.plugin.devstatus.rest.SummaryBean@1a2b3c}",
    customfield_10045: 3,
  };
}

const snap = (fields = baseFields(), comments = [comment(1, "first")]) =>
  buildTicketSnapshot("X-1", fields, comments, catalog);

let failures = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
async function check(name, run) {
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}\n  ${e.message}`);
  }
}

/** Fake Jira holding one mutable ticket, with comment pagination like the real API. */
function fakeJira({
  fields = baseFields(),
  comments = [comment(1, "first")],
  embedLimit = 5000,
  pageSize = 100,
} = {}) {
  const state = { fields, comments, posted: [], getCommentsCalls: 0 };
  let nextId = 1000;
  state.issues = {
    getIssue: async () => ({
      key: "X-1",
      id: "10001",
      fields: {
        ...state.fields,
        comment: {
          comments: state.comments.slice(0, embedLimit),
          total: state.comments.length,
        },
      },
    }),
  };
  state.issueComments = {
    getComments: async ({ startAt = 0, maxResults = 50 }) => {
      state.getCommentsCalls++;
      const n = Math.min(maxResults, pageSize);
      return {
        comments: state.comments.slice(startAt, startAt + n),
        total: state.comments.length,
        startAt,
      };
    },
    addComment: async ({ comment: body }) => {
      const c = {
        id: String(nextId++),
        body,
        author: user("Me"),
        created: "2026-12-03T12:00:00.000+0100",
        updated: "2026-12-03T12:00:00.000+0100",
      };
      state.comments.push(c);
      state.posted.push(c);
      return c;
    },
  };
  state.issueFields = {
    getFields: async () =>
      [...catalog].map(([id, f]) => ({
        id,
        name: f.name,
        custom: true,
        schema: { custom: f.custom, type: f.type },
      })),
  };
  return state;
}

await check("version is stable and independent of key order", () => {
  const a = snap();
  const reordered = Object.fromEntries(Object.entries(baseFields()).reverse());
  assert(a.version === snap().version, "two builds differ");
  assert(
    a.version === snap(reordered).version,
    "key order changed the version",
  );
  assert(a.version.startsWith("t1-"), `unexpected format ${a.version}`);
});

await check("fields that move by themselves do not change the version", () => {
  const f = baseFields();
  Object.assign(f, {
    updated: "2026-12-04T09:00:00.000+0100",
    lastViewed: "2026-12-04T09:00:00.000+0100",
    watches: { watchCount: 5, isWatching: false },
    votes: { votes: 3 },
    timespent: 3600,
    worklog: { worklogs: [{ id: "1" }], total: 1 },
    customfield_10019: "0|i00xyz:",
    customfield_10085: { ongoingCycle: { remainingTime: { millis: 999 } } },
    customfield_10000:
      "{summaryBean=com.atlassian.jira.plugin.devstatus.rest.SummaryBean@9f8e7d}",
  });
  assert(
    snap(f).version === snap().version,
    "a volatile field changed the version",
  );
});

await check(
  "self links, avatars and the state of linked issues do not change the version",
  () => {
    const f = baseFields();
    f.assignee = user("Bob", { avatarUrls: { "48x48": "https://a/2" } });
    f.status = {
      ...f.status,
      self: "https://y/status/1",
      iconUrl: "https://y/i.png",
    };
    f.issuelinks[0].outwardIssue.fields.status.name = "Done";
    assert(
      snap(f).version === snap().version,
      "presentation-only change altered the version",
    );
  },
);

await check("an empty field and an absent field are the same state", () => {
  const f = baseFields();
  f.fixVersions = [];
  f.duedate = null;
  assert(snap(f).version === snap().version, "empty field changed the version");
});

await check(
  "status, assignee, labels and custom fields change the version",
  () => {
    const base = snap().version;
    const variants = {
      status: (f) => (f.status = { name: "In Progress", id: "3" }),
      assignee: (f) => (f.assignee = user("Carol")),
      labels: (f) => (f.labels = ["a", "b"]),
      "story points": (f) => (f.customfield_10045 = 5),
      "new field": (f) => (f.duedate = "2026-12-31"),
      link: (f) => (f.issuelinks = []),
    };
    for (const [name, mutate] of Object.entries(variants)) {
      const f = baseFields();
      mutate(f);
      assert(snap(f).version !== base, `${name} did not change the version`);
    }
  },
);

await check(
  "description, new comments, edited and deleted comments change the version",
  () => {
    const base = snap().version;
    const f = baseFields();
    f.description = doc("changed");
    assert(snap(f).version !== base, "description");
    assert(
      snap(baseFields(), [comment(1, "first"), comment(2, "second")])
        .version !== base,
      "new comment",
    );
    assert(
      snap(baseFields(), [comment(1, "edited")]).version !== base,
      "edited comment",
    );
    assert(snap(baseFields(), []).version !== base, "deleted comment");
  },
);

await check("comment order as returned by Jira does not matter", () => {
  const a = snap(baseFields(), [comment(1, "a"), comment(2, "b")]);
  const b = snap(baseFields(), [comment(2, "b"), comment(1, "a")]);
  assert(a.version === b.version, "order changed the version");
});

await check("the version is specific to the ticket", () => {
  const other = buildTicketSnapshot(
    "X-2",
    baseFields(),
    [comment(1, "first")],
    catalog,
  );
  assert(other.version !== snap().version, "same version for two tickets");
});

await check("the exclusion list documents every excluded system field", () => {
  for (const f of [
    "updated",
    "lastViewed",
    "watches",
    "votes",
    "worklog",
    "timetracking",
  ]) {
    assert(
      typeof EXCLUDED_FIELDS[f] === "string" && EXCLUDED_FIELDS[f].length > 0,
      `${f} not excluded with a reason`,
    );
  }
});

await check(
  "describeChanges names new comments with author and time, edits, and fields",
  () => {
    const before = snap();
    const f = baseFields();
    f.status = { name: "Done", id: "5" };
    f.description = doc("changed");
    const after = snap(f, [
      comment(1, "first, edited"),
      comment(2, "I disagree", "Edwin", "2026-12-03T11:00:00.000+0100"),
    ]);
    const lines = describeChanges(before, after).join("\n");
    assert(
      lines.includes(
        "New comment by Edwin at 2026-12-03T11:00:00.000+0100 (ID 2): I disagree",
      ),
      lines,
    );
    assert(lines.includes("Comment 1 by Ann was edited"), lines);
    assert(lines.includes("The description changed"), lines);
    assert(lines.includes("Field status changed: To Do → Done"), lines);
  },
);

await check(
  "all comments are fetched when the embedded list is incomplete",
  async () => {
    const comments = Array.from({ length: 250 }, (_, i) =>
      comment(i + 1, `c${i + 1}`),
    );
    const jira = fakeJira({ comments, pageSize: 100 });
    const all = await fetchAllComments(jira, "X-1", {
      comments: comments.slice(0, 20),
      total: 250,
    });
    assert(all.length === 250, `got ${all.length} comments`);
    assert(
      jira.getCommentsCalls === 3,
      `expected 3 pages, got ${jira.getCommentsCalls}`,
    );
  },
);

await check("the embedded list is used when it is complete", async () => {
  const jira = fakeJira();
  const all = await fetchAllComments(jira, "X-1", {
    comments: [comment(1, "a")],
    total: 1,
  });
  assert(
    all.length === 1 && jira.getCommentsCalls === 0,
    "fetched pages needlessly",
  );
});

await check(
  "missing expectedTicketVersion is refused, pointing at get-ticket-details",
  async () => {
    const { error } = await checkTicketVersion({
      jira: fakeJira(),
      issueKey: "X-1",
    });
    assert(error?.includes("requires expectedTicketVersion"), error);
    assert(error?.includes("get-ticket-details"), error);
  },
);

await check(
  "a content version is refused as the wrong kind of version",
  async () => {
    const { error } = await checkTicketVersion({
      jira: fakeJira(),
      issueKey: "X-1",
      expectedTicketVersion: "v1-abcdef123456",
    });
    assert(error?.includes("content version"), error);
  },
);

await check("force skips the check without reading the ticket", async () => {
  const jira = fakeJira();
  jira.issues.getIssue = async () => {
    throw new Error("should not read");
  };
  const { error } = await checkTicketVersion({
    jira,
    issueKey: "X-1",
    force: true,
  });
  assert(error === null, error);
});

await check(
  "an unknown stale version is refused without a list of changes",
  async () => {
    const { error } = await checkTicketVersion({
      jira: fakeJira(),
      issueKey: "X-1",
      expectedTicketVersion: "t1-000000000000",
    });
    assert(
      error?.includes("changed since ticket version t1-000000000000"),
      error,
    );
    assert(error?.includes("cannot be listed"), error);
  },
);

await check(
  "get-ticket-details shows every comment and a version add-comment accepts",
  async () => {
    const comments = Array.from({ length: 120 }, (_, i) =>
      comment(i + 1, `comment number ${i + 1}`),
    );
    const jira = fakeJira({ comments, embedLimit: 100 });
    const res = await getTicketDetailsHandler(
      jira,
      new Map([["Story points", "customfield_10045"]]),
      { issueKey: "X-1" },
    );
    const text = res.content[0].text;
    assert(
      text.includes("comment number 120"),
      "last page of comments not shown",
    );
    assert(text.includes("Comments (120)"), "comment count missing");
    const version = text.match(/Ticket version: (t1-[0-9a-f]+)/)?.[1];
    assert(version, "no ticket version in output");
    assert(
      text.includes("Priority:") && text.includes("Reporter:"),
      "priority/reporter missing",
    );

    const ok = await addCommentHandler(jira, {
      issueKey: "X-1",
      comment: "hello",
      expectedTicketVersion: version,
    });
    assert(
      !ok.isError && ok.content[0].text.includes("Successfully added comment"),
      ok.content[0].text,
    );
    assert(jira.posted.length === 1, "comment not posted");
  },
);

await check(
  "add-comment refuses a stale version and lists what changed",
  async () => {
    const jira = fakeJira();
    const read = await getTicketDetailsHandler(jira, new Map(), {
      issueKey: "X-1",
    });
    const version = read.content[0].text.match(
      /Ticket version: (t1-[0-9a-f]+)/,
    )[1];

    jira.comments.push(
      comment(
        2,
        "Please wait, scope changed",
        "Edwin",
        "2026-12-03T11:30:00.000+0100",
      ),
    );
    jira.fields.status = { name: "Blocked", id: "7" };

    const res = await addCommentHandler(jira, {
      issueKey: "X-1",
      comment: "Done!",
      expectedTicketVersion: version,
    });
    const text = res.content[0].text;
    assert(jira.posted.length === 0, "a stale comment was posted");
    assert(
      text.includes("New comment by Edwin at 2026-12-03T11:30:00.000+0100"),
      text,
    );
    assert(text.includes("Field status changed: To Do → Blocked"), text);
    assert(text.includes("get-ticket-details"), text);
  },
);

await check(
  "add-comment without a version is refused and posts nothing",
  async () => {
    const jira = fakeJira();
    const res = await addCommentHandler(jira, {
      issueKey: "X-1",
      comment: "hi",
    });
    assert(
      res.content[0].text.includes("requires expectedTicketVersion"),
      res.content[0].text,
    );
    assert(jira.posted.length === 0, "posted without a version");
  },
);

await check("add-comment with force posts without a version", async () => {
  const jira = fakeJira();
  const res = await addCommentHandler(jira, {
    issueKey: "X-1",
    comment: "hi",
    force: true,
  });
  assert(
    res.content[0].text.includes("Successfully added comment"),
    res.content[0].text,
  );
  assert(jira.posted.length === 1, "not posted");
});

await check(
  "the version returned after a comment matches a fresh read",
  async () => {
    const jira = fakeJira();
    const first = await getTicketDetailsHandler(jira, new Map(), {
      issueKey: "X-1",
    });
    const v1 = first.content[0].text.match(/Ticket version: (t1-[0-9a-f]+)/)[1];
    const res = await addCommentHandler(jira, {
      issueKey: "X-1",
      comment: "one",
      expectedTicketVersion: v1,
    });
    const v2 = res.content[0].text.match(
      /Ticket version is now (t1-[0-9a-f]+)/,
    )?.[1];
    assert(v2 && v2 !== v1, `no new version: ${res.content[0].text}`);
    const again = await getTicketDetailsHandler(jira, new Map(), {
      issueKey: "X-1",
    });
    assert(
      again.content[0].text.includes(`Ticket version: ${v2}`),
      "returned version differs from a fresh read",
    );
    const second = await addCommentHandler(jira, {
      issueKey: "X-1",
      comment: "two",
      expectedTicketVersion: v2,
    });
    assert(
      second.content[0].text.includes("Successfully added comment"),
      second.content[0].text,
    );
  },
);

console.log(
  failures === 0 ? "\nAll checks passed" : `\n${failures} check(s) failed`,
);
process.exit(failures === 0 ? 0 : 1);
