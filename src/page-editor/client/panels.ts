// review:unreviewed

import type { EditorView } from 'prosemirror-view';
import type { SaveConflict } from '../blocks';
import { button, h, icon, uiAttribute } from './dom';
import { type BarMark, type EditorState, linkSelected, resolveConflict, subscribe, toggleSelected } from './editor';
import { type BlockSession, renderBlocks } from './session';

// #region Selection bar

const bar = h('div', 'pe-bar');
bar.setAttribute(uiAttribute, '');
bar.setAttribute('role', 'toolbar');
bar.setAttribute('aria-label', 'Format');
// Keeps the text selected under a click on a button
bar.addEventListener('mousedown', (event) => event.target instanceof HTMLInputElement || event.preventDefault());

const linkInput = h('input', 'pe-input');
linkInput.name = 'href';
linkInput.placeholder = './GUIDE.md#heading or https://';
linkInput.setAttribute('aria-label', 'Link target');
const linkForm = h('form', '', linkInput);

let isLinking = false;
const setLinking = (isOpen: boolean) => {
  isLinking = isOpen;
  linkForm.hidden = !isOpen;
  linkButton.setAttribute('aria-expanded', String(isOpen));
  if (isOpen) linkInput.focus();
};

linkForm.addEventListener('submit', (event) => {
  event.preventDefault();
  linkSelected(linkInput.value.trim());
  setLinking(false);
});
linkInput.addEventListener('keydown', (event) => event.key === 'Escape' && setLinking(false));

function markButton(mark: BarMark, label: string, glyph: SVGSVGElement) {
  const element = button('pe-icon-button', glyph, () => toggleSelected(mark));
  element.setAttribute('aria-label', label);
  return element;
}

const markButtons = {
  strong: markButton('strong', 'Bold', icon('M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8')),
  code: markButton('code', 'Code', icon('m16 18 6-6-6-6', 'm8 6-6 6 6 6')),
} satisfies Record<BarMark, HTMLButtonElement>;

const linkButton = button(
  'pe-icon-button',
  icon('M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'),
  () => setLinking(!isLinking),
);
linkButton.setAttribute('aria-label', 'Link');

bar.append(markButtons.strong, markButtons.code, linkButton, linkForm);

function renderBar({ session, selected, conflict }: EditorState) {
  if (!session || conflict || !selected) {
    setLinking(false);
    bar.remove();
    return;
  }
  const { left, top, marks, href } = selected;
  Object.assign(bar.style, { left: `${left}px`, top: `${top - 6}px` });
  markButtons.strong.setAttribute('aria-pressed', String(marks.includes('strong')));
  markButtons.code.setAttribute('aria-pressed', String(marks.includes('code')));
  if (!isLinking) linkInput.value = href;
  if (!bar.isConnected) document.body.append(bar);
}

// #endregion

// #region Conflict

let shown: { session: BlockSession; conflict: SaveConflict; theirs?: EditorView } | undefined;

/** A row of the conflict panel, which the page's own text styles leave alone. */
function row(className: string, ...children: (Node | string)[]) {
  const element = h('div', `${className} not-prose`, ...children);
  element.setAttribute(uiAttribute, '');
  return element;
}

function renderConflict({ session, conflict }: EditorState) {
  if (shown && (shown.session !== session || shown.conflict !== conflict)) {
    shown.theirs?.destroy();
    shown.session.above.replaceChildren();
    shown.session.below.replaceChildren();
    shown = undefined;
  }
  if (!session || !conflict || shown) return;

  const { theirs, mine, target } = conflict;
  session.above.append(row('pe-note', mine.length ? 'Yours, not written yet' : 'You removed this text'));

  const choices = row(
    'pe-actions',
    button('pe-button pe-button-primary', 'Use mine', () => void resolveConflict('mine')),
    button('pe-button', 'Go on editing mine', () => void resolveConflict('edit')),
  );
  const theirsNote = theirs.source ? `In ${target.file} now, changed while you were typing` : `Removed from ${target.file} while you were typing`;
  const theirsText = theirs.blocks ? h('div', '') : h('pre', '', theirs.source);
  const useTheirs = button('pe-button', theirs.source ? 'Use this one' : 'Leave it removed', () => void resolveConflict('theirs'));
  session.below.append(choices, h('div', 'pe-theirs', row('pe-note', theirsNote), theirsText, row('pe-actions', useTheirs)));
  shown = { session, conflict, theirs: theirs.blocks ? renderBlocks(theirsText, theirs.blocks, session.base) : undefined };
}

// #endregion

/** Draws the format bar over selected text and the two texts of a conflict around the open block. */
export function startPanels() {
  setLinking(false);
  subscribe(renderBar);
  subscribe(renderConflict);
}
