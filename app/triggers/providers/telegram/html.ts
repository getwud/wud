type NoAttrTagName =
    | 'b'
    | 'strong'
    | 'i'
    | 'em'
    | 'u'
    | 'ins'
    | 's'
    | 'strike'
    | 'del'
    | 'tg-spoiler'
    | 'pre';

type AttrTagName = 'blockquote' | 'span' | 'code' | 'tg-emoji' | 'a';

type TelegramTagName = NoAttrTagName | AttrTagName;

interface ParsedOpenTag {
    kind: 'open';
    tagName: TelegramTagName;
    openTag: string;
    codeLanguageClass?: string;
}

interface ParsedCloseTag {
    kind: 'close';
    tagName: TelegramTagName;
}

type ParsedTag = ParsedOpenTag | ParsedCloseTag;

interface StackFrame {
    tagName: TelegramTagName;
    openTag: string;
    originalOpenIndex: number;
    activeOpenIndex: number;
    openContentSeq: number;
    wasReopened: boolean;
    extraTokenIndices: number[];
    suspendedInline: StackFrame[];
}

const NO_ATTR_TAGS: ReadonlySet<string> = new Set<NoAttrTagName>([
    'b',
    'strong',
    'i',
    'em',
    'u',
    'ins',
    's',
    'strike',
    'del',
    'tg-spoiler',
    'pre',
]);

const ALLOWED_TAGS: ReadonlySet<string> = new Set<TelegramTagName>([
    'b',
    'strong',
    'i',
    'em',
    'u',
    'ins',
    's',
    'strike',
    'del',
    'tg-spoiler',
    'pre',
    'blockquote',
    'span',
    'code',
    'tg-emoji',
    'a',
]);

const INLINE_FORMATTING_TAGS: ReadonlySet<TelegramTagName> =
    new Set<TelegramTagName>([
        'b',
        'strong',
        'i',
        'em',
        'u',
        'ins',
        's',
        'strike',
        'del',
        'tg-spoiler',
        'span',
        'a',
        'tg-emoji',
    ]);

const BLOCK_OR_CODE_TAGS: ReadonlySet<TelegramTagName> =
    new Set<TelegramTagName>(['code', 'pre', 'blockquote']);

const CLOSE_TAG_REGEX = /^\/([a-zA-Z][a-zA-Z0-9-]*)\s*$/;
const OPEN_TAG_REGEX = /^([a-zA-Z][a-zA-Z0-9-]*)(?:(\s+[\s\S]*)|)$/;
const SPAN_SPOILER_ATTR_REGEX = /^class=(?:"tg-spoiler"|'tg-spoiler')$/i;
const CODE_LANGUAGE_ATTR_REGEX =
    /^[cC][lL][aA][sS][sS]=(?:"(language-[a-zA-Z0-9_+-]+)"|'(language-[a-zA-Z0-9_+-]+)')$/;
const TG_EMOJI_ATTR_REGEX = /^emoji-id=(?:"(\d+)"|'(\d+)')$/i;
const ANCHOR_DOUBLE_QUOTE_HREF_REGEX = /^href="([^"]+)"$/i;
const ANCHOR_SINGLE_QUOTE_HREF_REGEX = /^href='([^']+)'$/i;

function isTelegramTagName(name: string): name is TelegramTagName {
    return ALLOWED_TAGS.has(name);
}

function isDigit(code: number): boolean {
    return code >= 48 && code <= 57;
}

function isHexDigit(code: number): boolean {
    return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 70) ||
        (code >= 97 && code <= 102)
    );
}

/**
 * If `text` at index `start` (where `text[start] === '&'`) begins a valid
 * Telegram HTML entity (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&#\d+;`, or
 * `&#x[0-9a-fA-F]+;`), return the exclusive end index of the entity; otherwise
 * return `-1`.
 */
function matchValidTelegramEntityEnd(text: string, start: number): number {
    if (text.startsWith('&lt;', start)) {
        return start + 4;
    }
    if (text.startsWith('&gt;', start)) {
        return start + 4;
    }
    if (text.startsWith('&amp;', start)) {
        return start + 5;
    }
    if (text.startsWith('&quot;', start)) {
        return start + 6;
    }
    if (start + 2 < text.length && text.charCodeAt(start + 1) === 35) {
        // '#'
        if (text.charCodeAt(start + 2) === 120) {
            // 'x'
            let pos = start + 3;
            while (pos < text.length && isHexDigit(text.charCodeAt(pos))) {
                pos += 1;
            }
            if (pos > start + 3 && pos < text.length && text[pos] === ';') {
                return pos + 1;
            }
            return -1;
        }
        let pos = start + 2;
        while (pos < text.length && isDigit(text.charCodeAt(pos))) {
            pos += 1;
        }
        if (pos > start + 2 && pos < text.length && text[pos] === ';') {
            return pos + 1;
        }
    }
    return -1;
}

