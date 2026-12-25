import { assertSafeSvg, MAX_SVG_LENGTH } from './svg-icon.util';

const wrap = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`;

describe('assertSafeSvg', () => {
  it('accepts ordinary icons, including local references', () => {
    for (const inner of [
      '<path d="M1 1h2" stroke="currentColor"/>',
      '<defs><path id="a" d="M0 0"/></defs><use href="#a"/><g fill="url(#g)" clip-path="url(\'#c\')"/>',
    ]) {
      expect(assertSafeSvg(`  ${wrap(inner)}\n`)).toBe(wrap(inner));
    }
  });

  it.each([
    '<script>alert(1)</script>',
    '<svg:script>1</svg:script>',
    '<foreignObject><p/></foreignObject>',
    '<path onload="x()"/>',
    '<path d=""onclick="x()"/>',
    '<use href="https://evil.test/a.svg#a"/>',
    "<use xlink:href='data:image/svg+xml,x'/>",
    '<image href="#a"/>',
    '<path style="fill:url(https://evil.test/a)"/>',
    '<path style="fill:url( \'//evil.test/a\')"/>',
    '<style>@import "https://evil.test/a.css";</style>',
  ])('rejects %s', (inner) => {
    expect(() => assertSafeSvg(wrap(inner))).toThrow();
  });

  it('rejects non-SVG text, a missing viewBox and oversized files', () => {
    expect(() => assertSafeSvg('salom')).toThrow();
    expect(() => assertSafeSvg('<svg><path/></svg>')).toThrow();
    expect(() => assertSafeSvg(wrap('a'.repeat(MAX_SVG_LENGTH)))).toThrow();
  });
});
