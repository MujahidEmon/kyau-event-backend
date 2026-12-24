/**
 * Centralized permission catalog and role/assignment definitions.
 *
 * This is the SINGLE place permission keys and default grants live. Controllers
 * and services must reference these keys, never role names.
 *
 * Source: docs/ROLE-PERMISSIONS.md §3 (catalog) and §5 (matrix).
 *
 * Two keys are added beyond the §3 catalog because the matrix requires distinct
 * actions the catalog omitted (documented in ROLE-PERMISSIONS.md §3.1):
 *   - `event:update`   (E-07 update published, E-08 registration window, E-15 sessions/speakers)
 *   - `payment:reject` (PV-02 reject payment)
 */

export const PERMISSION_KEYS = Object.freeze([
  // user
  'user:read_self', 'user:update_self', 'user:read_dept', 'user:read_any',
  'user:create', 'user:update', 'user:deactivate', 'user:assign_role',
  // department
  'department:read', 'department:create', 'department:update', 'department:deactivate',
  'department:manage_admin',
  // category
  'category:read', 'category:create', 'category:update', 'category:deactivate',
  // event
  'event:create', 'event:update_draft', 'event:update', 'event:submit',
  // Two-stage approval: HOD (DEPT_ADMIN) reviews the first stage; `event:approve`
  // / `event:reject` remain the final Super-Admin stage.
  'event:hod_approve', 'event:hod_reject', 'event:approve',
  'event:reject', 'event:publish', 'event:cancel', 'event:complete', 'event:archive',
  'event:read_public', 'event:read_assigned', 'event:read_dept', 'event:read_any',
  'event:assign_staff',
  // event operations
  'food:read', 'food:manage', 'volunteer:manage',
  // venue / room allocation
  'venue:read', 'venue:manage', 'venue:request', 'venue:approve', 'venue:cancel',
  'venue:read_allocations',
  // registration
  'registration:create_self', 'registration:read_self',
  'registration:read_assigned', 'registration:read_dept', 'registration:read_participant_data',
  'registration:approve', 'registration:reject', 'registration:export',
  // payment
  'payment:submit_self', 'payment:read_self', 'payment:read_assigned', 'payment:configure',
  'payment:verify', 'payment:reject', 'payment:request_resubmission', 'payment:add_note',
  'payment:read_proof',
  // attendance
  'attendance:checkin', 'attendance:manual_checkin', 'attendance:correct', 'attendance:read_assigned',
  // committee
  'committee:read_assigned', 'committee:manage', 'committee:manage_tasks', 'committee:update_own_task',
  // report
  'report:read_assigned', 'report:read_dept', 'report:read_any', 'report:export',
  // audit
  'audit:read',
  // post-MVP
  'certificate:issue', 'certificate:revoke', 'certificate:read_self',
  'feedback:submit_self', 'feedback:read_summary',
]);

/**
 * Keys that change an event or run it. For events created by someone else a
 * Super Admin only reviews (approve / reject), so these do not come with the role.
 * Enforced in `middlewares/access-policy.js`; hidden from clients by
 * `scopedPermissions`.
 */
export const EVENT_MANAGEMENT_KEYS = Object.freeze([
  'event:update_draft', 'event:update', 'event:submit', 'event:publish', 'event:cancel',
  'event:complete', 'event:archive', 'event:assign_staff',
  'food:manage', 'volunteer:manage',
  'venue:request',
  'registration:approve', 'registration:reject',
  'payment:configure', 'payment:verify', 'payment:reject', 'payment:request_resubmission', 'payment:add_note',
  'attendance:checkin', 'attendance:manual_checkin', 'attendance:correct',
  'committee:manage', 'committee:manage_tasks', 'committee:update_own_task',
  'certificate:issue', 'certificate:revoke',
]);

/** Permission keys that a self-scoped role (Student/Guest) receives. */
export const SELF_SERVICE_PERMISSIONS = [
  'user:read_self',
  'user:update_self',
  'registration:create_self',
  'registration:read_self',
  'payment:submit_self',
  'payment:read_self',
  'certificate:read_self',
  'feedback:submit_self',
  // Reading public event sub-resources (sessions, speakers, tour plan) for a
  // published public event. Object-level visibility is checked in the service.
  'event:read_public',
  // Reading the venue catalogue is not sensitive: both clients need it to render
  // the venue picker during event creation and to show a venue's name/booking
  // state on event detail pages.
  'venue:read',
];

/**
 * Role definitions: the scope a role's grants apply at, plus the permission
 * keys granted. `GLOBAL` roles apply everywhere; `DEPARTMENT` roles apply only
 * within the department the role is bound to; `SELF` roles apply only to the
 * caller's own records.
 *
 * Event-level operational rights are NOT granted by role — they come from
 * `event_assignments` and committee membership (see below).
 */
