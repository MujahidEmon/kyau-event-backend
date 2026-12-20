import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createVenueSchema,
  updateVenueSchema,
  listVenuesQuerySchema,
  venueIdParamsSchema,
  venueScheduleQuerySchema,
  createAllocationSchema,
  rejectAllocationSchema,
  cancelAllocationSchema,
  reviewAllocationSchema,
  listAllocationsQuerySchema,
  availabilityQuerySchema,
  allocationOnlyParamsSchema,
  eventIdParamsSchema,
} from './venues.validation.js';
import * as controller from './venues.controller.js';

/**
 * Venues and room allocation (PROJECT_CONTEXT §5.4).
 *
 *   /venues                       — the catalogue. Everyone with venue:read may
 *                                   list (both clients need the picker); only a
 *                                   Super Admin (venue:manage) may mutate.
 *   /events/:eventId/allocations  — a Head of Department requests a room for an
 *                                   event owned by their department.
 *   /venue-allocations/:id/...    — Super Admin approves/rejects; the requester
 *                                   may cancel.
 *
 * The route guard is the coarse gate; the service re-checks department/event
 * scope and returns 404/403.
 */
export const venuesRouter = Router();
venuesRouter.use(authenticate());

// Catalogue
venuesRouter.get(
  '/',
  policy('venue:read', { scope: 'any' }),
  validate({ query: listVenuesQuerySchema }),
  controller.listVenues,
);

venuesRouter.get(
  '/availability',
  policy('venue:read', { scope: 'any' }),
  validate({ query: availabilityQuerySchema }),
  controller.availability,
);

venuesRouter.post(
  '/',
  policy('venue:manage', { scope: 'global' }),
  validate({ body: createVenueSchema }),
  controller.createVenue,
);

venuesRouter.get(
  '/:id',
  policy('venue:read', { scope: 'any' }),
  validate({ params: venueIdParamsSchema }),
  controller.venueDetail,
);

venuesRouter.get(
  '/:id/schedule',
  policy('venue:read', { scope: 'any' }),
  validate({ params: venueIdParamsSchema, query: venueScheduleQuerySchema }),
  controller.venueSchedule,
);

venuesRouter.patch(
  '/:id',
  policy('venue:manage', { scope: 'global' }),
  validate({ params: venueIdParamsSchema, body: updateVenueSchema }),
  controller.updateVenue,
);

venuesRouter.delete(
  '/:id',
  policy('venue:manage', { scope: 'global' }),
  validate({ params: venueIdParamsSchema }),
  controller.deactivateVenue,
);

// ---------------------------------------------------------------------------
// Event-scoped allocation requests
// ---------------------------------------------------------------------------

export const eventVenuesRouter = Router();
eventVenuesRouter.use(authenticate());

eventVenuesRouter.get(
  '/:eventId/allocations',
  validate({ params: eventIdParamsSchema }),
  policy(['venue:read_allocations', 'venue:request'], { mode: 'any', scope: 'any' }),
  controller.listEventAllocations,
);

eventVenuesRouter.post(
  '/:eventId/allocations',
  validate({ params: eventIdParamsSchema, body: createAllocationSchema }),
  // Coarse gate: the caller must be able to request venues somewhere. The
  // service asserts the specific event's department (HoD scope) and 403s.
  policy('venue:request', { scope: 'any' }),
  controller.createAllocation,
);

// ---------------------------------------------------------------------------
// Allocation review / cancellation (id-addressed)
// ---------------------------------------------------------------------------

export const venueAllocationsRouter = Router();
venueAllocationsRouter.use(authenticate());

venueAllocationsRouter.get(
  '/',
  policy(['venue:approve', 'venue:read_allocations'], { mode: 'any', scope: 'any' }),
  validate({ query: listAllocationsQuerySchema }),
  controller.listAllocations,
);

venueAllocationsRouter.post(
  '/:allocationId/approve',
  policy('venue:approve', { scope: 'global' }),
  validate({ params: allocationOnlyParamsSchema, body: reviewAllocationSchema }),
  controller.approveAllocation,
);

venueAllocationsRouter.post(
  '/:allocationId/reject',
  policy('venue:approve', { scope: 'global' }),
  validate({ params: allocationOnlyParamsSchema, body: rejectAllocationSchema }),
  controller.rejectAllocation,
);

venueAllocationsRouter.post(
  '/:allocationId/cancel',
  policy(['venue:cancel', 'venue:approve'], { mode: 'any', scope: 'any' }),
  validate({ params: allocationOnlyParamsSchema, body: cancelAllocationSchema }),
  controller.cancelAllocation,
);