/**
 * Escape an `<a href="...">` attribute value: preserve valid Telegram HTML
 * entities while escaping bare `&` and `"` (`<` and `>` cannot appear here
 * because the tag tokenizer stops at the first `<` or `>`).
 */
function escapeHrefValue(value: string): string {
    let result = '';
    let i = 0;
    while (i < value.length) {
        const ch = value[i];
        if (ch === '&') {
            const entityEnd = matchValidTelegramEntityEnd(value, i);
            if (entityEnd !== -1) {
                result += value.slice(i, entityEnd);
                i = entityEnd;
            } else {
                result += '&amp;';
                i += 1;
            }
        } else if (ch === '"') {
            result += '&quot;';
            i += 1;
        } else {
            result += ch;
            i += 1;
        }
    }
    return result;
}

/**
 * Convert an already-normalized tag string (e.g. `<b>` or `<a href="...">`)
 * into escaped plain text (`&lt;b&gt;` or `&lt;a href="..."&gt;`).
 */
function escapeTagLiteral(tag: string): string {
    return `&lt;${tag.slice(1, -1)}&gt;`;
}

/**
 * Parse the raw content between `<` and `>` against Telegram Bot API's 16-tag
 * HTML allowlist. Returns `null` if the tag name or attributes are unsupported.
 */
function parseTelegramTag(rawInner: string): ParsedTag | null {
    if (rawInner.length === 0) {
        return null;
    }

    if (rawInner[0] === '/') {
        const closeMatch = CLOSE_TAG_REGEX.exec(rawInner);
        if (!closeMatch) {
            return null;
        }
        const tagName = closeMatch[1].toLowerCase();
        if (!isTelegramTagName(tagName)) {
            return null;
        }
        return { kind: 'close', tagName };
    }

    const openMatch = OPEN_TAG_REGEX.exec(rawInner);
    if (!openMatch) {
        return null;
    }

    const tagName = openMatch[1].toLowerCase();
    if (!isTelegramTagName(tagName)) {
        return null;
    }

    const rawAttrs = (openMatch[2] ?? '').trim();

    if (NO_ATTR_TAGS.has(tagName)) {
        if (rawAttrs !== '') {
            return null;
        }
        return { kind: 'open', tagName, openTag: `<${tagName}>` };
    }

    if (tagName === 'blockquote') {
        if (rawAttrs === '') {
            return { kind: 'open', tagName, openTag: '<blockquote>' };
        }
        if (rawAttrs.toLowerCase() === 'expandable') {
            return {
                kind: 'open',
                tagName,
                openTag: '<blockquote expandable>',
            };
        }
        return null;
    }

    if (tagName === 'span') {
        if (!SPAN_SPOILER_ATTR_REGEX.test(rawAttrs)) {
            return null;
        }
        return {
            kind: 'open',
            tagName,
            openTag: '<span class="tg-spoiler">',
        };
    }

    if (tagName === 'code') {
        if (rawAttrs === '') {
            return { kind: 'open', tagName, openTag: '<code>' };
        }
        const langMatch = CODE_LANGUAGE_ATTR_REGEX.exec(rawAttrs);
        if (!langMatch) {
            return null;
        }
        const languageClass = langMatch[1] ?? langMatch[2];
        return {
            kind: 'open',
            tagName,
            openTag: '<code>',
            codeLanguageClass: languageClass,
        };
    }

    if (tagName === 'tg-emoji') {
        const emojiMatch = TG_EMOJI_ATTR_REGEX.exec(rawAttrs);
        if (!emojiMatch) {
            return null;
        }
        const emojiId = emojiMatch[1] ?? emojiMatch[2];
        return {
            kind: 'open',
            tagName,
            openTag: `<tg-emoji emoji-id="${emojiId}">`,
        };
    }

    // tagName === 'a'
    const doubleQuoteMatch = ANCHOR_DOUBLE_QUOTE_HREF_REGEX.exec(rawAttrs);
    const singleQuoteMatch = doubleQuoteMatch
        ? null
        : ANCHOR_SINGLE_QUOTE_HREF_REGEX.exec(rawAttrs);
    const hrefRaw = doubleQuoteMatch?.[1] ?? singleQuoteMatch?.[1];
    if (!hrefRaw || hrefRaw.trim().length === 0) {
        return null;
    }

    const escapedHref = escapeHrefValue(hrefRaw);
    return {
        kind: 'open',
        tagName: 'a',
        openTag: `<a href="${escapedHref}">`,
    };
}

