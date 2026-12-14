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
  // Run pending dismissals on demand, without sleeping through the hover delay.
  const timers = new Set<() => void>();
  const schedule = (cb: () => void) => { timers.add(cb); return cb; };
  const runTimers = () => { for (const cb of timers) cb(); timers.clear(); };
  new Function('window', 'document', 'MutationObserver', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', SCRIPT)(
    window, document, window.MutationObserver, raf, schedule, (cb: () => void) => timers.delete(cb));
  const hover = (selector: string) => document.querySelector(selector)!.dispatchEvent(new window.Event('mouseover', { bubbles: true }));
  const move = (from: string, to: string) => {
    document.querySelector(from)!.dispatchEvent(Object.assign(new window.Event('mouseout', { bubbles: true }), {
      relatedTarget: document.querySelector(to),
    }));
    hover(to);
  };
  const shown = (selector: string) => {
    const el = document.querySelector(selector) as HTMLElement | null;
    return el && el.style.display !== 'none' ? el.textContent ?? '' : undefined;
  };
  const scrolledTo: string[] = [];
  (window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = function (this: HTMLElement) {
    if (this.id) scrolledTo.push(this.id);
  };
  // The last element focused, which linkedom doesn't track
  let focused: HTMLElement | null = null;
  (window.HTMLElement.prototype as unknown as { focus: () => void }).focus = function (this: HTMLElement) {
    focused = this;
  };
  const click = (selector: string) => {
    const event = new window.Event('click', { bubbles: true, cancelable: true });
    document.querySelector(selector)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { window, document, hover, move, click, runTimers, focused: () => focused, scrolledTo, tooltip: () => shown('.manuscript-markdown-tooltip'), popup: () => shown('.manuscript-markdown-citation-hover'), menu: () => shown('.manuscript-markdown-footnote-menu') };
}

// A note with two references, as the plugin writes them (see preview-footnotes.ts)
const NOTES = '<p>First claim<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-a-1" data-footnote="mm-fn-a"><a href="#mm-fn-a">1</a></sup> here.</p>'
  + '<p>Second claim<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-a-2" data-footnote="mm-fn-a"><a href="#mm-fn-a">1</a></sup> there.</p>'
  + '<p>Third<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-b-1" data-footnote="mm-fn-b"><a href="#mm-fn-b">2</a></sup>.</p>'
  + '<section class="manuscript-markdown-footnotes">'
  + '<div class="manuscript-markdown-footnote" id="mm-fn-a"><a class="manuscript-markdown-footnote-backref" href="#mm-fnref-a-1" data-references="mm-fnref-a-1 mm-fnref-a-2">1</a><div class="manuscript-markdown-footnote-body"><p>The note on <em>both</em>.</p></div></div>'
  + '<div class="manuscript-markdown-footnote" id="mm-fn-b"><a class="manuscript-markdown-footnote-backref" href="#mm-fnref-b-1" data-references="mm-fnref-b-1">2</a><div class="manuscript-markdown-footnote-body"><p>Only one.</p></div></div>'
  + '</section>';

const POPUP = '<span class="manuscript-markdown-citation-popup"><span class="manuscript-markdown-citation-item">Doe, J. (2019). A book.</span></span>';
const COMMENTED_NOTE = '<p><mark data-comment="Check the source">Claim<sup class="manuscript-markdown-footnote-ref" data-footnote="note">1</sup></mark></p>'
  + '<div id="note"><div class="manuscript-markdown-footnote-body"><mark data-comment="Check the link"><a href="#source">Source</a></mark></div></div>';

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

  test('the pointer can cross the gap to a comment and leave it again', () => {
    const p = page('<p><mark data-comment="Plain note">text</mark></p>');
    const tooltip = p.document.querySelector('.manuscript-markdown-tooltip') as HTMLElement;
    p.hover('mark');
    p.move('mark', 'p');
    expect(p.tooltip()).toBe('Plain note');
    expect(tooltip.style.pointerEvents).not.toBe('none');
    p.move('p', '.manuscript-markdown-tooltip');
    p.runTimers();
    expect(p.tooltip()).toBe('Plain note');
    p.move('.manuscript-markdown-tooltip', 'p');
    p.runTimers();
    expect(p.tooltip()).toBeUndefined();
  });

  test('the pointer can cross a commented highlight to reach its footnote popup', () => {
    const p = page(COMMENTED_NOTE);
    p.hover('sup');
    p.move('sup', 'mark');
    p.move('mark', '.manuscript-markdown-citation-hover');
    p.runTimers();
    expect(p.popup()).toContain('Source');
    expect(p.tooltip()).toBeUndefined();
  });

  test('following a link in a note closes the comment on the link too', () => {
    const p = page(COMMENTED_NOTE);
    const link = '.manuscript-markdown-citation-hover a';
    p.hover('sup');
    p.move('sup', link);
    expect(p.tooltip()).toBe('Check the link');
    p.click(link);
    p.runTimers();
    expect(p.popup()).toBeUndefined();
    expect(p.tooltip()).toBeUndefined();
  });

  test.each([
    ['note', NOTES, '#mm-fnref-a-1', '.manuscript-markdown-citation-hover', 280, 16],
    ['comment', '<mark data-comment="Thread">text</mark>', 'mark', '.manuscript-markdown-tooltip', 280, 16],
    ['comment on a full page of text', '<mark data-comment="Thread">text</mark>', 'mark', '.manuscript-markdown-tooltip', -100, 900],
  ])('a tall %s scrolls on the side with more room', (_kind, body, anchor, selector, top, height) => {
    const p = page(body);
    const box = (top: number, height: number) => ({ top, bottom: top + height, left: 100, right: 120, width: 20, height });
    const target = p.document.querySelector(anchor)!;
    const popup = p.document.querySelector(selector) as HTMLElement;
    Object.assign(target, { getBoundingClientRect: () => box(top, height) });
    Object.assign(popup, { getBoundingClientRect: () => box(0, 500) });
    // Linkedom sets the view's size on globalThis.
    const view = p.window as unknown as { innerHeight: number; innerWidth: number };
    const was = { innerHeight: view.innerHeight, innerWidth: view.innerWidth };
    try {
      Object.assign(view, { innerHeight: 600, innerWidth: 1000 });
      target.dispatchEvent(Object.assign(new p.window.Event('mouseover', { bubbles: true }), { clientX: 110, clientY: 296 }));
    } finally {
      Object.assign(view, was);
    }
    // 296px below the text (600 - 296 - 8), or below the pointer where
    // the highlight extends past both edges of the view.
    expect(popup.style.maxHeight).toBe('296px');
    expect(popup.style.top).toBe('300px');
  });

  test('scrolling a comment keeps its place until a different thread opens', () => {
    const p = page('<mark id="a" data-comment="First">one</mark> <mark id="b" data-comment="Second">two</mark>');
    const tooltip = p.document.querySelector('.manuscript-markdown-tooltip') as HTMLElement;
    p.hover('#a');
    p.move('#a', '.manuscript-markdown-tooltip');
    tooltip.scrollTop = 100;
    tooltip.dispatchEvent(new p.window.Event('scroll', { bubbles: true }));
    expect(p.tooltip()).toBe('First');
    p.move('.manuscript-markdown-tooltip', '#a');
    expect(tooltip.scrollTop).toBe(100);
    p.move('#a', '#b');
    expect(p.tooltip()).toBe('Second');
    expect(tooltip.scrollTop).toBe(0);
    p.window.dispatchEvent(new p.window.Event('scroll'));
    expect(p.tooltip()).toBeUndefined();
  });
});