export const ROLE_DEFINITIONS = Object.freeze({
  SUPER_ADMIN: { scope: 'GLOBAL', permissions: ['*'] },

  // Central administration: creates university-wide events and assigns their
  // staff. Department events belong to the department HOD/faculty scope, so the
  // Admin role carries no broad event/registration/payment/report grants.
  // Creating a central event auto-assigns the Admin as its EVENT_ORGANIZER,
  // which supplies the operational rights for that event only (including
  // event-scoped registration management, never account-level registration).
  ADMIN: {
    scope: 'GLOBAL',
    permissions: [
      'department:read',
      'event:create',
      'venue:read',
    ],
  },

  DEPT_ADMIN: {
    scope: 'DEPARTMENT',
    permissions: [
      'user:read_dept',
      'user:update',
      'user:deactivate',
      // NOTE: user:create / user:assign_role intentionally omitted — open
      // decision D-H. Deny by default.
      'department:read',
      'event:create',
      'event:update_draft',
      'event:update',
      'event:submit',
      // HOD reviews the first approval stage (two-stage workflow). The final
      // event:approve / event:reject remain Super-Admin-only.
      'event:hod_approve',
      'event:hod_reject',
      'event:publish',
      'event:cancel',
      'event:complete',
      'event:archive',
      'event:read_dept',
      'event:assign_staff',
      // Head of Department (the DEPT_ADMIN role) is the ONLY role permitted to
      // request a room for a department event. `venue:approve` is deliberately
      // absent — approval is a Super Admin action.
      'venue:read',
      'venue:request',
      'venue:cancel',
      'venue:read_allocations',
      'registration:read_dept',
      'registration:read_participant_data',
      'registration:approve',
      'registration:reject',
      'registration:export',
      'payment:configure',
      // NOTE: payment verification/read/proof omitted for Dept Admin — D-F
      // (event-assigned verifiers only).
      'attendance:checkin',
      'attendance:manual_checkin',
      'attendance:correct',
      'attendance:read_assigned',
      'committee:manage',
      'committee:manage_tasks',
      'committee:read_assigned',
      'report:read_assigned',
      'report:read_dept',
      'report:export',
      'feedback:read_summary',
      'certificate:issue',
      'certificate:revoke',
    ],
  },

  ORGANIZER: {
    scope: 'DEPARTMENT',
    // Legacy alias of FACULTY, kept for existing grants and clients.
    permissions: [
      ...SELF_SERVICE_PERMISSIONS,
      'department:read',
      'event:create',
      'event:update_draft',
      'event:update',
      'event:submit',
      'event:read_dept',
      'event:assign_staff',
      'venue:read_allocations',
      'registration:read_dept',
      'registration:read_participant_data',
      'registration:approve',
      'registration:reject',
      'registration:export',
      'payment:configure',
      'attendance:checkin',
      'attendance:manual_checkin',
      'attendance:read_assigned',
      'attendance:correct',
      'committee:manage',
      'committee:manage_tasks',
      'committee:read_assigned',
      'report:read_assigned',
      'report:read_dept',
      'report:export',
      'feedback:read_summary',
      'certificate:issue',
      'certificate:revoke',
    ],
  },

  // FACULTY is the primary faculty role. It can manage department events end to
  // end (details, forms, staff, registrations, payments configuration, check-in,
  // committees, certificates, reports); sensitive post-approval edits re-open
  // HOD approval and publishing stays with HOD/Admin/Super Admin. It also has
  // the self-service participant keys so faculty can register for eligible
  // events when the event enables faculty registration.
  FACULTY: {
    scope: 'DEPARTMENT',
    permissions: [
      ...SELF_SERVICE_PERMISSIONS,
      'department:read',
      'event:create',
      'event:update_draft',
      'event:update',
      'event:submit',
      'event:read_dept',
      'event:assign_staff',
      'venue:read_allocations',
      'registration:read_dept',
      'registration:read_participant_data',
      'registration:approve',
      'registration:reject',
      'registration:export',
      'payment:configure',
      'attendance:checkin',
      'attendance:manual_checkin',
      'attendance:read_assigned',
      'attendance:correct',
      'committee:manage',
      'committee:manage_tasks',
      'committee:read_assigned',
      'report:read_assigned',
      'report:read_dept',
      'report:export',
      'feedback:read_summary',
      'certificate:issue',
      'certificate:revoke',
    ],
  },

  // Faculty staff participate and take on assigned event duties, but cannot
  // create events by default (prompt §4).
  FACULTY_STAFF: { scope: 'SELF', permissions: [...SELF_SERVICE_PERMISSIONS] },

  STUDENT: { scope: 'SELF', permissions: [...SELF_SERVICE_PERMISSIONS] },
  GUEST: { scope: 'SELF', permissions: [...SELF_SERVICE_PERMISSIONS] },
  COMMITTEE_MEMBER: { scope: 'EVENT', permissions: [] },
  VOLUNTEER: { scope: 'EVENT', permissions: [] },
});