/**
 * Sanitize and escape a message for Telegram Bot API `parse_mode: "HTML"`.
 *
 * Preserves Telegram's 16 supported HTML tags (with strict attribute
 * allowlisting, balanced stack validation, and valid nesting rules) while
 * escaping unsupported tags, stray angle brackets, bare ampersands, and
 * malformed markup so Telegram never rejects the payload with HTTP 400.
 */
export function escapeTelegramHtml(text: string): string {
    const tokens: string[] = [];
    const stack: StackFrame[] = [];
    const stackCount = new Map<TelegramTagName, number>();
    let contentSeq = 0;

    const incrementCount = (tagName: TelegramTagName): void => {
        stackCount.set(tagName, (stackCount.get(tagName) ?? 0) + 1);
    };

    const decrementCount = (tagName: TelegramTagName): void => {
        const current = stackCount.get(tagName);
        if (current !== undefined && current > 1) {
            stackCount.set(tagName, current - 1);
        } else {
            stackCount.delete(tagName);
        }
    };

    const pushText = (chunk: string): void => {
        tokens.push(chunk);
        contentSeq += 1;
    };

    const demoteFrame = (frame: StackFrame): void => {
        for (const idx of frame.extraTokenIndices) {
            tokens[idx] = '';
        }
        tokens[frame.originalOpenIndex] = escapeTagLiteral(frame.openTag);
        // Demote any inline tags that were suspended by this unclosed block/code frame
        for (const suspended of frame.suspendedInline) {
            demoteFrame(suspended);
        }
    };

    const reopenSuspended = (frames: StackFrame[]): void => {
        for (const suspended of frames) {
            const reopenIndex = tokens.length;
            tokens.push(suspended.openTag);
            suspended.activeOpenIndex = reopenIndex;
            suspended.openContentSeq = contentSeq;
            suspended.wasReopened = true;
            suspended.extraTokenIndices.push(reopenIndex);
            stack.push(suspended);
            incrementCount(suspended.tagName);
        }
    };

    let i = 0;
    while (i < text.length) {
        const ch = text[i];

        if (ch === '&') {
            const entityEnd = matchValidTelegramEntityEnd(text, i);
            if (entityEnd !== -1) {
                pushText(text.slice(i, entityEnd));
                i = entityEnd;
            } else {
                pushText('&amp;');
                i += 1;
            }
            continue;
        }

        if (ch === '>') {
            pushText('&gt;');
            i += 1;
            continue;
        }

        if (ch === '<') {
            let scan = i + 1;
            while (
                scan < text.length &&
                text[scan] !== '>' &&
                text[scan] !== '<'
            ) {
                scan += 1;
            }

            if (scan >= text.length || text[scan] === '<') {
                pushText('&lt;');
                i += 1;
                continue;
            }

            const rawInner = text.slice(i + 1, scan);
            const parsed = parseTelegramTag(rawInner);
            if (!parsed) {
                pushText('&lt;');
                i += 1;
                continue;
            }

            const top = stack.length > 0 ? stack[stack.length - 1] : undefined;

            // Inside <code>: suppress every tag except its own closing </code>
            if (top && top.tagName === 'code') {
                if (parsed.kind === 'close' && parsed.tagName === 'code') {
                    tokens.push('</code>');
                    contentSeq += 1;
                    stack.pop();
                    decrementCount('code');
                    reopenSuspended(top.suspendedInline);
                    i = scan + 1;
                    continue;
                }
                pushText('&lt;');
                i += 1;
                continue;
            }

            // Inside <pre>: suppress every tag except </pre> and a direct child <code>
            if (top && top.tagName === 'pre') {
                if (parsed.kind === 'close' && parsed.tagName === 'pre') {
                    tokens.push('</pre>');
                    contentSeq += 1;
                    stack.pop();
                    decrementCount('pre');
                    reopenSuspended(top.suspendedInline);
                    i = scan + 1;
                    continue;
                }
                if (parsed.kind === 'open' && parsed.tagName === 'code') {
                    const openTag = parsed.codeLanguageClass
                        ? `<code class="${parsed.codeLanguageClass}">`
                        : '<code>';
                    const openIndex = tokens.length;
                    tokens.push(openTag);
                    contentSeq += 1;
                    stack.push({
                        tagName: 'code',
                        openTag,
                        originalOpenIndex: openIndex,
                        activeOpenIndex: openIndex,
                        openContentSeq: contentSeq,
                        wasReopened: false,
                        extraTokenIndices: [],
                        suspendedInline: [],
                    });
                    incrementCount('code');
                    i = scan + 1;
                    continue;
                }
                pushText('&lt;');
                i += 1;
                continue;
            }

            if (parsed.kind === 'open') {
                // Reject nested <blockquote> inside <blockquote> or nested <a> inside <a>
                if (
                    (parsed.tagName === 'blockquote' &&
                        (stackCount.get('blockquote') ?? 0) > 0) ||
                    (parsed.tagName === 'a' && (stackCount.get('a') ?? 0) > 0)
                ) {
                    pushText('&lt;');
                    i += 1;
                    continue;
                }

                const suspendedInline: StackFrame[] = [];

                // Telegram forbids code/pre/blockquote nested inside inline formatting tags.
                // Cleanly close active inline formatting tags above the nearest blockquote
                // and reopen them once the block/code element closes.
                if (BLOCK_OR_CODE_TAGS.has(parsed.tagName)) {
                    while (
                        stack.length > 0 &&
                        INLINE_FORMATTING_TAGS.has(
                            stack[stack.length - 1].tagName,
                        )
                    ) {
                        const inlineFrame = stack.pop()!;
                        decrementCount(inlineFrame.tagName);
                        if (inlineFrame.openContentSeq === contentSeq) {
                            // No content emitted since this inline open tag: elide empty pair
                            tokens[inlineFrame.activeOpenIndex] = '';
                        } else {
                            const closeIndex = tokens.length;
                            tokens.push(`</${inlineFrame.tagName}>`);
                            inlineFrame.extraTokenIndices.push(closeIndex);
                        }
                        suspendedInline.push(inlineFrame);
                    }
                    // Restore outer-to-inner order for reopening
                    suspendedInline.reverse();
                }

                const openIndex = tokens.length;
                tokens.push(parsed.openTag);
                if (BLOCK_OR_CODE_TAGS.has(parsed.tagName)) {
                    contentSeq += 1;
                }
                stack.push({
                    tagName: parsed.tagName,
                    openTag: parsed.openTag,
                    originalOpenIndex: openIndex,
                    activeOpenIndex: openIndex,
                    openContentSeq: contentSeq,
                    wasReopened: false,
                    extraTokenIndices: [],
                    suspendedInline,
                });
                incrementCount(parsed.tagName);
                i = scan + 1;
                continue;
            }

            // Closing tag outside <code>/<pre>
            if ((stackCount.get(parsed.tagName) ?? 0) === 0) {
                pushText(`&lt;/${parsed.tagName}&gt;`);
                i = scan + 1;
                continue;
            }

            // Unwind any unclosed inner tags until we reach the matching opener
            while (
                stack.length > 0 &&
                stack[stack.length - 1].tagName !== parsed.tagName
            ) {
                const unclosed = stack.pop()!;
                decrementCount(unclosed.tagName);
                demoteFrame(unclosed);
            }

            const matched = stack.pop()!;
            decrementCount(matched.tagName);

            if (matched.wasReopened && matched.openContentSeq === contentSeq) {
                // Elide empty reopened inline wrapper
                tokens[matched.activeOpenIndex] = '';
            } else {
                tokens.push(`</${matched.tagName}>`);
                contentSeq += 1;
            }

            reopenSuspended(matched.suspendedInline);

            i = scan + 1;
            continue;
        }

        // Plain character run (collect up to next special char for efficiency)
        const start = i;
        while (
            i < text.length &&
            text[i] !== '&' &&
            text[i] !== '<' &&
            text[i] !== '>'
        ) {
            i += 1;
        }
        pushText(text.slice(start, i));
    }

    // Demote any remaining unclosed tags at EOF
    while (stack.length > 0) {
        const unclosed = stack.pop()!;
        demoteFrame(unclosed);
    }

    return tokens.join('');
}

/**
 * Format a title string in bold for Telegram Bot API `parse_mode: "HTML"`.
 *
 * Sanitizes `text` via `escapeTelegramHtml` first, then wraps top-level
 * non-`code`/non-`pre`/non-`blockquote` spans in `<b>...</b>` while keeping
 * `<code>`, `<pre>`, and `<blockquote>` outside `<b>` as required by Telegram.
 */
export function formatTelegramHtmlBold(text: string): string {
    const sanitized = escapeTelegramHtml(text);
    if (sanitized.length === 0) {
        return '<b></b>';
    }
    return escapeTelegramHtml(`<b>${sanitized}</b>`);
}
