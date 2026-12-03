import { Version3Client } from "jira.js";
import type { DescriptionFormat, McpResponse } from "../utils.js";
import { buildADF, withJiraError, respond, fail, resolveContent, FILE_PATH_HINT, EMBED_HINT } from "../utils.js";
import { planEmbeds, applyEmbeds, embedBaseDir, formatEmbedLines } from "../shared/embedAttachments.js";
import { checkTicketVersion, rememberSnapshot, withAddedComment } from "../shared/ticketVersion.js";

export const addCommentDefinition = {
  name: "add-comment",
  description:
    "Add a comment to a specific ticket. Read the ticket with get-ticket-details first and pass the \"Ticket version\" it reports as expectedTicketVersion: the comment is refused when the ticket (description, fields, status or any comment) changed since, so it is never based on an outdated view. Provide the text inline via `comment`, or point at a local file via `filePath` for long content prepared on disk. " + EMBED_HINT,
  inputSchema: {
    type: "object",
    properties: {
      issueKey: { type: "string" },
      comment: {
        type: "string",
        description: "Comment text. DO NOT escape newlines as backslash-n — use real newline characters only. Omit when using filePath."
      },
      filePath: {
        type: "string",
        description: FILE_PATH_HINT + " Alternative to comment."
      },
      expectedTicketVersion: {
        type: "string",
        description:
          "Required (unless force is set). The \"Ticket version\" (t1-…) reported by get-ticket-details, which covers the description, the fields and status, and all comments. When the ticket changed since, the comment is not posted and the refusal lists what changed: read the ticket again, reconsider the comment, and post with the new version."
      },
      force: {
        type: "boolean",
        description:
          "Skip the ticket version check and post regardless of changes since the ticket was read. Defaults to false. Not a way around a refusal: re-read the ticket instead."
      },
      commentFormat: {
        type: "string",
        enum: ["plain", "wiki", "markdown", "adf"],
        description:
          "Format of the comment text: 'plain' (default for inline text) for simple text, 'wiki' for Jira wiki markup, 'markdown' for Markdown, 'adf' for raw ADF JSON. When filePath is used this defaults to the format implied by the file extension."
      }
    },
    required: ["issueKey"],
  },
};

export async function addCommentHandler(
  jira: Version3Client,
  args: {
    issueKey: string;
    comment?: string;
    filePath?: string;
    commentFormat?: DescriptionFormat;
    expectedTicketVersion?: string;
    force?: boolean;
  }
): Promise<McpResponse> {
  const { issueKey, comment, filePath, commentFormat, expectedTicketVersion, force } = args;

  return withJiraError(async () => {
    const content = await resolveContent({
      inline: comment,
      filePath,
      format: commentFormat,
      inlineArgName: "comment",
    });
    if ("error" in content) return respond(content.error);

    const checked = await checkTicketVersion({ jira, issueKey, expectedTicketVersion, force });
    if (checked.error) return respond(checked.error);

    const adf = buildADF(content.text, content.format);
    const planned = await planEmbeds(jira, issueKey, adf, embedBaseDir(filePath));
    if ("error" in planned) return fail(planned.error);
    const embedded = await applyEmbeds(jira, issueKey, planned.plan);

    const result = await jira.issueComments.addComment({
      issueIdOrKey: issueKey,
      comment: adf as any,
    });

    // The version after this comment, derived from the checked state: a follow-up comment needs
    // no re-read for the change this call made itself, but does for anything else. Uploading a
    // local file changes the attachment field as well, so then only a re-read gives the version.
    const uploadedFiles = [...planned.plan.resolutions.values()].some((r) => r.kind === "upload");
    let next = "";
    if (uploadedFiles) {
      next = `\nThis comment uploaded attachments, so the ticket version changed beyond the comment: run get-ticket-details before a follow-up comment.`;
    } else if (checked.snapshot) {
      const after = withAddedComment(checked.snapshot, result);
      rememberSnapshot(after);
      next = `\nTicket version is now ${after.version} — pass it as expectedTicketVersion for a follow-up comment.`;
    }

    return respond(
      `Successfully added comment to ${issueKey} (comment ID: ${result.id}) from ${content.source} (format: ${content.format}, ${content.text.length} characters)` +
      next +
      formatEmbedLines(embedded)
    );
  }, `Error adding comment to ${issueKey}`);
}
