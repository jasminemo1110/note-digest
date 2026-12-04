import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {watchPdfHighlights, type PdfHighlight} from '../src/pdf-highlights';

const version = {mtime:100, size:200};
const pageMarkup = (page: number, text: string) => `<div class="page" data-page-number="${page}"><div class="textLayer"><span>${text}</span><div class="endOfContent"></div></div></div>`;

test('PDF marks follow the active records, newly rendered pages and viewer size changes', async () => {
  const dom = new JSDOM(`<main>${pageMarkup(1, 'A new word.')}</main>`, {pretendToBeVisual:true});
  const {window:host} = dom;
  const content = host.document.querySelector('main')!;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  host.requestAnimationFrame = callback => { frames.set(++nextFrame, callback); return nextFrame; };
  host.cancelAnimationFrame = id => { frames.delete(id); };
  let resized: (layer: Element) => void = () => {};
  const observed = new Set<Element>();
  Object.defineProperty(host, 'ResizeObserver', {value:class {
    constructor(callback: (entries: {target: Element}[]) => void) { resized = target => callback([{target}]); }
    observe(layer: Element) { observed.add(layer); }
    unobserve(layer: Element) { observed.delete(layer); }
    disconnect() { observed.clear(); }
  }});
  let width = 25;
  host.Range.prototype.getClientRects = () => [new host.DOMRect(8, 12, width, 18)] as unknown as DOMRectList;
  const flush = async () => {
    await Promise.resolve();
    for (const [id, frame] of [...frames]) { frames.delete(id); frame(0); }
    await Promise.resolve();
  };
  const card = (page: number, block: string, offset: number, text: string): PdfHighlight => ({
    anchor:{block, offset, text}, pdf:{page, offset, version},
  });
  const first = card(1, 'A new word.', 2, 'new');
  const second = card(2, 'Read another page.', 5, 'another');
  const mark = (page: number) => content.querySelector<HTMLElement>(`[data-page-number="${page}"] .note-digest-pdf-highlights > span`);
  const watcher = watchPdfHighlights(content, version, [first,second]);
  try {
    await flush();
    assert.equal(mark(1)?.style.width, '25px');
    assert.equal(mark(2), null);
    assert.equal(frames.size, 0, 'drawing an overlay does not trigger another frame');

    content.insertAdjacentHTML('beforeend', pageMarkup(2, 'Read another page.'));
    await flush();
    assert.equal(mark(2)?.style.width, '25px');
    const layer = content.querySelector('[data-page-number="2"] .textLayer')!;
    assert.ok(observed.has(layer));
    width = 35;
    resized(layer);
    await flush();
    assert.equal(mark(1)?.style.width, '25px');
    assert.equal(mark(2)?.style.width, '35px');

    layer.querySelector('span')!.textContent = 'Read something different.';
    await flush();
    assert.equal(mark(2), null, 'new text does not inherit an old overlay');
    layer.outerHTML = '<div class="textLayer"><span>Read another page.</span><div class="endOfContent"></div></div>';
    await flush();
    assert.equal(mark(2)?.style.width, '35px');
    assert.ok(!observed.has(layer));

    watcher.refresh(version, [second]);
    await flush();
    assert.equal(mark(1), null);
    assert.equal(content.querySelector('[data-page-number="1"] .textLayer span')?.textContent, 'A new word.');
    assert.equal(mark(2)?.style.width, '35px');
  } finally {
    watcher.dispose();
    assert.equal(mark(2), null);
    assert.equal(observed.size, 0);
    host.close();
  }
});
