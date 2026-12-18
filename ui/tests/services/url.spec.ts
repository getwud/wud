import { getSafeExternalUrl } from '@/services/url';

describe('url service (getSafeExternalUrl)', () => {
  it('accepts valid http and https URLs and trims surrounding whitespace', () => {
    expect(getSafeExternalUrl('https://example.com')).toBe('https://example.com');
    expect(getSafeExternalUrl('http://example.com/docs?a=1#b')).toBe(
      'http://example.com/docs?a=1#b',
    );
    expect(getSafeExternalUrl('  https://release-1.0.0.acme.com  ')).toBe(
      'https://release-1.0.0.acme.com',
    );
  });

  it('rejects null, undefined, non-strings, and empty/whitespace-only strings', () => {
    expect(getSafeExternalUrl(undefined)).toBeUndefined();
    expect(getSafeExternalUrl(null)).toBeUndefined();
    expect(getSafeExternalUrl('')).toBeUndefined();
    expect(getSafeExternalUrl('   ')).toBeUndefined();
    expect(getSafeExternalUrl(123 as unknown as string)).toBeUndefined();
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'https://user:pass@example.com/path',
    'http://user@example.com/path',
    'https://example.com/a\nb',
    'https://example.com/a\rb',
    'https://example.com/a\x00b',
    'https://example.com/a\x7fb',
    'not-a-valid-url',
  ])('rejects unsafe or invalid URL: %s', (url) => {
    expect(getSafeExternalUrl(url)).toBeUndefined();
  });
});
