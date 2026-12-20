import { getPrisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export const EXPO_PUSH_DEFAULT_URL = 'https://exp.host/--/api/v2/push/send';
export const PUSH_BATCH_SIZE = 100;

const TOKEN_SELECT = {
  id: true,
  token: true,
  platform: true,
  deviceId: true,
  appVersion: true,
  lastSeenAt: true,
  createdAt: true,
};

/**
 * Register or refresh an Expo push token for the authenticated user. Tokens are
 * unique; if a device switches accounts the row is reassigned to the new user.
 */
export async function registerPushToken(userId, input, { prisma = getPrisma() } = {}) {
  const now = new Date();
  const data = {
    userId,
    platform: input.platform,
    deviceId: input.deviceId ?? null,
    appVersion: input.appVersion ?? null,
    lastSeenAt: now,
  };
  return prisma.pushToken.upsert({
    where: { token: input.token },
    update: data,
    create: { token: input.token, ...data },
    select: TOKEN_SELECT,
  });
}

/** Remove a token owned by the caller. Another user's token is silently ignored. */
export async function unregisterPushToken(userId, token, { prisma = getPrisma() } = {}) {
  const result = await prisma.pushToken.deleteMany({ where: { userId, token } });
  return { removed: result.count };
}

function normalizeData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Turn notification entries + push token rows into Expo push messages.
 * Exported for unit testing.
 */
export function buildPushMessages(entries, tokens) {
  const tokensByUser = new Map();
  for (const row of tokens) {
    if (!row?.userId || !row?.token) continue;
    if (!tokensByUser.has(row.userId)) tokensByUser.set(row.userId, []);
    tokensByUser.get(row.userId).push(row.token);
  }

  const messages = [];
  for (const entry of entries) {
    const userTokens = tokensByUser.get(entry.userId);
    if (!userTokens || userTokens.length === 0) continue;
    const data = normalizeData(entry.data);
    if (entry.notificationId) data.notificationId = entry.notificationId;
    if (entry.type) data.type = entry.type;

    for (const to of userTokens) {
      messages.push({
        to,
        title: entry.title,
        body: entry.body,
        data,
        sound: 'default',
        priority: 'high',
        channelId: 'default',
      });
    }
  }
  return messages;
}

/**
 * Send notification entries to all registered devices via the Expo Push API.
 *
 * Fire-and-forget safe: network/HTTP errors are logged and counted, never
 * thrown into business workflows. Tokens Expo reports as unregistered are
 * removed so later batches stay clean.
 */
export async function dispatchPush(entries, options = {}) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter((e) => e?.userId);
  if (list.length === 0) return { sent: 0, failed: 0, skipped: true };

  const prisma = options.prisma ?? getPrisma();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const endpoint = options.endpoint ?? env.EXPO_PUSH_URL ?? EXPO_PUSH_DEFAULT_URL;
  const accessToken = options.accessToken ?? env.EXPO_ACCESS_TOKEN;
  const batchSize = options.batchSize ?? PUSH_BATCH_SIZE;

  if (typeof fetchImpl !== 'function') {
    logger.warn('push_dispatch_unavailable');
    return { sent: 0, failed: 0, skipped: true };
  }

  const userIds = [...new Set(list.map((e) => e.userId))];
  let tokens;
  try {
    tokens = await prisma.pushToken.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, token: true },
    });
  } catch (err) {
    logger.warn({ err }, 'push_tokens_lookup_failed');
    return { sent: 0, failed: 0, skipped: true };
  }
  if (!tokens.length) return { sent: 0, failed: 0, skipped: true };

  const messages = buildPushMessages(list, tokens);
  if (!messages.length) return { sent: 0, failed: 0, skipped: true };

  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
  };

  let sent = 0;
  let failed = 0;
  const invalidTokens = new Set();

  for (let offset = 0; offset < messages.length; offset += batchSize) {
    const batch = messages.slice(offset, offset + batchSize);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(batch),
      });
      if (!response?.ok) {
        failed += batch.length;
        logger.warn({ status: response?.status }, 'push_dispatch_http_failed');
        continue;
      }
      const payload = await response.json().catch(() => null);
      const tickets = Array.isArray(payload?.data) ? payload.data : [];
      for (let i = 0; i < batch.length; i += 1) {
        const ticket = tickets[i];
        if (ticket?.status === 'ok') {
          sent += 1;
          continue;
        }
        failed += 1;
        const errorCode = ticket?.details?.error;
        if (errorCode === 'DeviceNotRegistered' || errorCode === 'MismatchSenderId') {
          invalidTokens.add(batch[i].to);
        }
      }
    } catch (err) {
      failed += batch.length;
      logger.warn({ err }, 'push_dispatch_request_failed');
    }
  }

  if (invalidTokens.size > 0) {
    try {
      await prisma.pushToken.deleteMany({ where: { token: { in: [...invalidTokens] } } });
    } catch (err) {
      logger.warn({ err }, 'push_invalid_token_cleanup_failed');
    }
  }

  return { sent, failed, invalidTokensRemoved: invalidTokens.size };
}
