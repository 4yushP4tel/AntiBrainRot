import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { resetWakeMemory, scheduleWake, WAKE_ALARM } from '@/lib/background/alarms';
import { M, T0 } from './helpers/core';

const wall = () => T0;

beforeEach(() => {
  fakeBrowser.reset();
  resetWakeMemory();
});

describe('scheduleWake', () => {
  it('creates the abr-wake alarm at the requested time', async () => {
    expect(await scheduleWake(T0 + 10 * M, fakeBrowser.alarms, wall)).toBe(true);
    expect(await fakeBrowser.alarms.get(WAKE_ALARM)).toMatchObject({ name: 'abr-wake', scheduledTime: T0 + 10 * M });
    expect(await fakeBrowser.alarms.getAll()).toHaveLength(1);
  });

  it('is a no-op when the alarm is already set for that time', async () => {
    const create = vi.spyOn(fakeBrowser.alarms, 'create');
    await scheduleWake(T0 + M, fakeBrowser.alarms, wall);
    resetWakeMemory(); // as after a worker restart: the existing alarm is still recognised
    expect(await scheduleWake(T0 + M, fakeBrowser.alarms, wall)).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('moves the alarm when the time changes (one alarm only)', async () => {
    await scheduleWake(T0 + 60 * M, fakeBrowser.alarms, wall);
    expect(await scheduleWake(T0 + 5 * M, fakeBrowser.alarms, wall)).toBe(true);
    expect(await fakeBrowser.alarms.getAll()).toEqual([expect.objectContaining({ scheduledTime: T0 + 5 * M })]);
  });

  it('does not keep re-creating an alarm Chrome clamped to a later time', async () => {
    const created: number[] = [];
    const api = {
      get: vi.fn(async () => (created.length ? { name: WAKE_ALARM, scheduledTime: T0 + 30_000, persistAcrossSessions: true } : undefined)),
      create: vi.fn(async (_n: string, info: { when?: number }) => void created.push(info.when ?? 0)),
    };
    await scheduleWake(T0 + 5_000, api, wall);
    expect(await scheduleWake(T0 + 5_000, api, wall)).toBe(false);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('re-creates the alarm after it fired (gone) even for the same time', async () => {
    await scheduleWake(T0 + M, fakeBrowser.alarms, wall);
    await fakeBrowser.alarms.clear(WAKE_ALARM);
    expect(await scheduleWake(T0 + M, fakeBrowser.alarms, wall)).toBe(true);
  });

  it('never schedules in the past and rejects invalid times', async () => {
    await scheduleWake(T0 - M, fakeBrowser.alarms, wall);
    expect((await fakeBrowser.alarms.get(WAKE_ALARM))?.scheduledTime).toBe(T0 + 1);
    await expect(scheduleWake(Number.NaN, fakeBrowser.alarms, wall)).rejects.toThrow('invalid time');
  });
});
