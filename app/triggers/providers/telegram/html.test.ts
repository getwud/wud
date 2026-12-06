import { escapeTelegramHtml, formatTelegramHtmlBold } from './html';

describe('escapeTelegramHtml', () => {
    describe('allowed Telegram HTML tags', () => {
        test.each([
            ['<b>bold</b>', '<b>bold</b>'],
            ['<strong>strong</strong>', '<strong>strong</strong>'],
            ['<i>italic</i>', '<i>italic</i>'],
            ['<em>emphasis</em>', '<em>emphasis</em>'],
            ['<u>underline</u>', '<u>underline</u>'],
            ['<ins>inserted</ins>', '<ins>inserted</ins>'],
            ['<s>strike</s>', '<s>strike</s>'],
            ['<strike>strike</strike>', '<strike>strike</strike>'],
            ['<del>deleted</del>', '<del>deleted</del>'],
            [
                '<tg-spoiler>spoiler</tg-spoiler>',
                '<tg-spoiler>spoiler</tg-spoiler>',
            ],
            ['<pre>preformatted</pre>', '<pre>preformatted</pre>'],
            [
                '<blockquote>quote</blockquote>',
                '<blockquote>quote</blockquote>',
            ],
            [
                '<blockquote expandable>expandable quote</blockquote>',
                '<blockquote expandable>expandable quote</blockquote>',
            ],
            [
                '<span class="tg-spoiler">spoiler</span>',
                '<span class="tg-spoiler">spoiler</span>',
            ],
            ['<code>inline code</code>', '<code>inline code</code>'],
            [
                '<pre><code class="language-ts">const x = 1;</code></pre>',
                '<pre><code class="language-ts">const x = 1;</code></pre>',
            ],
            [
                '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>',
                '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>',
            ],
            [
                '<a href="https://example.com">link</a>',
                '<a href="https://example.com">link</a>',
            ],
        ])('preserves valid Telegram tag: %s', (input, expected) => {
            expect(escapeTelegramHtml(input)).toEqual(expected);
        });

        test('normalizes tag names and attributes case-insensitively and handles single quotes', () => {
            expect(escapeTelegramHtml('<B>bold</B>')).toEqual('<b>bold</b>');
            expect(escapeTelegramHtml('<STRONG >strong</STRONG >')).toEqual(
                '<strong>strong</strong>',
            );
            expect(
                escapeTelegramHtml(
                    '<BLOCKQUOTE EXPANDABLE>quoted</BLOCKQUOTE>',
                ),
            ).toEqual('<blockquote expandable>quoted</blockquote>');
            expect(
                escapeTelegramHtml("<SPAN CLASS='tg-spoiler'>secret</SPAN>"),
            ).toEqual('<span class="tg-spoiler">secret</span>');
            expect(
                escapeTelegramHtml("<TG-EMOJI EMOJI-ID='12345'>🚀</TG-EMOJI>"),
            ).toEqual('<tg-emoji emoji-id="12345">🚀</tg-emoji>');
            expect(
                escapeTelegramHtml(
                    "<PRE><CODE CLASS='language-c++'>int x = 1;</CODE></PRE>",
                ),
            ).toEqual(
                '<pre><code class="language-c++">int x = 1;</code></pre>',
            );
            expect(
                escapeTelegramHtml(
                    "<A HREF='https://example.com/releases'>Notes</A>",
                ),
            ).toEqual('<a href="https://example.com/releases">Notes</a>');
        });

        test('strips language class from standalone code outside pre', () => {
            expect(
                escapeTelegramHtml(
                    '<code class="language-python">print(1)</code>',
                ),
            ).toEqual('<code>print(1)</code>');
        });

        test('allows plain code directly inside pre', () => {
            expect(
                escapeTelegramHtml('<pre><code>plain code</code></pre>'),
            ).toEqual('<pre><code>plain code</code></pre>');
        });
    });

    describe('entities and href escaping', () => {
        test('preserves valid Telegram HTML entities and escapes bare ampersands and unsupported entities', () => {
            expect(
                escapeTelegramHtml(
                    '&lt; &gt; &amp; &quot; &#39; &#128640; &#x27; &#x1F680;',
                ),
            ).toEqual(
                '&lt; &gt; &amp; &quot; &#39; &#128640; &#x27; &#x1F680;',
            );
            expect(
                escapeTelegramHtml(
                    'A & B &nbsp; &apos; &copy; &LT; &#; &#x; &#12a; &#xZZ; &#12 &#x1f',
                ),
            ).toEqual(
                'A &amp; B &amp;nbsp; &amp;apos; &amp;copy; &amp;LT; &amp;#; &amp;#x; &amp;#12a; &amp;#xZZ; &amp;#12 &amp;#x1f',
            );
        });

        test('escapes bare ampersands and quotes inside href while preserving valid entities', () => {
            expect(
                escapeTelegramHtml(
                    '<a href="https://example.com/release?a=1&b=2&amp;c=3&#38;d=4">Notes</a>',
                ),
            ).toEqual(
                '<a href="https://example.com/release?a=1&amp;b=2&amp;c=3&#38;d=4">Notes</a>',
            );
            expect(
                escapeTelegramHtml(
                    '<a href=\'https://example.com/search?q="wud"&page=1\'>Search</a>',
                ),
            ).toEqual(
                '<a href="https://example.com/search?q=&quot;wud&quot;&amp;page=1">Search</a>',
            );
            expect(
                escapeTelegramHtml(
                    '<a href="https://example.com?x=1&nbsp;y=2">Link</a>',
                ),
            ).toEqual(
                '<a href="https://example.com?x=1&amp;nbsp;y=2">Link</a>',
            );
        });
    });

    describe('unsupported tags, invalid attributes, and lone angle brackets', () => {
        test.each([
            ['<web>', '&lt;web&gt;'],
            ['<1>', '&lt;1&gt;'],
            ['<app> & service', '&lt;app&gt; &amp; service'],
            ['error: <nil>', 'error: &lt;nil&gt;'],
            ['line1<br>line2', 'line1&lt;br&gt;line2'],
            ['line1<br/>line2', 'line1&lt;br/&gt;line2'],
            [
                '<script>alert(1)</script>',
                '&lt;script&gt;alert(1)&lt;/script&gt;',
            ],
            ['<div class="x">hi</div>', '&lt;div class="x"&gt;hi&lt;/div&gt;'],
            ['<> and </>', '&lt;&gt; and &lt;/&gt;'],
            ['< b>hi</ b>', '&lt; b&gt;hi&lt;/ b&gt;'],
            ['<b/>', '&lt;b/&gt;'],
        ])('escapes unsupported tag: %s', (input, expected) => {
            expect(escapeTelegramHtml(input)).toEqual(expected);
        });

        test.each([
            ['<b class="x">bold</b>', '&lt;b class="x"&gt;bold&lt;/b&gt;'],
            [
                '<pre class="language-ts">x</pre>',
                '&lt;pre class="language-ts"&gt;x&lt;/pre&gt;',
            ],
            ['<a href="">empty</a>', '&lt;a href=""&gt;empty&lt;/a&gt;'],
            ['<a href="   ">blank</a>', '&lt;a href="   "&gt;blank&lt;/a&gt;'],
            [
                '<a href="https://a.com" target="_blank">link</a>',
                '&lt;a href="https://a.com" target="_blank"&gt;link&lt;/a&gt;',
            ],
            [
                '<a href="https://a.com" target="_blank"><b>still bold</b></a>',
                '&lt;a href="https://a.com" target="_blank"&gt;<b>still bold</b>&lt;/a&gt;',
            ],
            ['<span>plain</span>', '&lt;span&gt;plain&lt;/span&gt;'],
            [
                '<span class="other">text</span>',
                '&lt;span class="other"&gt;text&lt;/span&gt;',
            ],
            [
                '<blockquote class="x">q</blockquote>',
                '&lt;blockquote class="x"&gt;q&lt;/blockquote&gt;',
            ],
            [
                '<blockquote expandable="true">q</blockquote>',
                '&lt;blockquote expandable="true"&gt;q&lt;/blockquote&gt;',
            ],
            ['<tg-emoji>👍</tg-emoji>', '&lt;tg-emoji&gt;👍&lt;/tg-emoji&gt;'],
            [
                '<tg-emoji emoji-id="abc">👍</tg-emoji>',
                '&lt;tg-emoji emoji-id="abc"&gt;👍&lt;/tg-emoji&gt;',
            ],
            [
                '<code class="other">x</code>',
                '&lt;code class="other"&gt;x&lt;/code&gt;',
            ],
            ['</b attr="1">', '&lt;/b attr="1"&gt;'],
        ])('rejects invalid attributes: %s', (input, expected) => {
            expect(escapeTelegramHtml(input)).toEqual(expected);
        });

        test('handles lone angle brackets without swallowing following valid tags', () => {
            expect(escapeTelegramHtml('5 < 10 and <b>ok</b>')).toEqual(
                '5 &lt; 10 and <b>ok</b>',
            );
            expect(escapeTelegramHtml('1.0.0 -> 2.0.0')).toEqual(
                '1.0.0 -&gt; 2.0.0',
            );
            expect(escapeTelegramHtml('a < b < c')).toEqual('a &lt; b &lt; c');
            expect(escapeTelegramHtml('trailing <')).toEqual('trailing &lt;');
            expect(escapeTelegramHtml('<a href="https://a.com"')).toEqual(
                '&lt;a href="https://a.com"',
            );
        });
    });

    describe('stack validation and unbalanced or overlapping tags', () => {
        test('demotes unclosed opening tags at EOF', () => {
            expect(escapeTelegramHtml('<b>unclosed')).toEqual(
                '&lt;b&gt;unclosed',
            );
            expect(escapeTelegramHtml('<b><i>unclosed')).toEqual(
                '&lt;b&gt;&lt;i&gt;unclosed',
            );
            expect(
                escapeTelegramHtml(
                    '<a href="https://example.com?a=1&b=2">unclosed',
                ),
            ).toEqual(
                '&lt;a href="https://example.com?a=1&amp;b=2"&gt;unclosed',
            );
        });

        test('demotes unmatched closing tags', () => {
            expect(escapeTelegramHtml('</b>')).toEqual('&lt;/b&gt;');
            expect(escapeTelegramHtml('hello</b>world')).toEqual(
                'hello&lt;/b&gt;world',
            );
            expect(escapeTelegramHtml('hello</B>world')).toEqual(
                'hello&lt;/b&gt;world',
            );
        });

        test('demotes overlapping and misnested tags', () => {
            expect(escapeTelegramHtml('<b><i>x</b></i>')).toEqual(
                '<b>&lt;i&gt;x</b>&lt;/i&gt;',
            );
            expect(escapeTelegramHtml('<b>hello <i>world</b>')).toEqual(
                '<b>hello &lt;i&gt;world</b>',
            );
            expect(escapeTelegramHtml('<b>hello <i>world</i>')).toEqual(
                '&lt;b&gt;hello <i>world</i>',
            );
        });

        test('handles nested identical inline tags and rejects nested blockquote or anchor', () => {
            expect(escapeTelegramHtml('<b><b>double</b></b>')).toEqual(
                '<b><b>double</b></b>',
            );
            expect(
                escapeTelegramHtml(
                    '<blockquote>a <blockquote>b</blockquote> c</blockquote>',
                ),
            ).toEqual(
                '<blockquote>a &lt;blockquote&gt;b</blockquote> c&lt;/blockquote&gt;',
            );
            expect(
                escapeTelegramHtml(
                    '<a href="https://a.com">a <a href="https://b.com">b</a></a>',
                ),
            ).toEqual(
                '<a href="https://a.com">a &lt;a href="https://b.com"&gt;b</a>&lt;/a&gt;',
            );
        });
    });

    describe('code, pre, and blockquote nesting rules', () => {
        test('suppresses all inner tags inside code and non-code tags inside pre', () => {
            expect(
                escapeTelegramHtml('<code><b>not bold</b> & <app></code>'),
            ).toEqual(
                '<code>&lt;b&gt;not bold&lt;/b&gt; &amp; &lt;app&gt;</code>',
            );
            expect(
                escapeTelegramHtml('<pre><b>not bold</b> & 1 < 2</pre>'),
            ).toEqual('<pre>&lt;b&gt;not bold&lt;/b&gt; &amp; 1 &lt; 2</pre>');
            expect(
                escapeTelegramHtml(
                    '<pre><code class="language-ts">if (a < b && c > d) { return "<b>"; }</code></pre>',
                ),
            ).toEqual(
                '<pre><code class="language-ts">if (a &lt; b &amp;&amp; c &gt; d) { return "&lt;b&gt;"; }</code></pre>',
            );
            expect(
                escapeTelegramHtml('<code><code>nested</code></code>'),
            ).toEqual('<code>&lt;code&gt;nested</code>&lt;/code&gt;');
            expect(escapeTelegramHtml('<pre><pre>nested</pre></pre>')).toEqual(
                '<pre>&lt;pre&gt;nested</pre>&lt;/pre&gt;',
            );
            expect(escapeTelegramHtml('<pre><code>unclosed</pre>')).toEqual(
                '&lt;pre&gt;&lt;code&gt;unclosed&lt;/pre&gt;',
            );
        });

        test('cleanly closes and reopens inline formatting tags around code, pre, and blockquote', () => {
            expect(
                escapeTelegramHtml('<b>hello <code>world</code>!</b>'),
            ).toEqual('<b>hello </b><code>world</code><b>!</b>');
            expect(escapeTelegramHtml('<b><code>world</code></b>')).toEqual(
                '<code>world</code>',
            );
            expect(
                escapeTelegramHtml('<b><code>a</code><code>b</code></b>'),
            ).toEqual('<code>a</code><code>b</code>');
            expect(
                escapeTelegramHtml('<b><i>hello <code>world</code>!</i></b>'),
            ).toEqual('<b><i>hello </i></b><code>world</code><b><i>!</i></b>');
            expect(
                escapeTelegramHtml('<b>hello <pre>code</pre> world</b>'),
            ).toEqual('<b>hello </b><pre>code</pre><b> world</b>');
            expect(
                escapeTelegramHtml(
                    '<b>hello <blockquote>quote</blockquote> world</b>',
                ),
            ).toEqual(
                '<b>hello </b><blockquote>quote</blockquote><b> world</b>',
            );
            expect(
                escapeTelegramHtml(
                    '<b>hello <blockquote expandable>quote</blockquote> world</b>',
                ),
            ).toEqual(
                '<b>hello </b><blockquote expandable>quote</blockquote><b> world</b>',
            );
            expect(
                escapeTelegramHtml(
                    '<blockquote><b>hello <code>world</code>!</b></blockquote>',
                ),
            ).toEqual(
                '<blockquote><b>hello </b><code>world</code><b>!</b></blockquote>',
            );
            expect(
                escapeTelegramHtml(
                    '<i><a href="https://a.com">see <code>cmd</code> here</a></i>',
                ),
            ).toEqual(
                '<i><a href="https://a.com">see </a></i><code>cmd</code><i><a href="https://a.com"> here</a></i>',
            );
            expect(escapeTelegramHtml('<b><i></i><code>x</code></b>')).toEqual(
                '<b><i></i></b><code>x</code>',
            );
            expect(
                escapeTelegramHtml('<b>hello <i><code>x</code></i>!</b>'),
            ).toEqual('<b>hello </b><code>x</code><b>!</b>');
        });

        test('demotes unclosed inline or block tags even when split around code or blockquote', () => {
            expect(escapeTelegramHtml('<b>hello <code>world</code>!')).toEqual(
                '&lt;b&gt;hello <code>world</code>!',
            );
            expect(escapeTelegramHtml('<b><code>world</code>')).toEqual(
                '&lt;b&gt;<code>world</code>',
            );
            expect(escapeTelegramHtml('<b>hello <code>world')).toEqual(
                '&lt;b&gt;hello &lt;code&gt;world',
            );
            expect(
                escapeTelegramHtml('<b>hello <blockquote>world</b>'),
            ).toEqual('&lt;b&gt;hello &lt;blockquote&gt;world&lt;/b&gt;');
        });
    });

    describe('idempotency', () => {
        test.each([
            '<b>Update</b> for <code>nginx</code> (<a href="https://example.com?a=1&b=2">notes</a>)',
            '5 < 10 & <web> -> <b>ok</b>',
            '<b><i>x</b></i>',
            '<b>hello <code>world</code>!</b>',
            '<code><b>raw</b> & <nil></code>',
            '<pre><code class="language-js">a < b && c > d</code></pre>',
            '<b>unclosed <code>x</code>',
        ])('is idempotent for: %s', (input) => {
            const once = escapeTelegramHtml(input);
            expect(escapeTelegramHtml(once)).toEqual(once);
        });
    });
});

