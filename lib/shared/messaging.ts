// Typed request helpers for content scripts and extension pages (talking to the background router).
import { browser } from 'wxt/browser';
import type { BackgroundPush, MessageReply, PushStamp, RequestOf, RequestType, ResponseOf } from '@/types/messages';

export type SendFn = (message: unknown) => Promise<unknown>;

const defaultSend: SendFn = (message) => browser.runtime.sendMessage(message);

/**
 * The background answered, but not with a value (router rejected the request, or the reply was malformed).
 * Kept apart from errors thrown by `runtime.sendMessage` itself, so a rejection text can never be mistaken
 * for "Extension context invalidated".
 */
export class BackgroundReplyError extends Error {
  override name = 'BackgroundReplyError';
}

/** Sends a request to the background and unwraps the router's reply (throws `BackgroundReplyError` on `{ ok: false }`). */
export async function sendRequest<T extends RequestType>(
  request: RequestOf<T>,
  send: SendFn = defaultSend,
): Promise<ResponseOf<T>> {
  const reply = (await send(request)) as MessageReply<ResponseOf<T>> | undefined;
  if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean') {
    throw new BackgroundReplyError(`No reply from the background for "${request.type}"`);
  }
  if (!reply.ok) throw new BackgroundReplyError(reply.error);
  return reply.value;
}

/**
 * True for the error Chrome throws once the extension was reloaded/removed under a running content script.
 * Never true for a `BackgroundReplyError` (whatever its text).
 */
export function isContextInvalidated(error: unknown): boolean {
  if (error instanceof BackgroundReplyError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /Extension context invalidated/i.test(message);
}

const isStamp = (v: unknown): v is PushStamp =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as PushStamp).epoch === 'string' &&
  typeof (v as PushStamp).seq === 'number' &&
  Number.isFinite((v as PushStamp).seq);

/**
 * Drops out-of-order messages: `accept(stamp)` is false for a stamp older than one accepted before (same
 * epoch, lower seq). Equal stamps come from the same evaluation (identical data) and are accepted; a
 * different epoch means a restarted worker, which is always newer. Malformed stamps are refused.
 * Use one gate per kind of data (config, status, ...).
 */
export function createStampGate() {
  let last: PushStamp | null = null;
  return {
    accept(stamp: unknown): boolean {
      if (!isStamp(stamp)) return false;
      if (last && last.epoch === stamp.epoch && stamp.seq < last.seq) return false;
      last = { epoch: stamp.epoch, seq: stamp.seq };
      return true;
    },
    /** Whether any stamped message was accepted yet. */
    get seen(): boolean {
      return last !== null;
    },
  };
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
  return typeof payload === 'object' && payload !== null && isStamp((message as { stamp?: unknown }).stamp);
}
