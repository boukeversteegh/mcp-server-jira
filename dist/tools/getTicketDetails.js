import { convertADFToMarkdown, formatFieldValue, formatSection, hasMeaningfulValue } from "../shared/helpers.js";
import { contentVersion } from "../shared/contentVersion.js";
import { fetchTicketSnapshot } from "../shared/ticketVersion.js";
import { linkRelationFor } from "./linkTickets.js";
function formatFileSize(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
async function fetchDeployments(issueId, baseHost) {
    if (!issueId || !baseHost)
        return [];
    const auth = `Basic ${Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString("base64")}`;
    const headers = { Authorization: auth, Accept: "application/json" };
    try {
        const summaryUrl = `${baseHost}/rest/dev-status/1.0/issue/summary?issueId=${encodeURIComponent(issueId)}`;
        const summaryRes = await fetch(summaryUrl, { headers });
        if (!summaryRes.ok)
            return [];
        const summary = await summaryRes.json();
        const byType = summary?.summary?.deployment?.byInstanceType || {};
        const appTypes = Object.keys(byType).filter((t) => (byType[t]?.count || 0) > 0);
        if (appTypes.length === 0)
            return [];
        const results = [];
        for (const appType of appTypes) {
            const detailUrl = `${baseHost}/rest/dev-status/1.0/issue/detail?issueId=${encodeURIComponent(issueId)}&applicationType=${encodeURIComponent(appType)}&dataType=deployment`;
            const detailRes = await fetch(detailUrl, { headers });
            if (!detailRes.ok)
                continue;
            const detail = await detailRes.json();
            for (const entry of detail?.detail || []) {
                for (const dep of entry.deployments || []) {
                    results.push({ ...dep, _instanceType: appType });
                }
            }
        }
        return results;
    }
    catch (error) {
        console.error(`Error fetching deployments: ${error.message}`);
        return [];
    }
}
function namesOf(values) {
    return Array.isArray(values) ? values.map((v) => v?.name).filter(Boolean).join(", ") : "";
}
export const getTicketDetailsDefinition = {
    name: "get-ticket-details",
    description: "Get detailed information about a specific ticket: fields, description, all comments, and the ticket version that add-comment requires.",
    inputSchema: {
        type: "object",
        properties: {
            issueKey: { type: "string" },
        },
        required: ["issueKey"],
    },
};
export async function getTicketDetailsHandler(jira, customFieldsMap, args) {
    const { issueKey } = args;
    // All fields, and every comment across all pages: the ticket version covers both, so the caller
    // must have been shown everything it covers.
    const { issue, comments, snapshot } = await fetchTicketSnapshot(jira, issueKey);
    const baseHost = (process.env.JIRA_HOST || "").replace(/\/+$/, "");
    const url = baseHost ? `${baseHost}/browse/${issue.key}` : (issue.self || "");
    const deployments = await fetchDeployments(issue.id, baseHost);
    const formattedDeployments = deployments.length > 0
        ? deployments
            .map((d) => {
            const env = d.environment?.displayName || d.environment?.type || "unknown env";
            const state = d.state || "unknown state";
            const when = d.lastUpdated ? new Date(d.lastUpdated).toLocaleString() : "unknown date";
            const name = d.displayName || `Deployment ${d.displayNumber || ""}`.trim();
            const link = d.url ? ` (${d.url})` : "";
            return `[${when}] ${env}: ${name} — ${state}${link} [${d._instanceType}]`;
        })
            .join("\n")
        : "";
    const description = convertADFToMarkdown(issue.fields.description);
    const linkedIssues = (issue.fields.issuelinks || [])
        .map((link) => {
        // Phrased from this issue's side, as the Jira UI shows it (e.g. "blocks PROJ-2").
        const relatedIssue = link.inwardIssue || link.outwardIssue;
        if (!relatedIssue)
            return null;
        const relation = linkRelationFor(link) || "is linked to";
        const linkType = link.type?.name ? ` (type: "${link.type.name}")` : "";
        return `${relation} ${relatedIssue.key} ${relatedIssue.fields?.summary || "No summary"} [${relatedIssue.fields?.issuetype?.name || "Unknown type"}, ${relatedIssue.fields?.status?.name || "Unknown status"}]${linkType}`;
    })
        .filter(Boolean)
        .join("\n");
    const subtasks = (issue.fields.subtasks || [])
        .map((subtask) => `${subtask.key} ${subtask.fields?.summary || "No summary"} [${subtask.fields?.issuetype?.name || "Unknown type"}, ${subtask.fields?.status?.name || "Unknown status"}]`)
        .join("\n");
    const relatedIssues = [linkedIssues || "No linked issues", subtasks || "No sub-tasks"]
        .filter((section) => section)
        .join("\n\n");
    const formattedComments = comments.length > 0
        ? comments
            .map((comment) => {
            const created = comment.created ? new Date(comment.created).toLocaleString() : "Unknown date";
            const author = comment.author?.displayName || "Unknown user";
            let body = "";
            if (typeof comment.body === "string") {
                body = comment.body;
            }
            else if (comment.body && typeof comment.body === "object") {
                body = convertADFToMarkdown(comment.body);
            }
            else {
                body = "No content";
            }
            return `[${created}] ${author} (ID: ${comment.id}, version: ${contentVersion(comment.body ?? null)}):\n${body}`;
        })
            .join("\n\n")
        : "No comments";
    const attachments = (issue.fields.attachment || []);
    const formattedAttachments = attachments.length > 0
        ? attachments
            .map((a) => {
            const size = a.size != null ? formatFileSize(a.size) : "unknown size";
            const created = a.created ? new Date(a.created).toLocaleString() : "unknown date";
            const author = a.author?.displayName || "unknown";
            return `ID: ${a.id} | ${a.filename} (${a.mimeType}, ${size}) | by ${author} on ${created}`;
        })
            .join("\n")
        : "";
    const customFieldsData = {};
    for (const [fieldName, fieldId] of customFieldsMap.entries()) {
        const raw = issue.fields[fieldId];
        if (hasMeaningfulValue(raw)) {
            customFieldsData[fieldName] = formatFieldValue(raw);
        }
    }
    const customFieldsSection = Object.keys(customFieldsData).length > 0
        ? `Custom Fields:
${Object.entries(customFieldsData)
            .map(([name, value]) => `${name}: ${value}`)
            .join("\n")}`
        : "";
    return {
        content: [
            {
                type: "text",
                text: [
                    `Key: ${issue.key}`,
                    `URL: ${url}`,
                    `Title: ${issue.fields.summary || "No summary"}`,
                    `Type: ${issue.fields.issuetype?.name || "Unknown type"}`,
                    `Status: ${issue.fields.status?.name || "No status"}`,
                    `Priority: ${issue.fields.priority?.name || "No priority"}`,
                    `Assignee: ${issue.fields.assignee?.displayName || "Unassigned"}`,
                    `Reporter: ${issue.fields.reporter?.displayName || "Unknown"}`,
                    ...(issue.fields.resolution ? [`Resolution: ${issue.fields.resolution.name}`] : []),
                    ...(issue.fields.duedate ? [`Due date: ${issue.fields.duedate}`] : []),
                    ...(namesOf(issue.fields.components) ? [`Components: ${namesOf(issue.fields.components)}`] : []),
                    ...(namesOf(issue.fields.fixVersions) ? [`Fix versions: ${namesOf(issue.fields.fixVersions)}`] : []),
                    `Labels: ${Array.isArray(issue.fields.labels) && issue.fields.labels.length > 0 ? issue.fields.labels.join(", ") : "No labels"}`,
                    `Parent: ${issue.fields.parent ? `${issue.fields.parent.key} (${issue.fields.parent.fields?.issuetype?.name || "Unknown type"}) - ${issue.fields.parent.fields?.summary || "No summary"}` : "No parent"}`,
                    `Created: ${issue.fields.created || "Unknown"}`,
                    `Updated: ${issue.fields.updated || "Unknown"}`,
                    "",
                    formatSection("Description", description),
                    `Description version: ${contentVersion(issue.fields.description ?? null)}`,
                    "",
                    formatSection("Related Issues", relatedIssues),
                    "",
                    ...(formattedAttachments ? [formatSection("Attachments", formattedAttachments), ""] : []),
                    ...(formattedDeployments ? [formatSection("Deployments", formattedDeployments), ""] : []),
                    ...(customFieldsSection ? [formatSection("Custom Fields", customFieldsSection.replace(/^Custom Fields:\n/, "")), ""] : []),
                    formatSection(`Comments (${comments.length})`, formattedComments),
                    "",
                    `Ticket version: ${snapshot.version} — covers the description, the fields and status, and all ${comments.length} comments above. ` +
                        `Pass it as expectedTicketVersion to add-comment; the comment is refused if the ticket changed since.`,
                ].join("\n"),
            },
        ],
        _meta: {},
    };
}
