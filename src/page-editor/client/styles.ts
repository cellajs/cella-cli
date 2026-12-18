// review:unreviewed

/**
 * The editor's own looks. The open text stays in the page and keeps the app's styles; the colors come from the app's
 * theme variables where it has them, and from the browser's where it has not.
 */
export const pageCss = `
.pe-text { white-space: pre-wrap; overflow-wrap: break-word; outline: none; }
.pe-changed { text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 4px; }
.pe-conflict { margin-block: 1rem; padding: 0.75rem; border: 1px solid var(--border, GrayText); border-radius: 0.375rem; }

/* An outline takes no room, which keeps the page from moving */
[data-page-editor-outlines] [data-doc-block] { outline: 1px dashed color-mix(in oklab, var(--foreground, CanvasText) 28%, transparent); cursor: text; }
[data-page-editor-outlines] [data-doc-block]:hover { outline: 2px solid color-mix(in oklab, var(--foreground, CanvasText) 65%, transparent); }
[data-page-editor-outlines] [data-doc-block]:not(td, th) { outline-offset: 4px; border-radius: 4px; }
[data-page-editor-outlines] [data-doc-block] a { cursor: text; }

.pe-hint, .pe-bar, .pe-toast {
  border: 1px solid var(--border, GrayText);
  border-radius: 0.375rem;
  background: var(--popover, Canvas);
  color: var(--popover-foreground, CanvasText);
  box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1);
  font-size: 0.875rem;
  line-height: 1.25rem;
}

.pe-hint { position: fixed; bottom: 5rem; left: 50%; z-index: 50; display: none; translate: -50% 0; align-items: center; gap: 1rem; padding: 0.5rem 0.5rem 0.5rem 1rem; white-space: nowrap; }
body:has([data-doc-block]) .pe-hint { display: flex; }
.pe-kbd { display: inline-flex; min-width: 1.25rem; height: 1.25rem; align-items: center; justify-content: center; padding: 0 0.25rem; border-radius: 0.25rem; background: var(--muted, ButtonFace); color: var(--muted-foreground, GrayText); font-family: inherit; font-size: 0.75rem; font-weight: 500; line-height: 1; }

.pe-button { height: 1.75rem; padding: 0 0.625rem; border: 1px solid var(--input, GrayText); border-radius: 0.375rem; background: var(--background, Canvas); color: var(--foreground, CanvasText); font-family: inherit; font-size: 0.8125rem; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; }
.pe-button:hover, .pe-icon-button:hover { background: var(--accent, ButtonFace); }
.pe-button-primary, .pe-button-primary:hover { border-color: transparent; background: var(--primary, CanvasText); color: var(--primary-foreground, Canvas); }
.pe-icon-button { display: grid; width: 1.75rem; height: 1.75rem; flex: none; place-items: center; padding: 0; border: 0; border-radius: 0.25rem; background: transparent; color: inherit; cursor: pointer; }
.pe-icon-button[aria-pressed="true"] { background: var(--accent, ButtonFace); }
.pe-input { width: 18rem; height: 1.75rem; padding: 0 0.5rem; border: 1px solid var(--input, GrayText); border-radius: 0.25rem; background: transparent; color: inherit; font: inherit; }

.pe-bar { position: absolute; z-index: 50; display: flex; translate: 0 -100%; align-items: center; gap: 2px; padding: 2px; }

.pe-toasts { position: fixed; right: 1rem; bottom: 1rem; z-index: 300; display: flex; width: min(24rem, calc(100vw - 2rem)); flex-direction: column; gap: 0.5rem; }
.pe-toast { display: flex; align-items: flex-start; gap: 0.75rem; padding: 0.75rem; border-radius: 0.5rem; }
.pe-toast-text { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.pe-toast-title { font-weight: 500; }
.pe-toast-description { margin-top: 0.125rem; color: var(--muted-foreground, GrayText); }
.pe-toast[data-kind="warning"], .pe-toast[data-kind="error"] { border-color: currentColor; }

.pe-note { margin-bottom: 0.5rem; color: var(--muted-foreground, GrayText); font-size: 0.875rem; }
.pe-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
.pe-theirs { margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border, GrayText); }

@media print { .pe-hint, .pe-bar, .pe-toasts { display: none; } }
`;
