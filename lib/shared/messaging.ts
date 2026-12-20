// Typed request helpers for content scripts and extension pages (talking to the background router).
import { browser } from 'wxt/browser';
import type { BackgroundPush, MessageReply, RequestOf, RequestType, ResponseOf } from '@/types/messages';

export type SendFn = (message: unknown) => Promise<unknown>;

const defaultSend: SendFn = (message) => browser.runtime.sendMessage(message);

/** Sends a request to the background and unwraps the router's reply (throws on `{ ok: false }`). */
export async function sendRequest<T extends RequestType>(
  request: RequestOf<T>,
  send: SendFn = defaultSend,
): Promise<ResponseOf<T>> {
  const reply = (await send(request)) as MessageReply<ResponseOf<T>> | undefined;
  if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean') {
    throw new Error(`No reply from the background for "${request.type}"`);
  }
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

/** True for the error Chrome throws once the extension was reloaded/removed under a running content script. */
export function isContextInvalidated(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Extension context invalidated/i.test(message);
}

/** Push type → the payload field it must carry. */
const PUSH_FIELDS: Readonly<Record<BackgroundPush['type'], string>> = Object.freeze({
  status: 'status',
  warning: 'event',
  block: 'block',
  config: 'config',
});

/** Whether `message` is a background push (status/warning/block/config) with its payload object. */
export function isBackgroundPush(message: unknown): message is BackgroundPush {
  if (typeof message !== 'object' || message === null) return false;
  const { type } = message as { type?: unknown };
  if (typeof type !== 'string' || !Object.hasOwn(PUSH_FIELDS, type)) return false;
  const payload = (message as Record<string, unknown>)[PUSH_FIELDS[type as BackgroundPush['type']]];
  return typeof payload === 'object' && payload !== null;
}
