import { describe, it, expect, vi } from 'vitest';
import {
  buildPushMessages,
  dispatchPush,
  registerPushToken,
  unregisterPushToken,
  EXPO_PUSH_DEFAULT_URL,
} from '../src/modules/notifications/push.service.js';

function makePrisma(tokens) {
  return {
    pushToken: {
      findMany: vi.fn(async ({ where }) => {
        const ids = where?.userId?.in ?? [];
        return tokens.filter((row) => ids.includes(row.userId));
      }),
      deleteMany: vi.fn(async ({ where }) => {
        const values = where?.token?.in ?? [];
        return { count: values.length };
      }),
      upsert: vi.fn(async ({ where, update, create, select }) => ({
        id: 'token-id',
        token: where.token,
        ...(update ?? create),
        ...(select ? {} : {}),
      })),
    },
  };
}

function okResponse(batch, overrideByToken = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      data: batch.map((message) => {
        const override = overrideByToken[message.to];
        if (override) return override;
        return { status: 'ok', id: `ticket-${message.to}` };
      }),
    }),
  };
}

describe('push message building', () => {
  it('creates one message per device token and includes notification data', () => {
    const messages = buildPushMessages(
      [
        {
          userId: 'u1',
          type: 'PAYMENT_STATUS',
          title: 'Payment update',
          body: 'Your payment was verified.',
          data: { registrationId: 'r1', status: 'VERIFIED' },
          notificationId: 'n1',
        },
        { userId: 'u2', type: 'EVENT_UPDATE', title: 'Ignored', body: 'No tokens', data: null },
      ],
      [
        { userId: 'u1', token: 'ExponentPushToken[a]' },
        { userId: 'u1', token: 'ExponentPushToken[b]' },
      ],
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      to: 'ExponentPushToken[a]',
      title: 'Payment update',
      body: 'Your payment was verified.',
      sound: 'default',
      priority: 'high',
      channelId: 'default',
    });
    expect(messages[0].data).toEqual({
      registrationId: 'r1',
      status: 'VERIFIED',
      type: 'PAYMENT_STATUS',
      notificationId: 'n1',
    });
    expect(messages[1].to).toBe('ExponentPushToken[b]');
  });
});

describe('dispatchPush', () => {
  it('batches messages in groups of 100 and sends the configured auth token', async () => {
    const tokens = Array.from({ length: 101 }, (_, i) => ({
      userId: 'u1',
      token: `ExponentPushToken[token-${i}]`,
    }));
    const prisma = makePrisma(tokens);
    const fetchImpl = vi.fn(async (_url, init) => {
      const batch = JSON.parse(init.body);
      return okResponse(batch);
    });

    const result = await dispatchPush(
      [
        {
          userId: 'u1',
          type: 'EVENT_ANNOUNCEMENT',
          title: 'New announcement',
          body: 'Bring your ID',
          data: { eventId: 'e1' },
          notificationId: 'n1',
        },
      ],
      {
        prisma,
        fetchImpl,
        endpoint: 'https://push.test/send',
        accessToken: 'expo-token',
      },
    );

    expect(result).toMatchObject({ sent: 101, failed: 0, invalidTokensRemoved: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://push.test/send');
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe('Bearer expo-token');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toHaveLength(100);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toHaveLength(1);
  });

  it('uses the default Expo endpoint when no override is configured', async () => {
    const prisma = makePrisma([{ userId: 'u1', token: 'ExponentPushToken[a]' }]);
    const fetchImpl = vi.fn(async (_url, init) => okResponse(JSON.parse(init.body)));
    await dispatchPush(
      { userId: 'u1', type: 'EVENT_UPDATE', title: 't', body: 'b', data: { eventId: 'e1' } },
      { prisma, fetchImpl, endpoint: undefined, accessToken: undefined },
    );
    expect(fetchImpl.mock.calls[0][0]).toBe(EXPO_PUSH_DEFAULT_URL);
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBeUndefined();
  });

  it('removes tokens reported as DeviceNotRegistered', async () => {
    const prisma = makePrisma([
      { userId: 'u1', token: 'ExponentPushToken[good]' },
      { userId: 'u1', token: 'ExponentPushToken[dead]' },
    ]);
    const fetchImpl = vi.fn(async (_url, init) =>
      okResponse(JSON.parse(init.body), {
        'ExponentPushToken[dead]': {
          status: 'error',
          message: 'Device is not registered',
          details: { error: 'DeviceNotRegistered' },
        },
      }),
    );

    const result = await dispatchPush(
      { userId: 'u1', type: 'PAYMENT_STATUS', title: 't', body: 'b', data: {} },
      { prisma, fetchImpl },
    );

    expect(result).toMatchObject({ sent: 1, failed: 1, invalidTokensRemoved: 1 });
    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({
      where: { token: { in: ['ExponentPushToken[dead]'] } },
    });
  });

  it('is a no-op when no tokens are registered', async () => {
    const prisma = makePrisma([]);
    const fetchImpl = vi.fn();
    const result = await dispatchPush(
      { userId: 'u1', type: 'PAYMENT_STATUS', title: 't', body: 'b', data: {} },
      { prisma, fetchImpl },
    );
    expect(result).toMatchObject({ sent: 0, failed: 0, skipped: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('counts HTTP failures without throwing into the caller', async () => {
    const prisma = makePrisma([{ userId: 'u1', token: 'ExponentPushToken[a]' }]);
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    const result = await dispatchPush(
      { userId: 'u1', type: 'PAYMENT_STATUS', title: 't', body: 'b', data: {} },
      { prisma, fetchImpl },
    );
    expect(result).toMatchObject({ sent: 0, failed: 1, invalidTokensRemoved: 0 });
  });
});

describe('push token registration', () => {
  it('upserts a token for the user and updates lastSeenAt', async () => {
    const prisma = makePrisma([]);
    const result = await registerPushToken(
      'user-1',
      { token: 'ExponentPushToken[abc]', platform: 'ANDROID', deviceId: 'device-1', appVersion: '1.0.0' },
      { prisma },
    );
    expect(prisma.pushToken.upsert).toHaveBeenCalledTimes(1);
    const args = prisma.pushToken.upsert.mock.calls[0][0];
    expect(args.where).toEqual({ token: 'ExponentPushToken[abc]' });
    expect(args.update).toMatchObject({ userId: 'user-1', platform: 'ANDROID', deviceId: 'device-1' });
    expect(args.create).toMatchObject({ token: 'ExponentPushToken[abc]', userId: 'user-1' });
    expect(result.userId).toBe('user-1');
  });

  it('unregisters only a token owned by the caller', async () => {
    const prisma = makePrisma([]);
    const result = await unregisterPushToken('user-1', 'ExponentPushToken[abc]', { prisma });
    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', token: 'ExponentPushToken[abc]' },
    });
    expect(result).toEqual({ removed: 0 });
  });
});
