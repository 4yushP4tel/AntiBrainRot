// Typed runtime-message router with sender validation. Every request gets a `MessageReply` envelope.
// - Only messages from this extension (`sender.id === runtime.id`) are handled.
// - `heartbeat` only from a YouTube top frame of a tab; the tab id comes from `sender.tab.id`, never from the payload.
// - `saveSettings` only from the extension's options page (its URL, which a content script can never have).
// - `dev:*` only when a dev handler is passed in, which `entrypoints/background.ts` does in non-production
//   builds only (the handler module is then compiled out of the production bundle).
import type { Browser } from 'wxt/browser';
import type { ContentConfig, HeartbeatReason } from '@/types/content';
import type {
  DevCommand,
  HeartbeatRequest,
  HeartbeatResponse,
  MessageReply,
  SaveSettingsResponse,
} from '@/types/messages';
import type { StatusSnapshot } from '@/types/state';
import { isExtensionPage, isCountedUrl } from '@/lib/shared/urls';

export type MessageSender = Pick<Browser.runtime.MessageSender, 'id' | 'url' | 'origin' | 'frameId'> & {
  tab?: { id?: number };
};

export interface AppHandlers {
  heartbeat(request: HeartbeatRequest, tabId: number): Promise<HeartbeatResponse>;
  getContentConfig(): Promise<ContentConfig>;
  getStatus(): Promise<StatusSnapshot>;
  /** `settings` is untrusted: the handler sanitizes it. */
  saveSettings(settings: unknown): Promise<SaveSettingsResponse>;
}

/** Handles one dev command (already known to start with `dev:`); validates its own payload. */
export type DevHandler = (command: DevCommand) => Promise<unknown>;

export interface RouterOptions {
  extensionId: string;
  /** Path of the options page, `/options.html`. */
  optionsPath: string;
  handlers: AppHandlers;
  /** Non-production only. */
  dev?: DevHandler;
}

export type Router = (message: unknown, sender: MessageSender) => Promise<MessageReply>;

const HEARTBEAT_REASONS: ReadonlySet<HeartbeatReason> = new Set<HeartbeatReason>([
  'start',
  'interval',
  'visibility',
  'pageshow',
  'pagehide',
  'timer',
]);

class Rejected extends Error {}

const reject = (why: string): never => {
  throw new Rejected(why);
};

function heartbeatTabId(sender: MessageSender): number {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) reject('heartbeat: not from a tab');
  if (sender.frameId !== 0) reject('heartbeat: not from the top frame');
  if (!isCountedUrl(sender.url)) reject('heartbeat: not from a counted YouTube page');
  return tabId as number;
}

function parseHeartbeat(message: Record<string, unknown>): HeartbeatRequest {
  const { visible, reason } = message;
  if (typeof visible !== 'boolean') reject('heartbeat: visible must be a boolean');
  if (typeof reason !== 'string' || !HEARTBEAT_REASONS.has(reason as HeartbeatReason)) reject('heartbeat: bad reason');
  return { type: 'heartbeat', visible: visible as boolean, reason: reason as HeartbeatReason };
}

export function createRouter({ extensionId, optionsPath, handlers, dev }: RouterOptions): Router {
  const extensionOrigin = `chrome-extension://${extensionId}`;

  const fromOptionsPage = (sender: MessageSender): boolean =>
    isExtensionPage(sender.url, extensionId, optionsPath) &&
    (sender.origin === undefined || sender.origin === extensionOrigin) &&
    (sender.tab === undefined || sender.frameId === 0);

  async function dispatch(message: unknown, sender: MessageSender): Promise<unknown> {
    if (!extensionId || sender.id !== extensionId) reject('foreign sender');
    if (typeof message !== 'object' || message === null) reject('message must be an object');
    const msg = message as Record<string, unknown>;
    const type = msg.type;
    if (typeof type !== 'string') reject('message type must be a string');

    switch (type) {
      case 'heartbeat': {
        const tabId = heartbeatTabId(sender);
        return handlers.heartbeat(parseHeartbeat(msg), tabId);
      }
      case 'getContentConfig':
        return handlers.getContentConfig();
      case 'getStatus':
        return handlers.getStatus();
      case 'saveSettings':
        // Options pages opened in a tab carry `sender.tab`; the URL check is what keeps content scripts out.
        if (!fromOptionsPage(sender)) reject('saveSettings: only the options page may change settings');
        return handlers.saveSettings(msg.settings);
    }
    if (dev && (type as string).startsWith('dev:')) return dev(msg as unknown as DevCommand);
    return reject(`unknown request "${String(type).slice(0, 40)}"`);
  }

  return async (message, sender) => {
    try {
      return { ok: true, value: await dispatch(message, sender) };
    } catch (error) {
      if (!(error instanceof Rejected)) console.error('[abr] request failed', error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}
