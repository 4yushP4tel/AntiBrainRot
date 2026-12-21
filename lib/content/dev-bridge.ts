// NON-PRODUCTION ONLY: lets the page's main world (DevTools, Claude in Chrome) drive the background's dev
// commands, e.g. `window.postMessage({ source: 'abr-dev', cmd: 'setLimits', limits: { sessionLimitMs: 60000 } }, '*')`.
// Replies are posted back as `{ source: 'abr-dev-reply', id, ok, value | error }`. The content script only
// starts this behind `import.meta.env.MODE !== 'production'`, so it is absent from the production bundle.
import type { DevBridgeReply, RuntimeRequest } from '@/types/messages';
import { CODE_REVISION } from '@/lib/shared/revision';

export const DEV_BRIDGE_SOURCE = 'abr-dev';
export const DEV_BRIDGE_REPLY_SOURCE = 'abr-dev-reply';

/** Bridge command → background request type (`status` reads the status). A plain literal so it tree-shakes. */
const COMMANDS: Readonly<Record<string, string>> = {
  advanceClock: 'dev:advanceClock',
  setUsage: 'dev:setUsage',
  setLimits: 'dev:setLimits',
  reset: 'dev:reset',
  reload: 'dev:reload',
  fireAlarms: 'dev:fireAlarms',
  rules: 'dev:rules',
  status: 'getStatus',
};
const PAYLOAD_KEYS = ['ms', 'dailyUsedMs', 'sessionUsedMs', 'limits'] as const;

/** The background request for a bridge message, or null if it is not an allowed bridge command. */
export function toBridgeRequest(data: unknown): RuntimeRequest | null {
  if (typeof data !== 'object' || data === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.source !== DEV_BRIDGE_SOURCE || typeof msg.cmd !== 'string') return null;
  const name = msg.cmd.startsWith('dev:') ? msg.cmd.slice(4) : msg.cmd;
  const type = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!type) return null;
  const request: Record<string, unknown> = { type };
  for (const key of PAYLOAD_KEYS) if (key in msg) request[key] = msg[key];
  return request as unknown as RuntimeRequest;
}

export interface DevBridgeOptions {
  /** Forwards a request to the background and resolves with the unwrapped value. */
  send(request: RuntimeRequest): Promise<unknown>;
  win?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'postMessage'>;
}

/** Starts listening for bridge messages. Returns a stop function. */
export function startDevBridge({ send, win = window }: DevBridgeOptions): () => void {
  // Every reply carries this content script's revision (compare with `rules` → `revision` of the background).
  const reply = (r: Omit<DevBridgeReply, 'source' | 'contentRevision'>) =>
    win.postMessage({ source: DEV_BRIDGE_REPLY_SOURCE, contentRevision: CODE_REVISION, ...r }, '*');

  const onMessage = (event: MessageEvent) => {
    if (event.source !== win) return;
    const request = toBridgeRequest(event.data);
    if (!request) return;
    const rawId = (event.data as { id?: unknown }).id;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null;
    send(request).then(
      (value) => reply({ id, ok: true, value }),
      (error: unknown) => reply({ id, ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
  };
  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}
