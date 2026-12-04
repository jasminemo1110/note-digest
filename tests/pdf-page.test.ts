import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {currentPdfPage, pdfPageParagraphs} from '../src/pdf-page';

function layerWith(items: [text: string, x: number, y: number, width: number, height: number][]) {
  const {document} = new JSDOM('<div class="textLayer"></div>').window;
  const layer = document.querySelector('.textLayer')!;
  items.forEach(([text,x,y,width,height], index) => {
    const span = document.createElement('span');
    span.dataset.idx = String(index);
    span.textContent = text;
    span.getBoundingClientRect = () => new document.defaultView!.DOMRect(x,y,width,height);
    layer.append(span);
  });
  return layer;
}

test('PDF current page comes from the viewer control and page paragraphs follow line and indentation geometry', () => {
  const {document} = new JSDOM('<main><input type="number" class="pdf-page-input" value="4"></main>').window;
  const content = document.querySelector('main')!;
  assert.equal(currentPdfPage(content), 4);
  content.querySelector('input')!.value = '';
  assert.equal(currentPdfPage(content), undefined);

  const layer = layerWith([
    ['Learning Together', 40, 20, 125, 28],
    ['The book', 40, 90, 50, 16], ['asks how readers build sys‑', 97, 90, 167, 16],
    ['tems for shared learning.', 40, 111, 135, 16],
    ['One chapter focuses on', 57, 132, 207, 16], ['questions students ask.', 40, 153, 136, 16],
    ['Author Biography', 40, 204, 120, 16], ['4', 275, 246, 10, 14],
  ]);
  assert.deepEqual(pdfPageParagraphs(layer), ['Learning Together', 'The book asks how readers build systems for shared learning.',
    'One chapter focuses on questions students ask.', 'Author Biography']);
});

test('PDF pages with conflicting column order or no readable text use the existing selection fallback', () => {
  assert.throws(() => pdfPageParagraphs(layerWith([
    ['First column begins here', 30, 50, 140, 16], ['Second line of the first column', 30, 71, 178, 16],
    ['Second column starts below the same heading', 230, 50, 220, 16],
  ])), /阅读顺序暂时无法确认/);
  assert.throws(() => pdfPageParagraphs(layerWith([
    ['Left column body', 30, 50, 130, 16], ['Right column body', 230, 50, 130, 16],
  ])), /划选/);
  assert.throws(() => pdfPageParagraphs(layerWith([])), /没有可读取的英文文字/);
});
