import { Version3Client } from "jira.js";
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
export declare const EXCLUDED_FIELDS: Record<string, string>;
/**
 * Custom field types (`schema.custom`, or `schema.type` where Jira reports the type there) that
 * are not part of the ticket version, with the reason.
 */
export declare const EXCLUDED_FIELD_TYPES: Record<string, string>;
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
export declare function exclusionReason(fieldId: string, info?: FieldInfo): string | null;
/**
 * Reduce a field value to what identifies its content: users by account ID, referenced issues by
 * key (their status and summary belong to the other ticket), without self links and icons.
 */
export declare function normalizeFieldValue(value: any): any;
/**
 * Build the snapshot of a ticket from its fields (as returned with `fields=*all`) and the complete
 * list of its comments. `catalog` maps field IDs to their name and type, from GET /field.
 */
export declare function buildTicketSnapshot(issueKey: string, fields: Record<string, any>, comments: any[], catalog?: Map<string, FieldInfo>): TicketSnapshot;
/** The snapshot after one comment was added to it, without reading the ticket again. */
export declare function withAddedComment(snapshot: TicketSnapshot, comment: any): TicketSnapshot;
/** Human-readable list of what changed between two snapshots of the same ticket. */
export declare function describeChanges(before: TicketSnapshot, after: TicketSnapshot): string[];
export declare function rememberSnapshot(snapshot: TicketSnapshot): void;
export declare function recallSnapshot(issueKey: string, version: string): TicketSnapshot | undefined;
/** Field names and types, fetched once per client. A failed fetch is retried on the next call. */
export declare function fieldCatalog(jira: Version3Client): Promise<Map<string, FieldInfo>>;
/**
 * All comments of an issue. The issue's embedded `comment` field is used when it is complete;
 * otherwise every page is fetched, since a version over a partial list would not cover the
 * comments the caller never saw.
 */
export declare function fetchAllComments(jira: Version3Client, issueKey: string, embedded?: any): Promise<any[]>;
/** Read the ticket and build its snapshot. Returns the raw issue too, for callers that render it. */
export declare function fetchTicketSnapshot(jira: Version3Client, issueKey: string): Promise<{
    issue: any;
    comments: any[];
    snapshot: TicketSnapshot;
}>;
/**
 * Enforce the ticket version before a new comment. Returns an error message when the caller must
 * stop, or null when the comment may be posted, together with the snapshot the check was made on.
 */
export declare function checkTicketVersion(opts: {
    jira: Version3Client;
    issueKey: string;
    expectedTicketVersion?: string | undefined;
    force?: boolean | undefined;
}): Promise<{
    error: string | null;
    snapshot?: TicketSnapshot;
}>;
