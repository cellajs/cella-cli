// review:unreviewed

import { uiAttribute } from './dom';
import { getState, hasLeftPage, hasUnsavedText, leaveBlock, leavePage, openAt, subscribe } from './editor';
import { showHint } from './hint';
import { startPanels } from './panels';
import { pageCss } from './styles';

const blockOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[data-doc-block]') : null);

const pointIn = (block: HTMLElement, event: MouseEvent) => {
  const { left, top } = block.getBoundingClientRect();
  return { x: event.clientX - left, y: event.clientY - top };
};

/** Text selected across blocks is there to be copied. */
const isSelectedBeyond = (block: HTMLElement) => {
  const selection = document.getSelection();
  return !!selection && !selection.isCollapsed && !(block.contains(selection.anchorNode) && block.contains(selection.focusNode));
};

const style = document.createElement('style');
style.textContent = pageCss;
document.head.append(style);

let press: { block: HTMLElement; x: number; y: number } | undefined;
const capture = { capture: true };

document.addEventListener(
  'pointerdown',
  (event) => {
    const block = blockOf(event.target);
    press = block ? { block, ...pointIn(block, event) } : undefined;
  },
  capture,
);

// A click with ⌥ (Alt) held opens a text; any other click does what the page does with it
document.addEventListener(
  'click',
  (event) => {
    const { target } = event;
    if (!(target instanceof Element) || target.closest(`[${uiAttribute}]`)) return;
    const { session } = getState();
    if (session?.host.contains(target)) {
      // The link holds its target as the source writes it, which is no address of this app
      if (target.closest('a')) event.preventDefault();
      return;
    }
    const block = event.altKey ? blockOf(target) : null;
    if (!block || target.closest('button, input') || isSelectedBeyond(block)) {
      void leaveBlock();
      return;
    }
    // A browser downloads a link clicked with this key
    event.preventDefault();
    event.stopPropagation();
    const to = pointIn(block, event);
    void openAt(block, press?.block === block ? press : to, to);
  },
  capture,
);

// While the key is held, every text that can be opened has an outline. In an open text the key moves the caret by a word.
let altKeyDown = false;
const showOutlines = () => document.documentElement.toggleAttribute('data-page-editor-outlines', altKeyDown && !getState().session);
const readAltKey = (event: KeyboardEvent | PointerEvent) => {
  // With another key it types a character, as ⌥L and AltGr+Q do
  altKeyDown = event.altKey && (event instanceof PointerEvent || event.key === 'Alt');
  showOutlines();
};
document.addEventListener('keydown', readAltKey, capture);
document.addEventListener('keyup', readAltKey, capture);
// The key can go down or up while another window has the focus
document.addEventListener('pointerover', readAltKey, capture);
window.addEventListener('blur', () => {
  altKeyDown = false;
  showOutlines();
});
subscribe(showOutlines);

window.addEventListener('beforeunload', (event) => {
  if (hasUnsavedText()) event.preventDefault();
});

// The app took the page of the open text away, as on a click on a link elsewhere or the back button
let left: object | null = null;
const pageWatch = new MutationObserver(() => {
  const { session } = getState();
  if (!session || left === session || !hasLeftPage(session)) return;
  left = session;
  void leavePage();
});
subscribe(({ session }) => (session ? pageWatch.observe(document.body, { subtree: true, childList: true }) : pageWatch.disconnect()));

startPanels();
showHint();
