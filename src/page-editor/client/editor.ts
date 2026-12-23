// review:unreviewed

import { toggleMark } from 'prosemirror-commands';
import type { DocBlock, SaveConflict } from '../blocks';
import { dismissHint } from './hint';
import { holdUpdates, releaseUpdates } from './hold-updates';
import { openBlock, saveBlock, undoSave } from './requests';
import { type BlockPoint, BlockSession } from './session';
import { hasToast, showToast } from './toast';

export type BarMark = 'strong' | 'code';

interface SelectedText {
  /** Top left of the selection, in px from the top left of the page. */
  left: number;
  top: number;
  marks: BarMark[];
  href: string;
}

export interface EditorState {
  /** The one block that is open in the page. */
  session: BlockSession | null;
  selected: SelectedText | null;
  conflict: SaveConflict | null;
}

let state: EditorState = { session: null, selected: null, conflict: null };
const listeners: ((state: EditorState) => void)[] = [];

export const getState = () => state;

/** Calls `listener` after each change of the state. */
export function subscribe(listener: (state: EditorState) => void) {
  listeners.push(listener);
}

function setState(patch: Partial<EditorState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener(state);
}

/** How long to wait for the page to show a write: a page that fails to compile never does. */
const pageUpdateTimeoutMs = 3000;

/** Resolves once the rendered page is the one of this `version`, before the browser paints it. */
function pageShows(version: string): Promise<void> {
  const isShown = () => document.querySelector(`[data-doc-block^=${JSON.stringify(`${version}#`)}]`) !== null;
  return new Promise((resolve) => {
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(() => isShown() && finish());
    const timer = setTimeout(finish, pageUpdateTimeoutMs);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-doc-block'] });
    if (isShown()) finish();
  });
}

function readSelection({ view }: BlockSession): SelectedText | null {
  const { from, to, empty } = view.state.selection;
  if (empty || !view.editable) return null;
  const { strong, code, link } = view.state.schema.marks;
  const { left, top } = view.coordsAtPos(from);
  let href = '';
  view.state.doc.nodesBetween(from, to, (node) => {
    href ||= link.isInSet(node.marks)?.attrs.href ?? '';
  });
  const marks = [strong, code].filter((mark) => view.state.doc.rangeHasMark(from, to, mark)).map((mark) => (mark === strong ? 'strong' : 'code'));
  return { left: left + window.scrollX, top: top + window.scrollY, marks, href };
}

function close(session: BlockSession) {
  session.close();
  setState({ session: null, selected: null, conflict: null });
  releaseUpdates();
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const report = (error: unknown) => showToast('error', messageOf(error));

async function undo(version: string) {
  try {
    const { file } = await undoSave(version);
    showToast('info', `Put back in ${file}`);
  } catch (error) {
    report(error);
  }
}

/** Starts the id of every offer to copy a text. */
const offerId = 'unsaved-';
let offers = 0;

/** Keeps text that has no place on the page any more from getting lost: a copy the browser rejects is offered again. */
function offerCopy(text: string, reason: string) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      report(error);
      offerCopy(text, reason);
    }
  };
  const action = { label: 'Copy mine', onClick: () => void copy() };
  showToast('warning', 'Your text is not saved', { id: `${offerId}${++offers}`, timeoutMs: 0, description: reason, action });
}

/** Whether leaving the tab loses typed text: an open text with a change, or an offer to copy one that nobody acted on. */
export const hasUnsavedText = () => !!state.session?.isChanged || hasToast(offerId);

/**
 * Writes `blocks` in place of the open block and closes it, or shows the conflict and returns false.
 * @throws when the text cannot be saved; the block stays open.
 */
async function save(session: BlockSession, blocks: DocBlock[]): Promise<boolean> {
  session.setEditable(false);
  setState({ selected: null });
  try {
    const result = await saveBlock({ target: session.target, content: blocks });
    if (result.status === 'conflict') {
      session.target = result.target;
      session.setBlocks(result.mine);
      session.setConflict(true);
      setState({ conflict: result });
      return false;
    }
    if (result.status === 'saved') {
      // The editor keeps showing the new text until the page does
      releaseUpdates();
      if (session.host.isConnected) await pageShows(result.version);
      const { brokenLinks, version } = result;
      const action = { label: 'Undo', onClick: () => void undo(version) };
      const saved = `Saved to ${session.target.file}`;
      if (!brokenLinks.length) showToast('success', saved, { action });
      else showToast('warning', saved, { timeoutMs: 0, description: `Links to the old heading: ${brokenLinks.join(', ')}`, action });
    }
    close(session);
    return true;
  } catch (error) {
    session.setEditable(true);
    throw error;
  }
}

let leaving: Promise<boolean> | undefined;

const leaveOnce = (leave: () => Promise<boolean>) => {
  leaving ??= leave().finally(() => {
    leaving = undefined;
  });
  return leaving;
};

/** Saves and closes the open block; false while a conflict waits for a decision. */
async function leave(): Promise<boolean> {
  const { session, conflict } = state;
  if (leaving) return leaving;
  if (!session) return true;
  if (conflict) return false;
  if (session.isChanged) return leaveOnce(() => save(session, session.blocks));
  close(session);
  return true;
}

/** Saves and closes the open block; false while it stays open, after a conflict or an error. */
export async function leaveBlock(): Promise<boolean> {
  try {
    const isLeft = await leave();
    if (!isLeft) state.session?.host.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return isLeft;
  } catch (error) {
    report(error);
    return false;
  }
}

