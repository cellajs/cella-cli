// review:unreviewed

import { button, h, uiAttribute } from './dom';

/** Holds whether this browser has seen how to open a text. */
const storageKey = 'page-editor-hint';

const altKeyLabel = navigator.userAgent.includes('Mac') ? '⌥' : 'Alt';

let hint: HTMLElement | undefined;

/** Tells how to open a text, on a page that has one, until that is done once or the hint is dismissed. */
export function showHint() {
  if (localStorage.getItem(storageKey)) return;
  hint = h(
    'div',
    'pe-hint',
    h('span', '', 'Hold ', h('kbd', 'pe-kbd', altKeyLabel), ' and click a text to edit it'),
    button('pe-button', 'Got it', dismissHint),
  );
  hint.setAttribute(uiAttribute, '');
  document.body.append(hint);
}

export function dismissHint() {
  if (!hint) return;
  hint.remove();
  hint = undefined;
  localStorage.setItem(storageKey, 'dismissed');
}
