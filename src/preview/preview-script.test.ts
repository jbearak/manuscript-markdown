import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseHTML } from 'linkedom';

// The preview's hover script (media/manuscript-markdown-preview.js), run on
// a page of the plugin's HTML in a DOM

const SCRIPT = readFileSync(join(import.meta.dir, '../../media/manuscript-markdown-preview.js'), 'utf8');

function page(body: string) {
  const { window, document } = parseHTML('<html><body>' + body + '</body></html>');
  const raf = (cb: () => void) => setTimeout(cb, 0);
  new Function('window', 'document', 'MutationObserver', 'requestAnimationFrame', SCRIPT)(window, document, window.MutationObserver, raf);
  const hover = (selector: string) => document.querySelector(selector)!.dispatchEvent(new window.Event('mouseover', { bubbles: true }));
  const shown = (selector: string) => {
    const el = document.querySelector(selector) as HTMLElement | null;
    return el && el.style.display !== 'none' ? el.textContent ?? '' : undefined;
  };
  return { hover, tooltip: () => shown('.manuscript-markdown-tooltip'), popup: () => shown('.manuscript-markdown-citation-hover') };
}

const POPUP = '<span class="manuscript-markdown-citation-popup"><span class="manuscript-markdown-citation-item">Doe, J. (2019). A book.</span></span>';

describe('preview hover script', () => {
  test('a citation popup shows the comment on a highlight of the citation', () => {
    const p = page('<p><mark data-comment="Check this source"><span class="manuscript-markdown-citation">(Doe, 2019)' + POPUP + '</span></mark></p>');
    p.hover('.manuscript-markdown-citation');
    expect(p.popup()).toContain('Check this source');
    expect(p.popup()).toContain('Doe, J. (2019). A book.');
    expect(p.tooltip()).toBeUndefined();
  });

  test('a citation with no popup shows its comment in the tooltip', () => {
    const p = page('<p><mark data-comment="Check this source"><span class="manuscript-markdown-citation">[@b]</span></mark></p>');
    p.hover('.manuscript-markdown-citation');
    expect(p.tooltip()).toBe('Check this source');
  });

  test('a citation with no comment shows only its entries', () => {
    const p = page('<p><span class="manuscript-markdown-citation">(Doe, 2019)' + POPUP + '</span></p>');
    p.hover('.manuscript-markdown-citation');
    expect(p.popup()).toBe('Doe, J. (2019). A book.');
  });

  test('commented text shows its comment in the tooltip', () => {
    const p = page('<p><mark data-comment="Plain note">text</mark></p>');
    p.hover('mark');
    expect(p.tooltip()).toBe('Plain note');
  });
});
