import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextExpressionSelection, normalizeWordLookup} from '../src/core';
import {isPdfTextRange, pdfSelection} from '../src/pdf-selection';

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
