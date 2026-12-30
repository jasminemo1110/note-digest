import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { TranslationFolds } from '../src/translation-folds';

function fixture() {
  const { window } = new JSDOM('<main></main><article></article>');
  const document = window.document;
  const root = document.querySelector('main')!;
  const second = document.querySelector('article')!;
  function callout(container: HTMLElement, native = true, type = 'note-digest-translation') {
    const box = container.appendChild(document.createElement('div'));
    box.className = 'callout';
    box.dataset.callout = type;
    const title = box.appendChild(document.createElement('div'));
    title.className = 'callout-title';
    const label = title.appendChild(document.createElement('span'));
    label.textContent = '译文';
    const content = box.appendChild(document.createElement('div'));
    content.className = 'callout-content';
    content.textContent = '中文';
    let clicks = 0;
    if (native) {
      box.dataset.calloutFold = '-';
      box.classList.add('is-collapsible', 'is-collapsed');
      title.addEventListener('click', () => {
        clicks++;
        box.classList.toggle('is-collapsed');
      });
    }
    return {box, title, label, content, clicks:()=>clicks, collapsed:()=>box.classList.contains('is-collapsed')};
  }
  return {folds:new TranslationFolds(), root, second, document, window, callout};
}

test('batch commands use native translation titles but skip embeds, summaries, other callouts and other panes', () => {
  const {folds, root, second, document, callout} = fixture();
  const a = callout(root), b = callout(root);
  const embed = root.appendChild(document.createElement('div'));
  embed.className = 'internal-embed';
  const untouched = [callout(embed), callout(root, true, 'note-digest-summary'), callout(root, true, 'quote'), callout(second)];
  b.title.click();
  folds.refresh(root, 'a.md');
  folds.refresh(second, 'b.md');
  assert.ok(a.collapsed() && !b.collapsed());
  folds.setAll(root, 'a.md', true);
  folds.setAll(root, 'a.md', true);
  assert.deepEqual([a.clicks(), b.clicks()], [1, 1]);
  assert.ok(!a.collapsed() && !b.collapsed());
  folds.setAll(root, 'a.md', false);
  assert.ok(a.collapsed() && b.collapsed());
  assert.ok(untouched.every(row => row.clicks() === 0));
  folds.destroy();
});

test('commands cover later renders and detached sections without overriding subsequent manual clicks', async () => {
  const {folds, root, document, callout} = fixture();
  folds.setAll(root, 'a.md', true);
  const section = document.createElement('section');
  const row = callout(section);
  root.append(section);
  await Promise.resolve();
  assert.equal(row.collapsed(), false);
  row.title.click();
  section.remove();
  row.content.append(document.createElement('b'));
  root.append(section);
  await Promise.resolve();
  folds.refresh(root, 'a.md');
  assert.equal(row.clicks(), 2);
  section.remove();
  folds.setAll(root, 'a.md', true);
  root.append(section);
  await Promise.resolve();
  assert.equal(row.clicks(), 3);
  folds.destroy();
});

test('old nonfoldable translations receive temporary mouse and keyboard controls', () => {
  const {folds, root, window, callout} = fixture();
  const row = callout(root, false);
  const before = root.innerHTML;
  folds.refresh(root, 'a.md');
  assert.equal(row.title.getAttribute('aria-expanded'), 'false');
  assert.equal(row.title.tabIndex, 0);
  row.label.click();
  assert.equal(row.collapsed(), false);
  row.title.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  assert.equal(row.collapsed(), true);
  folds.setAll(root, 'a.md', true);
  assert.equal(row.title.getAttribute('aria-expanded'), 'true');
  folds.setAll(root, 'a.md', false);
  assert.equal(row.collapsed(), true);
  folds.destroy();
  assert.equal(root.innerHTML, before);
});

test('reusing a pane resets the command, closing a pane disconnects only its own watcher', async () => {
  const {folds, root, second, callout} = fixture();
  folds.setAll(root, 'a.md', true);
  folds.setAll(second, 'b.md', true);
  folds.refresh(root, 'c.md');
  const otherFile = callout(root);
  await Promise.resolve();
  assert.equal(otherFile.clicks(), 0);
  folds.prune([second]);
  const afterClose = callout(root, false);
  const active = callout(second);
  await Promise.resolve();
  assert.equal(afterClose.title.hasAttribute('role'), false);
  assert.equal(active.clicks(), 1);
  folds.destroy();
  const afterUnload = callout(second);
  await Promise.resolve();
  assert.equal(afterUnload.clicks(), 0);
});
