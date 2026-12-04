import type { Anchor } from './anchors';
import { samePdfVersion, type PdfRecordPosition, type PdfVersion } from './core';
import { pdfRangeLocator } from './pdf-selection';

export interface PdfHighlight { anchor: Anchor; pdf: PdfRecordPosition }
const pageSelector = '.page[data-page-number]';
const textLayerSelector = `${pageSelector} .textLayer`;

function drawOverlay(page: HTMLElement, ranges: Range[], cssClass: string): HTMLElement | undefined {
  const bounds = page.getBoundingClientRect();
  const document = page.ownerDocument;
  const overlay = document.createElement('div');
  overlay.className = cssClass;
  overlay.setAttribute('aria-hidden', 'true');
  for (const range of ranges) {
    for (const rect of Array.from(range.getClientRects())) {
      if (!rect.width || !rect.height) continue;
      const mark = document.createElement('span');
      Object.assign(mark.style, {left:`${rect.left - bounds.left - page.clientLeft}px`, top:`${rect.top - bounds.top - page.clientTop}px`,
        width:`${rect.width}px`, height:`${rect.height}px`});
      overlay.append(mark);
    }
  }
  if (!overlay.childElementCount) return;
  page.append(overlay);
  return overlay;
}

export function flashPdfRange(range: Range): () => void {
  const target = range.startContainer.parentElement;
  const page = target?.closest<HTMLElement>(pageSelector);
  const host = page?.ownerDocument.defaultView;
  if (!page || !host) return () => {};
  target?.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'});
  const overlay = drawOverlay(page, [range], 'note-digest-pdf-flash');
  if (!overlay) return () => {};
  const timeout = host.setTimeout(() => overlay.remove(), 1400);
  return () => { host.clearTimeout(timeout); overlay.remove(); };
}

function redrawPage(page: HTMLElement, layer: Element, cards: PdfHighlight[], version: PdfVersion) {
  const locate = pdfRangeLocator(layer);
  if (!locate) return;
  const ranges = cards.flatMap(({anchor, pdf}) => {
    const range = locate(anchor, pdf.offset, !!pdf.version && samePdfVersion(pdf.version, version));
    return range ? [range] : [];
  });
  return drawOverlay(page, ranges, 'note-digest-pdf-highlights');
}

/** The viewer renders pages on demand and can replace or rescale their text layers. */
export function watchPdfHighlights(content: HTMLElement, initialVersion: PdfVersion, cards: PdfHighlight[]) {
  const host = content.ownerDocument.defaultView!;
  const overlays = new Map<Element, HTMLElement | undefined>();
  const dirty = new Set<Element>();
  let byPage = new Map<number, PdfHighlight[]>();
  let version = initialVersion;
  let frame: number | undefined;

  const forget = (layer: Element) => {
    resize?.unobserve(layer);
    overlays.get(layer)?.remove();
    overlays.delete(layer);
  };
  const render = () => {
    frame = undefined;
    const current = new Set<Element>();
    for (const layer of Array.from(content.querySelectorAll(textLayerSelector))) {
      const page = layer.closest<HTMLElement>(pageSelector)!;
      const highlights = byPage.get(Number(page.dataset.pageNumber));
      if (!highlights || !layer.querySelector('.endOfContent')) continue;
      current.add(layer);
      const newLayer = !overlays.has(layer);
      if (newLayer) resize?.observe(layer);
      if (newLayer || dirty.has(layer)) {
        overlays.get(layer)?.remove();
        overlays.set(layer, redrawPage(page, layer, highlights, version));
      }
    }
    for (const layer of overlays.keys()) if (!current.has(layer)) forget(layer);
    dirty.clear();
  };
  const schedule = () => { frame ??= host.requestAnimationFrame(render); };
  const resize = typeof host.ResizeObserver === 'function' ? new host.ResizeObserver(entries => {
    for (const entry of entries) dirty.add(entry.target);
    schedule();
  }) : undefined;
  const changes = new host.MutationObserver(mutations => {
    let relevant = false;
    for (const mutation of mutations) {
      const parent = mutation.target.nodeType === 1 ? mutation.target as Element : mutation.target.parentElement;
      const layer = parent?.closest('.textLayer');
      if (layer) { dirty.add(layer); relevant = true; continue; }
      // Ignore mutations to the overlay itself and unrelated controls.
      relevant ||= [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)].some(node => {
        if (node.nodeType !== 1) return false;
        const element = node as Element;
        return element.matches('.textLayer') || !!element.querySelector('.textLayer');
      });
    }
    if (relevant) schedule();
  });
  changes.observe(content, {subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['data-main-rotation']});

  const refresh = (nextVersion: PdfVersion, nextCards: PdfHighlight[]) => {
    version = nextVersion;
    byPage = new Map();
    for (const card of nextCards) {
      const page = card.pdf.page;
      const list = byPage.get(page);
      if (list) list.push(card);
      else byPage.set(page, [card]);
    }
    for (const layer of overlays.keys()) dirty.add(layer);
    schedule();
  };
  refresh(initialVersion, cards);
  return {refresh, dispose() {
    changes.disconnect();
    if (frame !== undefined) host.cancelAnimationFrame(frame);
    for (const layer of overlays.keys()) forget(layer);
    resize?.disconnect();
    dirty.clear();
  }};
}
