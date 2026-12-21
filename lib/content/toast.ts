// In-page warning toast ("5 minutes of YouTube left today"). Rendered in a CLOSED shadow root so the page's
// scripts and styles cannot read, restyle or remove its content. It is text only: no buttons, no links,
// it ignores the pointer (clicks go to the page underneath) and dismisses itself after `TOAST_MS`.
//
// The HOST itself is the fixed-position box (bottom right, highest z-index) with inline `!important`
// styles, which beat any page stylesheet, so the page cannot move, size or hide it with CSS. Where the
// Popover API exists the host also enters the top layer (`popover="manual"`), so it shows above everything,
// including a fullscreen video player.
import type { ToastPayload } from '@/types/content';

export const TOAST_MS = 8_000;
/** Marker attribute of the toast's host element. */
export const TOAST_HOST_ATTR = 'data-abr-toast';
/** Longest title/body shown (the background sends short texts; this only bounds a malformed push). */
const MAX_TEXT = 200;

export function isToastPayload(value: unknown): value is ToastPayload {
  if (typeof value !== 'object' || value === null) return false;
  const { title, body, level } = value as Record<string, unknown>;
  return typeof title === 'string' && typeof body === 'string' && (level === 'info' || level === 'warn');
}

/** Inline `!important` styles of the host (the toast's fixed box). */
export const HOST_STYLE: Readonly<Record<string, string>> = Object.freeze({
  all: 'initial',
  position: 'fixed',
  inset: 'auto 24px 24px auto',
  'z-index': '2147483647',
  display: 'block',
  visibility: 'visible',
  opacity: '1',
  transform: 'none',
  margin: '0',
  padding: '0',
  border: '0',
  background: 'transparent',
  overflow: 'visible',
  width: 'auto',
  height: 'auto',
  'max-width': 'min(360px, calc(100vw - 48px))',
  'pointer-events': 'none',
});

const STYLE = `
.toast {
  box-sizing: border-box;
  padding: 14px 18px; border-radius: 12px; pointer-events: none;
  font: 14px/1.4 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  color: #f5f5f5; background: rgba(28, 28, 30, 0.94);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35); border-left: 4px solid #f5a524;
  animation: abr-in 180ms ease-out;
}
.toast[data-level='info'] { border-left-color: #4f8cff; }
.title { font-weight: 600; font-size: 15px; margin: 0 0 4px; }
.body { margin: 0; opacity: 0.85; }
@keyframes abr-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
`;

export interface ToastEnv {
  doc: Pick<Document, 'createElement' | 'documentElement'>;
  win: { setTimeout(fn: () => void, ms: number): number; clearTimeout(id: number | undefined): void };
}

export interface Toaster {
  /** Shows `payload` (replacing a toast that is still visible) for `TOAST_MS`. */
  show(payload: ToastPayload): void;
  dismiss(): void;
  readonly visible: boolean;
}

export function createToaster(env?: ToastEnv): Toaster {
  const { doc, win } = env ?? { doc: document, win: window as unknown as ToastEnv['win'] };
  let host: HTMLElement | null = null;
  let timer: number | undefined;

  function dismiss(): void {
    win.clearTimeout(timer);
    timer = undefined;
    host?.remove();
    host = null;
  }

  function show(payload: ToastPayload): void {
    dismiss();
    const el = doc.createElement('div');
    el.setAttribute(TOAST_HOST_ATTR, '');
    for (const [prop, value] of Object.entries(HOST_STYLE)) el.style.setProperty(prop, value, 'important');
    const root = el.attachShadow({ mode: 'closed' });

    const style = doc.createElement('style');
    style.textContent = STYLE;
    const box = doc.createElement('div');
    box.className = 'toast';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.dataset.level = payload.level;
    const title = doc.createElement('p');
    title.className = 'title';
    title.textContent = payload.title.slice(0, MAX_TEXT);
    const body = doc.createElement('p');
    body.className = 'body';
    body.textContent = payload.body.slice(0, MAX_TEXT);
    box.append(title, body);
    root.append(style, box);

    // <html>, not <body>: present from document_start and outside YouTube's app tree.
    doc.documentElement.append(el);
    if (typeof el.showPopover === 'function') {
      try {
        el.popover = 'manual';
        el.showPopover();
      } catch {
        // Not shown as a popover (e.g. not connected): the fixed host still shows.
      }
    }
    host = el;
    timer = win.setTimeout(dismiss, TOAST_MS);
  }

  return {
    show,
    dismiss,
    get visible() {
      return host !== null;
    },
  };
}
