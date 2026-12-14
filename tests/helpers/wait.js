/**
 * Poll a predicate until it is true or the timeout elapses.
 *
 * Notifications are intentionally delivered fire-and-forget after the business
 * transaction commits, so tests must wait for eventual delivery instead of
 * assuming the write is visible when the HTTP response returns.
 */
export async function waitForCondition(predicate, { timeoutMs = 3000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return predicate();
}

/** Wait until `userId` has more than `previousCount` notifications. */
export function waitForNotificationCount(prisma, userId, previousCount, options) {
  return waitForCondition(
    async () => (await prisma.notification.count({ where: { userId } })) > previousCount,
    options,
  );
}
