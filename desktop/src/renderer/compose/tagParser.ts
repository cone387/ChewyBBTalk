/**
 * TagParser — extracts inline #tag patterns from content.
 *
 * A valid tag is:
 *   - `#` preceded by start-of-string or whitespace/newline
 *   - Followed by one or more non-whitespace, non-# characters
 *   - Terminated by whitespace (or end-of-string when `includeTrailing: true`)
 *
 * Example: "hello #world foo" → tags: ["world"], cleaned: "hello foo"
 * With includeTrailing: "hello #world" → tags: ["world"], cleaned: "hello"
 */

/** Regex matching `#tagname ` patterns (terminated by whitespace). */
const TAG_REGEX = /(?:^|(?<=\s))#([^\s#]+)\s/g;

/** Regex matching `#tagname` terminated by whitespace or end-of-string. */
const TAG_REGEX_WITH_TRAILING = /(?:^|(?<=\s))#([^\s#]+)(?:\s|$)/g;

export interface TagParseOptions {
  /** Also match a `#tag` at the very end of the string (useful on publish). */
  includeTrailing?: boolean;
}

export interface TagParseResult {
  tags: string[];
  cleanedContent: string;
}

function getRegex(options?: TagParseOptions): RegExp {
  const base = options?.includeTrailing ? TAG_REGEX_WITH_TRAILING : TAG_REGEX;
  return new RegExp(base.source, base.flags);
}

/**
 * Extract all unique tag names from content.
 */
export function parseTags(content: string, options?: TagParseOptions): string[] {
  const tags: string[] = [];
  let match: RegExpExecArray | null;
  const regex = getRegex(options);
  while ((match = regex.exec(content)) !== null) {
    const tag = match[1];
    if (!tags.includes(tag)) {
      tags.push(tag);
    }
  }
  return tags;
}

/**
 * Remove all `#tagname` markers from content, preserving other text.
 * Collapses resulting double-spaces and trims.
 */
export function cleanContent(content: string, options?: TagParseOptions): string {
  return content
    .replace(getRegex(options), ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Parse tags and produce cleaned content in one pass.
 */
export function parseAndClean(content: string, options?: TagParseOptions): TagParseResult {
  const tags = parseTags(content, options);
  const cleanedContent = cleanContent(content, options);
  return { tags, cleanedContent };
}
