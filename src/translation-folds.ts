import { SECTION_TRANSLATION_CALLOUT } from './anchors';

const selector = `.callout[data-callout="${SECTION_TRANSLATION_CALLOUT}"]`;
const legacyClass = 'note-digest-legacy-fold';
const embeds = '.internal-embed, .markdown-embed, .markdown-embed-content';

/** One Markdown view can be reused for another file. Keep its commands and observers local. */
class FoldView {
  private readonly observer: MutationObserver;
  private expanded?: boolean;
  private applied = new WeakSet<HTMLElement>();

  constructor(readonly root: HTMLElement, readonly path: string) {
    this.observer = new root.ownerDocument.defaultView!.MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || !root.contains(node)) continue;
        const element = node as HTMLElement;
        const parent = element.closest<HTMLElement>(selector);
        if (parent) this.apply(parent);
        this.scan(element);
      }
    });
    this.observer.observe(root, {childList:true, subtree:true});
    root.addEventListener('click', this.onLegacyTitle);
    root.addEventListener('keydown', this.onLegacyTitle);
  }

  refresh(expanded?: boolean): void {
    if (expanded !== undefined) {
      this.expanded = expanded;
      // Apply the new command even if a previously rendered section was off-screen.
      this.applied = new WeakSet();
    }
    this.scan(this.root);
  }

  private scan(element: HTMLElement): void {
    for (const box of element.querySelectorAll<HTMLElement>(selector)) this.apply(box);
  }

  private apply(box: HTMLElement): void {
    const title = box.querySelector<HTMLElement>(':scope > .callout-title');
    if (!title || this.applied.has(title) || box.closest(embeds)) return;
    // Obsidian can move sections in and out of the viewport. A manual toggle on
    // an existing title wins until the next explicit command, including during animations.
    this.applied.add(title);
    if (box.classList.contains('is-collapsible') || /^[+-]$/.test(box.dataset.calloutFold ?? '')) {
      if (this.expanded !== undefined && box.classList.contains('is-collapsed') === this.expanded) title.click();
      return;
    }
    // Older Note Digest callouts have no native fold control. Make the title
    // operable in this view only, leaving the stored text and undo digest intact.
    box.classList.add(legacyClass);
    title.setAttribute('role', 'button');
    title.tabIndex = 0;
    this.setLegacy(box, title, this.expanded ?? false);
  }

  private setLegacy(box: HTMLElement, title: HTMLElement, expanded: boolean): void {
    box.classList.toggle('is-collapsed', !expanded);
    title.setAttribute('aria-expanded', String(expanded));
  }

  private onLegacyTitle = (event: MouseEvent | KeyboardEvent): void => {
    if ('key' in event && event.key !== 'Enter' && event.key !== ' ') return;
    const title = (event.target as Element | null)?.closest?.<HTMLElement>(`.${legacyClass} > .callout-title`);
    const box = title?.parentElement;
    if (!title || !box || !box.matches(selector) || box.closest(embeds)) return;
    event.preventDefault();
    this.setLegacy(box, title, box.classList.contains('is-collapsed'));
  };

  destroy(): void {
    this.observer.disconnect();
    this.root.removeEventListener('click', this.onLegacyTitle);
    this.root.removeEventListener('keydown', this.onLegacyTitle);
    for (const box of this.root.querySelectorAll<HTMLElement>(`.${legacyClass}`)) {
      box.classList.remove(legacyClass, 'is-collapsed');
      const title = box.querySelector(':scope > .callout-title');
      for (const attribute of ['role', 'tabindex', 'aria-expanded']) title?.removeAttribute(attribute);
    }
  }
}

export class TranslationFolds {
  private readonly views = new Map<HTMLElement, FoldView>();

  private view(root: HTMLElement, path: string): FoldView {
    const current = this.views.get(root);
    if (current?.path === path) return current;
    current?.destroy();
    const view = new FoldView(root, path);
    this.views.set(root, view);
    return view;
  }

  refresh(root: HTMLElement, path: string): void {
    this.view(root, path).refresh();
  }

  setAll(root: HTMLElement, path: string, expanded: boolean): void {
    this.view(root, path).refresh(expanded);
  }

  prune(roots: HTMLElement[]): void {
    const open = new Set(roots);
    for (const [root, view] of this.views) if (!open.has(root)) {
      view.destroy();
      this.views.delete(root);
    }
  }

  destroy(): void {
    this.prune([]);
  }
}
