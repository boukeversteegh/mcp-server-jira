import { Version3Client } from "jira.js";
/**
 * Optimistic concurrency for descriptions and comments.
 *
 * Confluence hands out a page version number and rejects an update carrying a stale one.
 * Jira has no equivalent: an issue's `updated` timestamp moves for any change at all — a
 * transition, a label, an assignee — so using it as a lock would reject description patches
 * that never conflicted with anything. Instead the version is derived from the content
 * itself, so it changes exactly when the thing being patched changes.
 */
/** Stable stringify: key order must not affect the version. */
export declare function canonical(value: any): string;
/** Version token for a piece of ADF content. Empty content has a stable version of its own. */
export declare function contentVersion(adf: any): string;
/**
 * Current ADF of a description or a single comment, with the timestamp Jira reports for it.
 * The timestamp is for humans reading the message; the lock itself is the content version.
 */
export declare function fetchContent(jira: Version3Client, issueKey: string, commentId?: string | undefined): Promise<{
    adf: any;
    updated?: string;
}>;
/**
 * Enforce the version lock before an update. Returns an error message when the caller must
 * stop, or null when the update may proceed.
 */
export declare function checkVersion(opts: {
    jira: Version3Client;
    issueKey: string;
    commentId?: string | undefined;
    expectedVersion?: string | undefined;
    force?: boolean | undefined;
}): Promise<string | null>;
