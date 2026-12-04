import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextExpressionSelection, normalizeWordLookup} from '../src/core';
import {isPdfTextRange, locatePdfRange, parsePdfSourceLink, pdfSelection} from '../src/pdf-selection';

const version = {mtime:1000, size:4000};
const path = 'Books/A book.pdf';

function setup(markup: string) {
  const {document} = new JSDOM(`<div class="page" data-page-number="2"><div class="textLayer">${markup}</div></div>`).window;
  const range = document.createRange();
  const node = (selector: string) => document.querySelector(selector)!.firstChild!;
  return {document, range, node};
}

test('a wrapped PDF selection is readable and the selected occurrence remains aligned to its sentence', () => {
  const {range, node} = setup('<span class="markedContent"><span id="a">We build sys‑</span><br><span id="b">tems that work.</span></span>');
  range.setStart(node('#a'), 9);
  range.setEnd(node('#b'), 4);
  assert.equal(isPdfTextRange(range), true);
  const selection = pdfSelection(range, path, version);
  assert.deepEqual(selection, {path, pdf:{...version, page:2, offset:9}, text:'systems',
    context:'We build systems that work.', contextOffset:9});
  const expression = contextExpressionSelection(selection, 'build systems');
  assert.ok(expression && 'pdf' in expression);
  assert.equal(expression.pdf.offset, 3);

  range.setEnd(node('#b'), 2);
  const corrected = normalizeWordLookup(pdfSelection(range, path, version));
  assert.equal(corrected.text, 'systems');
  assert.equal(corrected.pdf.offset, 9);
  assert.equal(corrected.originalSelection?.text, 'syste');

  const layer = node('#a').parentElement!.closest('.textLayer')!;
  const relocated = locatePdfRange(layer, {block:selection.context, offset:9, text:'systems'}, 9, true);
  assert.equal(relocated?.startOffset, 9);
  assert.equal(relocated?.endOffset, 4);
  assert.equal(relocated?.toString(), 'sys‑tems');
});

test('PDF jump distinguishes identical contexts on the original version and otherwise requires a unique match', () => {
  const {document, node} = setup('<span id="a">We learn. </span><span id="b">We learn. </span><span id="c">Others learn quickly.</span>');
  const layer = document.querySelector('.textLayer')!;
  const identical = {block:'We learn.', offset:3, text:'learn'};
  const jump = locatePdfRange(layer, identical, 'We learn. We '.length, true);
  assert.equal(jump?.startContainer, node('#b'));
  assert.equal(jump?.toString(), 'learn');
  assert.equal(locatePdfRange(layer, identical, 'We learn. We '.length, false), undefined);
  const unique = {block:'Others learn quickly.', offset:7, text:'learn'};
  assert.equal(locatePdfRange(layer, unique, 0, false)?.startContainer, node('#c'));
  assert.equal(locatePdfRange(layer, {...unique, block:'Others learn slowly.'}, 0, false), undefined);
});

test('PDF source links carry a safe card identifier and retain the original page as a fallback', () => {
  assert.deepEqual(parsePdfSourceLink('/Books/A%20book.pdf#page=2&note-digest=id-7'), {path,page:2,id:'id-7'});
  assert.deepEqual(parsePdfSourceLink('/Books/A%20book.pdf#page=2'), {path,page:2,id:undefined});
  assert.equal(parsePdfSourceLink('a.md#page=2&note-digest=id-7'), undefined);
  assert.equal(parsePdfSourceLink('a.pdf#page=9007199254740992'), undefined);
});

test('page offsets distinguish repeated words and a column boundary stops context', () => {
  const {range, node, document} = setup('<span id="a">Same line.</span><br><span id="b">Same word. Same line.</span>');
  for (const [id, x, y] of [['a', 50, 150], ['b', 350, 50]] as const) {
    const span = document.getElementById(id)!;
    span.getBoundingClientRect = () => new document.defaultView!.DOMRect(x, y, 160, 18);
  }
  range.setStart(node('#b'), 11);
  range.setEnd(node('#b'), 15);
  const selection = pdfSelection(range, path, version);
  assert.equal(selection.context, 'Same word. Same line.');
  assert.equal(selection.contextOffset, 11);
  assert.equal(selection.pdf.offset, 'Same line.\n\nSame word. '.length);
});

test('cross-page ranges are recognized as PDF selections but asked to stay on one page', () => {
  const {range, node, document} = setup('<span id="a">First page.</span>');
  document.body.insertAdjacentHTML('beforeend', '<div class="page" data-page-number="3"><div class="textLayer"><span id="b">Next page.</span></div></div>');
  range.setStart(node('#a'), 0);
  range.setEnd(node('#b'), 4);
  assert.equal(isPdfTextRange(range), true);
  assert.throws(() => pdfSelection(range, path, version), /同一页 PDF/);
});
