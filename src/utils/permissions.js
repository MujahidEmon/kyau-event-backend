/**
 * Permission-string helpers.
 *
 * Permissions are opaque `resource:action` keys (see docs/ROLE-PERMISSIONS.md).
 * This module deliberately knows nothing about specific roles or business
 * permissions — callers supply the required keys.
 */

/** True when a single granted key satisfies a single required key. Supports `*` and `resource:*`. */
export function permissionMatches(granted, required) {
  if (typeof granted !== 'string' || typeof required !== 'string') return false;
  if (granted === '*' || granted === required) return true;
  if (granted.endsWith(':*')) {
    return required.startsWith(granted.slice(0, -1));
  }
  return false;
}

/** True when EVERY required key is satisfied by the granted list. */
export function hasPermission(grantedList, required) {
  const granted = Array.isArray(grantedList) ? grantedList : [];
  const requiredList = Array.isArray(required) ? required : [required];
  return requiredList.every((key) => granted.some((grantedKey) => permissionMatches(grantedKey, key)));
}

/** True when ANY of the required keys is satisfied by the granted list. */
export function hasAnyPermission(grantedList, required) {
  const granted = Array.isArray(grantedList) ? grantedList : [];
  const requiredList = Array.isArray(required) ? required : [required];
  return requiredList.some((key) => granted.some((grantedKey) => permissionMatches(grantedKey, key)));
}