describe('preview note script', () => {
  test('a reference shows its note\'s text on hover, without the note\'s IDs', () => {
    const p = page(NOTES);
    p.hover('#mm-fnref-a-2');
    expect(p.popup()).toBe('The note on both.');
    expect(p.document.querySelectorAll('[id="mm-fn-a"]').length).toBe(1);
  });

  test('a click on a reference goes to its note', () => {
    const p = page(NOTES);
    expect(p.click('#mm-fnref-a-2 a')).toBe(true);
    expect(p.scrolledTo).toEqual(['mm-fn-a']);
  });

  test('a click on a note\'s number goes back to its one reference', () => {
    const p = page(NOTES);
    expect(p.click('#mm-fn-b .manuscript-markdown-footnote-backref')).toBe(true);
    expect(p.scrolledTo).toEqual(['mm-fnref-b-1']);
    expect(p.menu()).toBeUndefined();
  });

  test('a note with several references offers each, with its text, to go back to', () => {
    const p = page(NOTES);
    expect(p.click('#mm-fn-a .manuscript-markdown-footnote-backref')).toBe(true);
    expect(p.scrolledTo).toEqual([]);
    const items = [...p.document.querySelectorAll('.manuscript-markdown-footnote-menu-item')].map(item => item.textContent);
    expect(items).toEqual(['First claim1 here.', 'Second claim1 there.']);
    expect(p.click('.manuscript-markdown-footnote-menu-item[data-reference="mm-fnref-a-2"]')).toBe(true);
    expect(p.scrolledTo).toEqual(['mm-fnref-a-2']);
    expect(p.menu()).toBeUndefined();
  });

  test('the menu starts on the reference the last click came from', () => {
    const p = page(NOTES);
    p.click('#mm-fnref-a-2 a');
    p.click('#mm-fn-a .manuscript-markdown-footnote-backref');
    expect(p.focused()?.getAttribute('data-reference')).toBe('mm-fnref-a-2');
  });

  test('Escape closes the menu, back on the number that opened it', () => {
    const p = page(NOTES);
    p.click('#mm-fn-a .manuscript-markdown-footnote-backref');
    const escape = Object.assign(new p.window.Event('keydown', { bubbles: true }), { key: 'Escape' });
    p.document.dispatchEvent(escape);
    expect(p.menu()).toBeUndefined();
    expect(p.focused()).toBe(p.document.querySelector('#mm-fn-a .manuscript-markdown-footnote-backref'));
  });

  test('going back by keyboard to a reference in a link\'s text focuses that link', () => {
    const p = page('<p><a href="https://example.com">see<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-c-1" data-footnote="mm-fn-c">1</sup></a></p>'
      + '<div class="manuscript-markdown-footnote" id="mm-fn-c"><a class="manuscript-markdown-footnote-backref" href="#mm-fnref-c-1" data-references="mm-fnref-c-1">1</a><div class="manuscript-markdown-footnote-body"><p>C.</p></div></div>');
    p.click('#mm-fn-c .manuscript-markdown-footnote-backref');
    expect(p.scrolledTo).toEqual(['mm-fnref-c-1']);
    expect(p.focused()).toBe(p.document.querySelector('a[href="https://example.com"]'));
  });

  test('a new render of the page closes the menu', () => {
    const p = page(NOTES);
    p.click('#mm-fn-a .manuscript-markdown-footnote-backref');
    expect(p.menu()).toBeDefined();
    p.window.dispatchEvent(new p.window.Event('vscode.markdown.updateContent'));
    expect(p.menu()).toBeUndefined();
  });
});