/** Closes the open block once its page is gone: text that cannot be saved there can still be copied. */
export async function leavePage() {
  // A block that is still opening belongs to the old page
  lastOpening++;
  const { session } = state;
  if (!session) return;
  let reason = `The same text changed in ${session.target.file}`;
  try {
    if (await leave()) return;
  } catch (error) {
    reason = messageOf(error);
  }
  if (state.session !== session) return;
  offerCopy(session.text, reason);
  close(session);
}

/** Whether the app took the page of this open text away. It removes the text it rendered, and not always the editor beside it; the update after a save replaces that text too. */
export const hasLeftPage = (session: BlockSession) => !session.host.isConnected || (!leaving && !session.element.isConnected);

function cancelBlock() {
  const { session } = state;
  if (!session || leaving) return;
  const { isChanged, blocks, text } = session;
  const { docBlock: ref = '' } = session.element.dataset;
  close(session);
  if (!isChanged) return;
  showToast('info', 'Change dropped', { action: { label: 'Put back', onClick: () => void reopen(ref, blocks, text) } });
}

/** Settles a conflict: writes one of the two texts, or goes on editing mine from there. */
export async function resolveConflict(choice: 'mine' | 'theirs' | 'edit') {
  const { session, conflict } = state;
  if (!session || !conflict || leaving) return;
  const { theirs } = conflict;
  if (choice === 'theirs' && !theirs.blocks) return close(session);
  const blocks = choice === 'theirs' && theirs.blocks ? theirs.blocks : session.blocks;
  // From here on the text on disk is what a change is measured from
  session.base = theirs.blocks ?? [];
  session.setConflict(false);
  setState({ conflict: null });
  if (choice === 'edit') return;
  try {
    await leaveOnce(() => save(session, blocks));
  } catch (error) {
    report(error);
  }
}

/** Finds a rendered block again after the page updated: the same text, nearest to where it was. */
function findElement(ref: string): HTMLElement | undefined {
  const parse = (value: string) => /^(.+)@[^#]+#(\d+)-(.+)$/.exec(value)?.slice(1) ?? [];
  const [file, start, text] = parse(ref);
  const distance = (element: HTMLElement) => Math.abs(Number(parse(element.dataset.docBlock ?? '')[1]) - Number(start));
  return [...document.querySelectorAll<HTMLElement>(`[data-doc-block^=${JSON.stringify(`${file}@`)}]`)]
    .filter((element) => parse(element.dataset.docBlock ?? '')[2] === text)
    .sort((a, b) => distance(a) - distance(b))
    .at(0);
}

let lastOpening = 0;

/** Opens a rendered block; null when another one was opened meanwhile or the block left the page. */
async function openSession(element: HTMLElement): Promise<BlockSession | null> {
  const opening = ++lastOpening;
  const opened = await openBlock(element.dataset.docBlock ?? '');
  if (opening !== lastOpening || !element.isConnected) return null;
  const session: BlockSession = new BlockSession(element, opened, {
    save: () => void leaveBlock(),
    cancel: cancelBlock,
    update: () => setState({ selected: readSelection(session) }),
  });
  holdUpdates(() => {
    if (!session.isChanged && !leaving) close(session);
  });
  setState({ session });
  dismissHint();
  return session;
}

/** Opens a block again with the change that Escape dropped. */
async function reopen(ref: string, blocks: DocBlock[], text: string) {
  let reason = 'This text is no longer on the page';
  try {
    const element = (await leaveBlock()) && findElement(ref);
    const session = element && (await openSession(element));
    if (session) {
      session.setBlocks(blocks);
      session.view.focus();
      return;
    }
  } catch (error) {
    reason = messageOf(error);
  }
  offerCopy(text, reason);
}

/** The nearest element that scrolls `element`, or the window. */
function scrollParentOf(element: HTMLElement): HTMLElement | Window {
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (['auto', 'scroll', 'overlay'].includes(getComputedStyle(parent).overflowY)) return parent;
  }
  return window;
}

/** Opens a rendered block with the text from one point to the other selected, once the block before it is saved. */
export async function openAt(block: HTMLElement, from: BlockPoint, to: BlockPoint) {
  const opening = ++lastOpening;
  const { docBlock: ref = '' } = block.dataset;
  const { top } = block.getBoundingClientRect();
  if (!(await leaveBlock())) return;
  const element = findElement(ref);
  if (!element || opening !== lastOpening) return;
  // The update after a save can move the block from under the pointer
  scrollParentOf(element).scrollBy(0, element.getBoundingClientRect().top - top);
  try {
    const session = await openSession(element);
    session?.focusAt(from, to);
  } catch (error) {
    report(error);
  }
}

/** Turns a mark of the selected text on or off. */
export function toggleSelected(mark: BarMark) {
  const view = state.session?.view;
  if (!view) return;
  toggleMark(view.state.schema.marks[mark])(view.state, view.dispatch);
  view.focus();
}

/** Links the selected text; an empty `href` takes the link off. */
export function linkSelected(href: string) {
  const view = state.session?.view;
  if (!view) return;
  const { from, to } = view.state.selection;
  const { link } = view.state.schema.marks;
  const tr = view.state.tr.removeMark(from, to, link);
  view.dispatch(href ? tr.addMark(from, to, link.create({ href })) : tr);
  view.focus();
}