describe('formatTelegramHtmlBold', () => {
    test('handles empty and whitespace-only strings', () => {
        expect(formatTelegramHtmlBold('')).toEqual('<b></b>');
        expect(formatTelegramHtmlBold('   ')).toEqual('<b>   </b>');
    });

    test('wraps plain text and escapes unsafe characters', () => {
        expect(formatTelegramHtmlBold('Test Title')).toEqual(
            '<b>Test Title</b>',
        );
        expect(formatTelegramHtmlBold('Update for <web> & "db"')).toEqual(
            '<b>Update for &lt;web&gt; &amp; "db"</b>',
        );
    });

    test('keeps code, pre, and blockquote outside bold tags', () => {
        expect(formatTelegramHtmlBold('Update for <code>nginx</code>')).toEqual(
            '<b>Update for </b><code>nginx</code>',
        );
        expect(formatTelegramHtmlBold('<code>nginx</code>')).toEqual(
            '<code>nginx</code>',
        );
        expect(
            formatTelegramHtmlBold(
                'Update <code>nginx</code> to <code>1.27</code>!',
            ),
        ).toEqual(
            '<b>Update </b><code>nginx</code><b> to </b><code>1.27</code><b>!</b>',
        );
        expect(formatTelegramHtmlBold('Update <pre>code</pre> now')).toEqual(
            '<b>Update </b><pre>code</pre><b> now</b>',
        );
        expect(
            formatTelegramHtmlBold('Alert <blockquote>details</blockquote>'),
        ).toEqual('<b>Alert </b><blockquote>details</blockquote>');
        expect(
            formatTelegramHtmlBold(
                'Alert <blockquote expandable>details</blockquote>',
            ),
        ).toEqual('<b>Alert </b><blockquote expandable>details</blockquote>');
    });

    test('preserves inline formatting and links inside bold and escapes unbalanced tags', () => {
        expect(
            formatTelegramHtmlBold(
                'Update <i>nginx</i> (<a href="https://example.com?a=1&b=2">notes</a>)',
            ),
        ).toEqual(
            '<b>Update <i>nginx</i> (<a href="https://example.com?a=1&amp;b=2">notes</a>)</b>',
        );
        expect(
            formatTelegramHtmlBold('Rollback of app (unbalanced <b> here)'),
        ).toEqual('<b>Rollback of app (unbalanced &lt;b&gt; here)</b>');
        expect(formatTelegramHtmlBold('foo</b>bar')).toEqual(
            '<b>foo&lt;/b&gt;bar</b>',
        );
    });
});
