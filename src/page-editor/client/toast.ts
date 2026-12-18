// review:unreviewed

import { button, h, icon, uiAttribute } from './dom';

type ToastKind = 'success' | 'info' | 'warning' | 'error';

interface ToastOptions {
  /** A toast takes the place of the one with its id. Without one it is the editor's one message. */
  id?: string;
  /** 0 keeps it until it is closed. */
  timeoutMs?: number;
  description?: string;
  action?: { label: string; onClick: () => void };
}

const defaultId = 'page-editor';
const defaultTimeoutMs = 8000;

let list: HTMLElement | undefined;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function remove(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  list?.querySelector(`[data-toast=${JSON.stringify(id)}]`)?.remove();
}

/** Whether a toast whose id starts with `idStart` is on the page. */
export const hasToast = (idStart: string) => !!list?.querySelector(`[data-toast^=${JSON.stringify(idStart)}]`);

/** Shows a message at the bottom right of the page. */
export function showToast(kind: ToastKind, title: string, { id = defaultId, timeoutMs = defaultTimeoutMs, description, action }: ToastOptions = {}) {
  if (!list) {
    list = h('div', 'pe-toasts');
    list.setAttribute(uiAttribute, '');
    list.setAttribute('role', 'status');
    document.body.append(list);
  }
  remove(id);

  const text = h('div', 'pe-toast-text', h('div', 'pe-toast-title', title));
  if (description) text.append(h('div', 'pe-toast-description', description));
  const toast = h('div', 'pe-toast', text);
  toast.dataset.toast = id;
  toast.dataset.kind = kind;
  if (action) {
    const { label, onClick } = action;
    toast.append(
      button('pe-button', label, () => {
        remove(id);
        onClick();
      }),
    );
  }
  const close = button('pe-icon-button', icon('M18 6 6 18', 'm6 6 12 12'), () => remove(id));
  close.setAttribute('aria-label', 'Close');
  toast.append(close);
  list.append(toast);

  if (timeoutMs) {
    timers.set(
      id,
      setTimeout(() => remove(id), timeoutMs),
    );
  }
}