/**
 * Permissions granted by an event assignment of each type, scoped to that
 * single event. An assignment to Event A grants nothing for Event B.
 */
// The organizer bundle is shared by the legacy ORGANIZER type and the new
// EVENT_ORGANIZER role so the two cannot drift apart.
const ORGANIZER_EVENT_GRANTS = Object.freeze([
  'event:update_draft',
  'event:update',
  'event:submit',
  // Lifecycle actions for the organizer's OWN assigned event
  // (ROLE-PERMISSIONS §5.2 E-09/E-10/E-11). Scoped to this event only by the
  // assignment itself.
  'event:cancel',
  'event:complete',
  'event:archive',
  'event:read_assigned',
  'event:assign_staff',
  // An assigned organizer can see the room requested/allocated for the event
  // but cannot raise the request (that is the Head of Department's authority)
  // nor approve it (Super Admin only).
  'venue:read',
  'venue:read_allocations',
  'registration:read_assigned',
  'registration:read_participant_data',
  'registration:approve',
  'registration:reject',
  'registration:export',
  'payment:configure',
  'payment:read_assigned',
  'payment:add_note',
  'attendance:checkin',
  'attendance:manual_checkin',
  'attendance:correct',
  'attendance:read_assigned',
  'committee:manage',
  'committee:manage_tasks',
  'committee:read_assigned',
  'report:read_assigned',
  'report:export',
  'feedback:read_summary',
  'certificate:issue',
  'certificate:revoke',
]);

export const ASSIGNMENT_GRANTS = Object.freeze({
  ORGANIZER: [...ORGANIZER_EVENT_GRANTS],
  EVENT_ORGANIZER: [...ORGANIZER_EVENT_GRANTS],

  PAYMENT_VERIFIER: [
    'event:read_assigned',
    'payment:read_assigned',
    'payment:verify',
    'payment:reject',
    'payment:request_resubmission',
    'payment:add_note',
    'payment:read_proof',
  ],

  SCANNER: [
    'event:read_assigned',
    'attendance:checkin',
    'attendance:manual_checkin',
    'attendance:read_assigned',
  ],

  COMMITTEE_LEAD: [
    'event:read_assigned',
    'committee:read_assigned',
    'committee:manage_tasks',
    'committee:update_own_task',
    'attendance:read_assigned',
  ],

  COMMITTEE_MEMBER: ['event:read_assigned', 'committee:read_assigned', 'committee:update_own_task'],

  VOLUNTEER: ['event:read_assigned', 'committee:update_own_task'],

  // ---- Event-scoped operational roles (prompt §6) --------------------------
  // Each bundle is scoped to the single event the assignment belongs to.

  ATTENDANCE_SCANNER: [
    'event:read_assigned',
    'attendance:checkin',
    'attendance:manual_checkin',
    'attendance:read_assigned',
  ],

  REGISTRATION_MANAGER: [
    'event:read_assigned',
    'registration:read_assigned',
    'registration:read_participant_data',
    'registration:approve',
    'registration:reject',
    'registration:export',
  ],

  FOOD_MANAGER: ['event:read_assigned', 'food:read', 'food:manage'],

  FINANCE_MANAGER: ['event:read_assigned', 'payment:configure', 'payment:read_assigned', 'payment:add_note'],

  CERTIFICATE_MANAGER: ['event:read_assigned', 'certificate:issue', 'certificate:revoke'],

  VOLUNTEER_COORDINATOR: [
    'event:read_assigned',
    'volunteer:manage',
    'committee:manage_tasks',
    'committee:read_assigned',
  ],

  EVENT_STAFF: [
    'event:read_assigned',
    'registration:read_assigned',
    'attendance:read_assigned',
    'report:read_assigned',
  ],
});

/** Permissions granted by committee membership, based on the in-committee role. */
export const COMMITTEE_ROLE_GRANTS = Object.freeze({
  LEAD: ['event:read_assigned', 'committee:read_assigned', 'committee:manage_tasks', 'committee:update_own_task'],
  MEMBER: ['event:read_assigned', 'committee:read_assigned', 'committee:update_own_task'],
});

export const ROLE_NAMES = Object.freeze(Object.keys(ROLE_DEFINITIONS));
