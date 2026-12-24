/**
 * OpenAPI 3.0.3 specification for the KYAU Event Management API.
 *
 * Source of truth for the contract. `tests/openapi.test.js` asserts that this
 * document and the mounted Express routes stay in sync, so it cannot silently
 * drift as routes are added.
 *
 * Only IMPLEMENTED endpoints are described. Features deliberately deferred
 * (password reset without D-3, waiting list without D-B) are marked as such
 * rather than promised.
 */

const bearerAuth = { bearerAuth: [] };

const errorSchema = {
  type: 'object',
  required: ['success', 'message'],
  properties: {
    success: { type: 'boolean', example: false },
    message: { type: 'string', example: 'Validation failed' },
    code: { type: 'string', example: 'validation_error' },
    errors: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          code: { type: 'string' },
          message: { type: 'string' },
        },
      },
    },
  },
};

const paginationMeta = {
  type: 'object',
  properties: {
    page: { type: 'integer', example: 1 },
    limit: { type: 'integer', example: 20 },
    total: { type: 'integer', example: 137 },
    totalPages: { type: 'integer', example: 7 },
  },
};

function envelope(dataSchema, { array = false } = {}) {
  return {
    type: 'object',
    properties: {
      success: { type: 'boolean', example: true },
      message: { type: 'string' },
      data: array ? { type: 'array', items: dataSchema } : dataSchema,
      meta: paginationMeta,
    },
  };
}

const responses = {
  ok: (schema, opts) => ({ 200: { description: 'OK', content: { 'application/json': { schema: envelope(schema, opts) } } } }),
  created: (schema) => ({ 201: { description: 'Created', content: { 'application/json': { schema: envelope(schema) } } } }),
  noContent: () => ({ 204: { description: 'No content' } }),
  badRequest: () => ({ 400: { description: 'Validation failed', content: { 'application/json': { schema: errorSchema } } } }),
  unauthorized: () => ({ 401: { description: 'Not authenticated', content: { 'application/json': { schema: errorSchema } } } }),
  forbidden: () => ({ 403: { description: 'Not permitted', content: { 'application/json': { schema: errorSchema } } } }),
  notFound: () => ({ 404: { description: 'Not found (or not in the caller\'s scope)', content: { 'application/json': { schema: errorSchema } } } }),
  conflict: () => ({ 409: { description: 'Conflict: duplicate or invalid transition', content: { 'application/json': { schema: errorSchema } } } }),
  unprocessable: () => ({ 422: { description: 'Business rule rejected the request', content: { 'application/json': { schema: errorSchema } } } }),
  tooMany: () => ({ 429: { description: 'Rate limited', content: { 'application/json': { schema: errorSchema } } } }),
  unavailable: () => ({ 501: { description: 'Feature not available (unresolved decision)', content: { 'application/json': { schema: errorSchema } } } }),
};

const idParam = (name = 'id', description = 'Resource id (UUID)') => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', format: 'uuid' },
});

const pagination = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'sort', in: 'query', schema: { type: 'string' }, description: 'Allow-listed field, prefix with - for descending' },
];

// Schema fragments reused across operations.
const schemas = {
  LoginRequest: {
    type: 'object',
    required: ['password'],
    properties: {
      email: { type: 'string', format: 'email' },
      studentId: { type: 'string' },
      password: { type: 'string', minLength: 8, maxLength: 128 },
    },
    description: 'Exactly one of email or studentId is required.',
  },
  TokenPair: {
    type: 'object',
    properties: {
      accessToken: { type: 'string' },
      refreshToken: { type: 'string' },
      accessExpiresIn: { type: 'integer', example: 900 },
      user: { type: 'object' },
    },
  },
  Event: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string' },
      status: {
        type: 'string',
        enum: ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PUBLISHED', 'CANCELLED', 'COMPLETED', 'ARCHIVED'],
      },
      visibility: { type: 'string', enum: ['PUBLIC', 'PRIVATE'] },
      venue: { type: 'string', nullable: true, description: 'Free-text location (off-campus or unmanaged)' },
      venueId: { type: 'string', format: 'uuid', nullable: true, description: 'Managed room from the Venue catalogue' },
      venueRef: { type: 'object', nullable: true, description: 'Resolved managed venue { id, name, location, capacity }' },
      startAt: { type: 'string', format: 'date-time' },
      endAt: { type: 'string', format: 'date-time' },
      capacity: { type: 'integer' },
      registeredCount: { type: 'integer' },
    },
  },
  Registration: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      eventId: { type: 'string', format: 'uuid' },
      userId: { type: 'string', format: 'uuid' },
      status: {
        type: 'string',
        enum: ['PENDING', 'APPROVED', 'CONFIRMED', 'REJECTED', 'WAITLISTED', 'CANCELLED', 'WITHDRAWN'],
      },
      paymentStatus: {
        type: 'string',
        enum: ['UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED'],
      },
      registeredAt: { type: 'string', format: 'date-time' },
      confirmedAt: { type: 'string', format: 'date-time', nullable: true },
    },
  },
  Ticket: {
    type: 'object',
    properties: {
      ticketId: { type: 'string', format: 'uuid' },
      eventId: { type: 'string', format: 'uuid' },
      registrationId: { type: 'string', format: 'uuid' },
      status: { type: 'string', enum: ['ACTIVE', 'REVOKED', 'USED'] },
      token: { type: 'string', description: 'Fixed HMAC-signed ticket QR token (t1.<ticketId>.<issuedAtMs>.<hmac>). Identical in app, web, and email; carries no personal data.' },
      qrPayload: { type: 'string', description: 'Identical to token — the value to encode in the QR.' },
    },
  },
  Venue: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string' },
      location: { type: 'string', nullable: true },
      capacity: { type: 'integer', nullable: true },
      description: { type: 'string', nullable: true },
      departmentId: { type: 'string', format: 'uuid', nullable: true, description: 'null = university-wide room' },
      status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] },
      booked: { type: 'boolean', description: 'True while an APPROVED booking is in progress right now' },
      nextBooking: {
        type: 'object',
        nullable: true,
        properties: {
          allocationId: { type: 'string', format: 'uuid' },
          eventId: { type: 'string', format: 'uuid' },
          eventTitle: { type: 'string' },
          eventSlug: { type: 'string' },
          startAt: { type: 'string', format: 'date-time' },
          endAt: { type: 'string', format: 'date-time' },
          ongoing: { type: 'boolean' },
        },
      },
    },
  },
  VenueAllocation: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      venueId: { type: 'string', format: 'uuid' },
      eventId: { type: 'string', format: 'uuid' },
      departmentId: { type: 'string', format: 'uuid' },
      status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] },
      startAt: { type: 'string', format: 'date-time' },
      endAt: { type: 'string', format: 'date-time' },
      purpose: { type: 'string', nullable: true },
      reviewNote: { type: 'string', nullable: true },
      reviewedAt: { type: 'string', format: 'date-time', nullable: true },
      venue: { type: 'object' },
      event: { type: 'object' },
      requestedBy: { type: 'object' },
      reviewedBy: { type: 'object', nullable: true },
    },
  },
};

const reportPdf = (summary, description) => ({
  parameters: [idParam('eventId', 'Event id')],
  get: {
    tags: ['Reports'], summary, security: [bearerAuth], description,
    responses: {
      200: { description: 'PDF file', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
      ...responses.forbidden(),
      ...responses.notFound(),
    },
  },
});

export const openapiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'KYAU Event Management API',
    version: '1.0.0',
    description: [
      'Backend REST API for the Khwaja Yunus Ali University event management platform.',
      '',
      '**Authorization** is scoped three ways: role × department × event assignment, enforced server-side.',
      'See the 403/404 rule below.',
      '',
      '**403 vs 404:** 403 means the caller holds no capability at all; 404 means the resource exists but',
      'is outside the caller\'s scope (existence is never disclosed).',
      '',
      '**Payments are manual.** There is no gateway. Students submit a transaction reference and proof;',
      'an assigned verifier approves or rejects. The API never claims automatic MFS verification.',
    ].join('\n'),
  },
  servers: [{ url: '/api/v1', description: 'API v1' }],
  tags: [
    { name: 'Auth' }, { name: 'Users' }, { name: 'Departments' }, { name: 'Event Categories' },
    { name: 'Events' }, { name: 'Registrations' }, { name: 'Payments' }, { name: 'Tickets' },
    { name: 'Attendance' }, { name: 'Committees' }, { name: 'Tours' }, { name: 'Notifications' },
    { name: 'Venues' }, { name: 'Reports' }, { name: 'Media' }, { name: 'System' },
  ],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: { Error: errorSchema, PaginationMeta: paginationMeta, ...schemas },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'], summary: 'Liveness', security: [],
        responses: { ...responses.ok({ type: 'object' }) },
      },
    },
    '/health/ready': {
      get: {
        tags: ['System'], summary: 'Readiness (database)', security: [],
        responses: {
          200: { description: 'Ready' },
          503: { description: 'Not ready', content: { 'application/json': { schema: errorSchema } } },
        },
      },
    },

    // ---------------------------------------------------------------- Auth
    '/auth/login': {
      post: {
        tags: ['Auth'], summary: 'Log in', security: [],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } } } },
        responses: {
          ...responses.ok({ $ref: '#/components/schemas/TokenPair' }),
          ...responses.badRequest(), ...responses.unauthorized(), ...responses.tooMany(),
        },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'], summary: 'Rotate refresh token', security: [],
        description: 'Reuse of an already-rotated token revokes the whole family and returns 409.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/TokenPair' }), ...responses.unauthorized(), ...responses.conflict(), ...responses.tooMany() },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'], summary: 'Revoke the refresh-token family', security: [bearerAuth],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { refreshToken: { type: 'string' } } } } } },
        responses: { ...responses.noContent(), ...responses.unauthorized() },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'], summary: 'Current identity, roles and effective permissions', security: [bearerAuth],
        responses: { ...responses.ok({ type: 'object' }), ...responses.unauthorized() },
      },
    },
    '/auth/password/change': {
      post: {
        tags: ['Auth'], summary: 'Change own password', security: [bearerAuth],
        description: 'Bumps tokenVersion, invalidating all live access tokens.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string' }, newPassword: { type: 'string' } } } } } },
        responses: { ...responses.noContent(), ...responses.badRequest(), ...responses.unauthorized(), ...responses.tooMany() },
      },
    },
    '/auth/register': {
      post: {
        tags: ['Auth'], summary: 'Self-registration (opt-in)', security: [],
        description: 'Enabled only when ALLOW_SELF_REGISTRATION=true (D-1 resolved). Creates a PENDING STUDENT that an administrator must activate. Otherwise 501.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['fullName', 'password'], properties: { fullName: { type: 'string' }, email: { type: 'string', format: 'email' }, studentId: { type: 'string' }, phone: { type: 'string' }, departmentId: { type: 'string', format: 'uuid' }, password: { type: 'string', minLength: 8, maxLength: 128 } }, description: 'Exactly one of email or studentId.' } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.conflict(), ...responses.unavailable(), ...responses.tooMany() },
      },
    },
    '/auth/password/forgot': {
      post: { tags: ['Auth'], summary: 'Password reset request by email (unavailable)', security: [], description: 'No email/SMS provider is configured (D-3). Use POST /users/{id}/password-reset instead.', responses: { ...responses.unavailable(), ...responses.tooMany() } },
    },
    '/auth/password/reset': {
      post: {
        tags: ['Auth'], summary: 'Complete an admin-issued password reset', security: [],
        description: 'Consumes a single-use token from POST /users/{id}/password-reset. Bumps tokenVersion and revokes all refresh tokens.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['token', 'newPassword'], properties: { token: { type: 'string' }, newPassword: { type: 'string', minLength: 8, maxLength: 128 } } } } } },
        responses: { ...responses.noContent(), ...responses.badRequest(), ...responses.tooMany() },
      },
    },

    // --------------------------------------------------------------- Users
    '/users/me': {
      get: { tags: ['Users'], summary: 'Own profile', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.unauthorized() } },
      patch: {
        tags: ['Users'], summary: 'Update own profile', security: [bearerAuth],
        description: 'Allow-list: fullName, email, phone (contact no). Changing the email also requires currentPassword. Protected fields (status, roles, passwordHash) are rejected with 400.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { fullName: { type: 'string' }, email: { type: 'string', format: 'email' }, currentPassword: { type: 'string' }, phone: { type: 'string' } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.unauthorized() },
      },
    },
    '/users/me/assignments': {
      get: { tags: ['Users'], summary: 'My event roles / assignments', security: [bearerAuth], description: 'The caller\'s own event assignments with the event summary and effective permissions. Scoped to the caller only.', responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.unauthorized() } },
    },
    '/roles': {
      get: { tags: ['Users'], summary: 'Role catalog', security: [bearerAuth], description: 'Available roles with ids and scopes for role assignment. Requires user:assign_role (global).', responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden() } },
    },
    '/users': {
      get: {
        tags: ['Users'], summary: 'List users (scoped)', security: [bearerAuth],
        description: 'A Dept Admin is confined to their own department. Phone numbers are omitted from list projections.',
        parameters: [...pagination,
          { name: 'departmentId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'role', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } },
          { name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden() },
      },
      post: {
        tags: ['Users'], summary: 'Provision a user (Super Admin)', security: [bearerAuth],
        description: 'Returns a one-time initial password. Must be changed on first login.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['fullName'], properties: { fullName: { type: 'string' }, email: { type: 'string', format: 'email' }, studentId: { type: 'string' }, phone: { type: 'string' }, departmentId: { type: 'string', format: 'uuid' }, roleIds: { type: 'array', items: { type: 'string', format: 'uuid' } } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/users/{id}': {
      parameters: [idParam()],
      get: { tags: ['Users'], summary: 'User detail (scoped)', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      patch: { tags: ['Users'], summary: 'Update a user', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.notFound() } },
    },
    '/users/{id}/status': {
      parameters: [idParam()],
      patch: {
        tags: ['Users'], summary: 'Activate / deactivate', security: [bearerAuth],
        description: 'Deactivation bumps tokenVersion, revoking live access tokens.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() },
      },
    },
    '/users/{id}/password-reset': {
      parameters: [idParam()],
      post: {
        tags: ['Users'], summary: 'Issue a password-reset token (admin)', security: [bearerAuth],
        description: 'Returns a single-use token (valid 1 hour) exactly once, for out-of-band delivery. Requires user:update in scope.',
        responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/users/{id}/roles': {
      parameters: [idParam()],
      get: { tags: ['Users'], summary: 'List a user\'s roles', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
      post: {
        tags: ['Users'], summary: 'Assign a role (Super Admin)', security: [bearerAuth],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['roleId'], properties: { roleId: { type: 'string', format: 'uuid' }, departmentId: { type: 'string', format: 'uuid' } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/users/{id}/roles/{roleId}': {
      parameters: [idParam(), idParam('roleId', 'Role id')],
      delete: { tags: ['Users'], summary: 'Revoke a role', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() } },
    },

    // --------------------------------------------------------- Departments
    '/departments': {
      get: {
        tags: ['Departments'], summary: 'List departments', security: [bearerAuth],
        parameters: [...pagination,
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } },
          { name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden() },
      },
      post: {
        tags: ['Departments'], summary: 'Create a department (Super Admin)', security: [bearerAuth],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'code'], properties: { name: { type: 'string' }, code: { type: 'string' } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/departments/{id}': {
      parameters: [idParam()],
      get: { tags: ['Departments'], summary: 'Department detail', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      patch: { tags: ['Departments'], summary: 'Update a department', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.notFound() } },
    },
    '/departments/{id}/status': {
      parameters: [idParam()],
      patch: {
        tags: ['Departments'], summary: 'Activate / deactivate', security: [bearerAuth],
        description: 'Blocked (422) while the department still has active users or events.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.unprocessable() },
      },
    },

    // ----------------------------------------------------- Event categories
    '/event-categories': {
      get: { tags: ['Event Categories'], summary: 'List categories', security: [], parameters: [...pagination, { name: 'isActive', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } }], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
      post: {
        tags: ['Event Categories'], summary: 'Create a category (Super Admin)', security: [bearerAuth],
        description: 'Only the six approved categories may be created: Seminar, Workshop, Conference, Training Session, Department Tour, Cultural Program.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/event-categories/{id}': {
      parameters: [idParam()],
      patch: { tags: ['Event Categories'], summary: 'Update / toggle a category', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { isActive: { type: 'boolean' }, displayOrder: { type: 'integer' } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() } },
    },

    // -------------------------------------------------------------- Events
    '/events': {
      get: {
        tags: ['Events'], summary: 'Public event discovery', security: [],
        description: 'Returns only PUBLISHED + PUBLIC events. An optional token does not widen the result.',
        parameters: [...pagination,
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'categoryId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'departmentId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'startAfter', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'startBefore', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'availability', in: 'query', schema: { type: 'string', enum: ['has_capacity'] } }],
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }, { array: true }) },
      },
      post: {
        tags: ['Events'], summary: 'Create a draft event', security: [bearerAuth],
        description: 'Organizers and Dept Admins may create within their own department only.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title', 'description', 'categoryId', 'departmentId', 'startAt', 'endAt', 'registrationOpenAt', 'registrationCloseAt', 'capacity', 'requiresApproval'], properties: { title: { type: 'string' }, description: { type: 'string' }, categoryId: { type: 'string', format: 'uuid' }, departmentId: { type: 'string', format: 'uuid' }, startAt: { type: 'string', format: 'date-time' }, endAt: { type: 'string', format: 'date-time' }, registrationOpenAt: { type: 'string', format: 'date-time' }, registrationCloseAt: { type: 'string', format: 'date-time' }, capacity: { type: 'integer' }, requiresApproval: { type: 'boolean' }, venue: { type: 'string' }, visibility: { type: 'string', enum: ['PUBLIC', 'PRIVATE'] } } } } } },
        responses: { ...responses.created({ $ref: '#/components/schemas/Event' }), ...responses.badRequest(), ...responses.forbidden() },
      },
    },
    '/events/manage/list': {
      get: {
        tags: ['Events'], summary: 'Management listing (scoped)', security: [bearerAuth],
        description: 'Department ∪ event assignments. Never widens beyond the caller\'s scope.',
        parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string' } }],
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }, { array: true }), ...responses.forbidden() },
      },
    },
    '/events/{id}': {
      parameters: [idParam()],
      get: { tags: ['Events'], summary: 'Event detail', security: [], description: 'Public when PUBLISHED + PUBLIC; otherwise scoped (404 when out of scope).', responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.notFound() } },
      patch: {
        tags: ['Events'], summary: 'Edit an event', security: [bearerAuth],
        description: 'Editable while DRAFT/REJECTED/APPROVED/PUBLISHED. Dates and capacity are locked once registrations exist (422).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.badRequest(), ...responses.notFound(), ...responses.conflict(), ...responses.unprocessable() },
      },
    },
    '/events/{id}/status-history': {
      parameters: [idParam()],
      get: { tags: ['Events'], summary: 'Lifecycle history', security: [bearerAuth], parameters: [...pagination], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    ...Object.fromEntries(
      ['submit', 'approve', 'reject', 'publish', 'cancel', 'complete', 'archive'].map((action) => [
        `/events/{id}/${action}`,
        {
          parameters: [idParam()],
          post: {
            tags: ['Events'],
            summary: `${action[0].toUpperCase()}${action.slice(1)} an event`,
            security: [bearerAuth],
            description:
              action === 'approve' || action === 'reject'
                ? 'Final approval stage. Super Admin only; the HOD first stage is POST /events/{id}/hod-approve|hod-reject. Approving an event with a managed venue books that venue automatically.'
                : action === 'publish'
                  ? 'Requires title, description, a location and a future endAt. A managed venue is booked automatically on approval; no separate venue approval is required.'
                  : action === 'cancel'
                    ? 'Cancelling revokes all issued tickets, cancels active registrations, releases the venue booking and notifies participants.'
                    : `Valid per the event state machine; an illegal transition returns 409.`,
            requestBody:
              action === 'reject' || action === 'cancel'
                ? { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5 } } } } } }
                : { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string' } } } } } },
            responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict(), ...responses.unprocessable() },
          },
        },
      ]),
    ),
    '/events/{id}/hod-approve': {
      parameters: [idParam()],
      post: {
        tags: ['Events'], summary: 'HOD first-stage approval', security: [bearerAuth],
        description: 'The department HOD approves a faculty submission; it then moves to PENDING_SUPER_ADMIN_APPROVAL. Self-approval is forbidden (403 self_approval_forbidden).',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/events/{id}/hod-reject': {
      parameters: [idParam()],
      post: {
        tags: ['Events'], summary: 'HOD first-stage rejection', security: [bearerAuth],
        description: 'Rejects a faculty submission at the HOD stage. A reason is required. Self-approval is forbidden.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5 } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/events/{id}/registration-window': {
      parameters: [idParam()],
      patch: {
        tags: ['Events'], summary: 'Change the registration window', security: [bearerAuth],
        description: 'Only while PUBLISHED; must keep open < close ≤ startAt.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['registrationCloseAt'], properties: { registrationOpenAt: { type: 'string', format: 'date-time' }, registrationCloseAt: { type: 'string', format: 'date-time' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.conflict(), ...responses.unprocessable() },
      },
    },

    // ------------------------------------------------------ Staff assignments
    '/events/{eventId}/assignments': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Events'], summary: 'List event staff assignments', security: [bearerAuth],
        description: 'Requires event:assign_staff at department or event scope. Grants are scoped to THIS event only.',
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
      post: {
        tags: ['Events'], summary: 'Assign event staff', security: [bearerAuth],
        description: 'Assigns a catalog event role (EVENT_ORGANIZER / ATTENDANCE_SCANNER / REGISTRATION_MANAGER / FOOD_MANAGER / FINANCE_MANAGER / CERTIFICATE_MANAGER / VOLUNTEER_COORDINATOR / EVENT_STAFF, plus legacy types) or a custom event role. Permissions are scoped to THIS event only. A caller may only grant permissions they hold.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['userId'], properties: { userId: { type: 'string', format: 'uuid' }, assignmentType: { type: 'string', enum: ['EVENT_ORGANIZER', 'ATTENDANCE_SCANNER', 'REGISTRATION_MANAGER', 'FOOD_MANAGER', 'FINANCE_MANAGER', 'CERTIFICATE_MANAGER', 'VOLUNTEER_COORDINATOR', 'EVENT_STAFF', 'ORGANIZER', 'PAYMENT_VERIFIER', 'COMMITTEE_LEAD', 'COMMITTEE_MEMBER', 'VOLUNTEER', 'SCANNER'] }, customRoleId: { type: 'string', format: 'uuid' }, permissions: { type: 'array', items: { type: 'string' } } }, oneOf: [{ required: ['assignmentType'] }, { required: ['customRoleId'] }] } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/events/{eventId}/assignments/{assignmentId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('assignmentId', 'Assignment id')],
      patch: {
        tags: ['Events'], summary: 'Change an event staff assignment', security: [bearerAuth],
        description: 'Changes the role source and/or permission override. A caller may only grant permissions they hold for the event (403 permission_escalation).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { assignmentType: { type: 'string' }, customRoleId: { type: 'string', format: 'uuid', nullable: true }, permissions: { type: 'array', items: { type: 'string' }, nullable: true } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
      delete: {
        tags: ['Events'], summary: 'Remove an event staff assignment', security: [bearerAuth],
        description: 'Revokes the assignment and every permission it granted for the event. The change is recorded in assignment history.',
        responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/events/{eventId}/assignments/history': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Events'], summary: 'Assignment history', security: [bearerAuth],
        description: 'Append-only ASSIGNED/UPDATED/REVOKED records for the event team.',
        parameters: [...pagination],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/events/{eventId}/assignable-users': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Events'], summary: 'Search users assignable to the event', security: [bearerAuth],
        description: 'Event-scoped directory search (name/studentId/employeeId/email/phone), filtered by role and department. ACTIVE users only. Requires event:assign_staff.',
        parameters: [...pagination,
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'role', in: 'query', schema: { type: 'string', enum: ['STUDENT', 'FACULTY', 'FACULTY_STAFF'] } },
          { name: 'departmentId', in: 'query', schema: { type: 'string', format: 'uuid' } }],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/events/{eventId}/event-roles': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Events'], summary: 'List custom event roles', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() } },
      post: {
        tags: ['Events'], summary: 'Create a custom event role', security: [bearerAuth],
        description: 'A named permission bundle scoped to this event. A caller may only grant permissions they hold (403 permission_escalation).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'permissions'], properties: { name: { type: 'string' }, description: { type: 'string' }, permissions: { type: 'array', items: { type: 'string' } } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/events/{eventId}/event-roles/{roleId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('roleId', 'Custom role id')],
      delete: { tags: ['Events'], summary: 'Delete a custom event role', security: [bearerAuth], description: 'Blocked (409 role_in_use) while the role is still assigned.', responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() } },
    },

    // ------------------------------------------------------- Registrations
    '/events/{eventId}/registrations': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Registrations'], summary: 'Register (self)', security: [bearerAuth],
        description: 'The participant is derived from the token — a userId in the body is rejected. Capacity and duplicates are enforced transactionally; a full event returns 409 (no waiting list). Tours that ask for consent need consentAccepted: true.',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { answers: { type: 'array', items: { type: 'object', properties: { formFieldId: { type: 'string', format: 'uuid' }, value: { type: 'string' }, valueJson: {} } } }, documentMediaIds: { type: 'array', items: { type: 'string', format: 'uuid' } }, consentAccepted: { type: 'boolean' } } } } } },
        responses: { ...responses.created({ $ref: '#/components/schemas/Registration' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict(), ...responses.unprocessable() },
      },
      get: { tags: ['Registrations'], summary: 'List registrations (staff)', security: [bearerAuth], parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string' } }, { name: 'paymentStatus', in: 'query', schema: { type: 'string' } }, { name: 'q', in: 'query', schema: { type: 'string' } }], responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }, { array: true }), ...responses.notFound() } },
    },
    '/events/{eventId}/registration-form-fields': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Registrations'], summary: 'Form field definitions', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
      post: { tags: ['Registrations'], summary: 'Create a form field', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['label', 'fieldType'], properties: { label: { type: 'string' }, fieldType: { type: 'string', enum: ['TEXT', 'TEXTAREA', 'NUMBER', 'DATE', 'SELECT', 'MULTISELECT', 'CHECKBOX', 'FILE'] }, isRequired: { type: 'boolean' }, options: { type: 'array', items: { type: 'string' } }, orderIndex: { type: 'integer' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() } },
    },
    '/events/{eventId}/registration-form-fields/{fieldId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('fieldId', 'Form field id')],
      patch: { tags: ['Registrations'], summary: 'Update a form field', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() } },
      delete: { tags: ['Registrations'], summary: 'Delete a form field', security: [bearerAuth], description: 'Blocked with 409 if answers already reference the field.', responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/registrations/me': {
      get: { tags: ['Registrations'], summary: 'My registrations', security: [bearerAuth], parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string' } }], responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }, { array: true }), ...responses.unauthorized() } },
    },
    '/registrations/{id}': {
      parameters: [idParam()],
      get: { tags: ['Registrations'], summary: 'Registration detail', security: [bearerAuth], description: 'Owner or staff in scope; another user\'s registration returns 404.', responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.notFound() } },
    },
    '/registrations/{id}/status-history': {
      parameters: [idParam()],
      get: { tags: ['Registrations'], summary: 'Registration status history', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    '/registrations/{id}/approve': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Approve a registration', security: [bearerAuth], description: 'Cascades to CONFIRMED (and issues a ticket) only if payment is satisfied.', responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/registrations/{id}/reject': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Reject a registration', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 3 } } } } } }, responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() } },
    },

    // ------------------------------------------------------------- Tickets
    '/registrations/{id}/ticket': {
      parameters: [idParam()],
      get: {
        tags: ['Tickets'], summary: 'View own ticket', security: [bearerAuth],
        description: 'Returns the ticket\'s fixed signed QR token to its owner (same value on every fetch and in the ticket email). 409 unless the registration is CONFIRMED.',
        responses: { ...responses.ok({ $ref: '#/components/schemas/Ticket' }), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/registrations/{id}/ticket/email': {
      parameters: [idParam()],
      post: {
        tags: ['Tickets'], summary: 'Send or resend the ticket email', security: [bearerAuth],
        description: 'Queues a fresh ticket email with an inline + attached QR code using the same fixed signed token shown in the app. For the confirmed registration owner (staff in event scope may also trigger it). Returns the delivery status and whether a provider is configured.',
        responses: { ...responses.ok({ type: 'object' }), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/registrations/{id}/ticket/email/preview': {
      parameters: [idParam()],
      get: {
        tags: ['Tickets'], summary: 'Preview the ticket email', security: [bearerAuth],
        description: 'Returns the rendered ticket email HTML (with the same fixed QR token shown in the app) for a confirmed registration. Owner or staff in event scope.',
        responses: { ...responses.ok({ type: 'object' }), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/tickets/{ticketId}/reissue': {
      parameters: [idParam('ticketId', 'Ticket id')],
      post: { tags: ['Tickets'], summary: 'Reissue a ticket (staff)', security: [bearerAuth], description: 'Revokes the current ticket and issues a replacement, preserving the reissue chain.', responses: { ...responses.ok({ $ref: '#/components/schemas/Ticket' }), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() } },
    },

    // ----------------------------------------------------------- Attendance
    '/events/{eventId}/attendance/check-in': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Attendance'], summary: 'QR check-in', security: [bearerAuth],
        description: 'Only staff assigned to THIS event (SCANNER/ORGANIZER). Atomic one-shot claim; concurrent scans yield exactly one success.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['token'], properties: { token: { type: 'string' } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict(), ...responses.unprocessable() },
      },
    },
    '/events/{eventId}/attendance/manual': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Attendance'], summary: 'Manual check-in', security: [bearerAuth],
        description: 'Requires SCANNER/ORGANIZER (D-26) and a reason; audited.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['registrationId', 'reason'], properties: { registrationId: { type: 'string', format: 'uuid' }, reason: { type: 'string' } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/events/{eventId}/attendance/lookup': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Attendance'], summary: 'Lookup participants for manual check-in', security: [bearerAuth],
        description: 'Minimal identity fields for live registrations, for staff holding attendance:manual_checkin. Supports name/studentId search.',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } },
        ],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/events/{eventId}/attendance': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Attendance'], summary: 'Attendance list', security: [bearerAuth],
        description: 'Participant names are returned only to management-level grants; otherwise registration ids and metadata only. `meta.namesIncluded` reports which view.',
        parameters: [...pagination, { name: 'method', in: 'query', schema: { type: 'string', enum: ['QR', 'MANUAL'] } }, { name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() },
      },
    },
    '/attendance/{id}/corrections': {
      parameters: [idParam()],
      post: { tags: ['Attendance'], summary: 'Correct attendance', security: [bearerAuth], description: 'UNDO removes the record and resets the ticket; corrections are append-only.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['correctionType', 'reason'], properties: { correctionType: { type: 'string', enum: ['UNDO', 'REINSTATE', 'EDIT'] }, reason: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/attendance/me': {
      get: { tags: ['Attendance'], summary: 'My attendance history', security: [bearerAuth], parameters: [...pagination], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
    },

    // ------------------------------------------------------------ Payments
    '/events/{eventId}/payment-config': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Payments'], summary: 'Read payment configuration', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      put: {
        tags: ['Payments'], summary: 'Configure event payments', security: [bearerAuth],
        description: 'Paid events require fee > 0; free events require 0. Currency is BDT. Marking an event free converts UNPAID registrations to WAIVED.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['isPaid'], properties: { isPaid: { type: 'boolean' }, feeAmount: { type: 'number' }, paymentDeadline: { type: 'string', format: 'date-time' }, proofRequired: { type: 'boolean' }, instructions: { type: 'string' } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() },
      },
    },
    '/events/{eventId}/payment-config/method-accounts': {
      parameters: [idParam('eventId', 'Event id')],
      post: { tags: ['Payments'], summary: 'Add or update a receiver account', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['method', 'receiverAccount'], properties: { method: { type: 'string', enum: ['BKASH', 'NAGAD', 'ROCKET', 'OTHER_MFS', 'BANK'] }, receiverAccount: { type: 'string' }, accountType: { type: 'string' }, isEnabled: { type: 'boolean' }, instructions: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() } },
    },
    '/payment-configs/{configId}/method-accounts/{accountId}': {
      parameters: [idParam('configId', 'Payment config id'), idParam('accountId', 'Method account id')],
      delete: { tags: ['Payments'], summary: 'Remove a receiver account', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/events/{eventId}/payment-submissions': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Payments'], summary: 'List event payment submissions (verifier)', security: [bearerAuth], parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string' } }], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    '/events/{eventId}/payment-submissions/bulk-verify': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Payments'], summary: 'Verify many payment submissions (assigned verifier)', security: [bearerAuth],
        description: 'Verify explicit submission ids or every pending (SUBMITTED/UNDER_REVIEW) submission for the event (up to 500). Each item is an independent decision; per-item results are returned. With approvePending=true a PENDING registration is approved together with verification so it confirms, issues a ticket, and queues the ticket email.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { submissionIds: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 500 }, allPending: { type: 'boolean' }, note: { type: 'string' }, approvePending: { type: 'boolean' } }, oneOf: [{ required: ['submissionIds'] }, { required: ['allPending'] }] } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/registrations/{id}/payments': {
      parameters: [idParam()],
      post: {
        tags: ['Payments'], summary: 'Submit payment evidence (self)', security: [bearerAuth],
        description: 'Owner only. Manual payment: no gateway. Amount must equal the fee; the reference is normalised and must be globally unique. Never claims automatic verification.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['method', 'amount', 'reference'], properties: { method: { type: 'string', enum: ['BKASH', 'NAGAD', 'ROCKET', 'OTHER_MFS', 'BANK'] }, amount: { type: 'number', exclusiveMinimum: 0 }, reference: { type: 'string', minLength: 4 }, senderAccount: { type: 'string' }, receiverAccount: { type: 'string' }, paidAt: { type: 'string', format: 'date-time' }, proofMediaId: { type: 'string', format: 'uuid' }, note: { type: 'string' } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict(), ...responses.unprocessable() },
      },
      get: { tags: ['Payments'], summary: 'Payment submission history', security: [bearerAuth], description: 'Owner or staff; append-only history of every submission and decision.', responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    '/payment-submissions/{id}': {
      parameters: [idParam()],
      get: { tags: ['Payments'], summary: 'Submission detail (verifier or owner)', security: [bearerAuth], description: 'Requires payment:read_assigned (assigned verifier) or ownership.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/payment-submissions/{id}/proof': {
      parameters: [idParam()],
      get: { tags: ['Payments'], summary: 'Access the proof file', security: [bearerAuth], description: 'Owner or assigned verifier. Returns private metadata only — never a public URL. Staff access is audited.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/payment-submissions/{id}/verify': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Verify a payment (assigned verifier)', security: [bearerAuth], description: 'Confirming the registration requires BOTH approval and verified payment. With approvePending=true a PENDING registration is approved in the same transaction so verification confirms it, issues its ticket, and queues the ticket email.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string' }, approvePending: { type: 'boolean' } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.conflict(), ...responses.unprocessable() } },
    },
    '/payment-submissions/{id}/reject': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Reject a payment (assigned verifier)', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5 } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/payment-submissions/{id}/request-resubmission': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Request resubmission (assigned verifier)', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5 } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/payment-submissions/{id}/notes': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Add an internal review note', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['note'], properties: { note: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden() } },
    },
    '/payment-submissions/{id}/under-review': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Move a submission to UNDER_REVIEW', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/payment-submissions/{id}/reviews': {
      parameters: [idParam()],
      get: { tags: ['Payments'], summary: 'Review history', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    // ----------------------------------------------------------- Committees
    '/events/{eventId}/committees': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Committees'], summary: 'List committees', security: [bearerAuth], description: 'Managers see all; a member sees only their own committees.', responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
      post: { tags: ['Committees'], summary: 'Create a committee', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['type'], properties: { type: { type: 'string', enum: ['ORGANIZING', 'REGISTRATION', 'TRANSPORT', 'FINANCE', 'HOSPITALITY', 'DISCIPLINE', 'MEDIA', 'DECORATION', 'TECHNICAL', 'RECEPTION', 'CULTURAL', 'VOLUNTEER'] }, name: { type: 'string' }, description: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden() } },
    },
    '/committees/me': {
      get: { tags: ['Committees'], summary: 'My committees', security: [bearerAuth], parameters: [...pagination], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
    },
    '/committees/{id}': {
      parameters: [idParam()],
      get: { tags: ['Committees'], summary: 'Committee detail', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      patch: { tags: ['Committees'], summary: 'Update a committee', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden() } },
      delete: { tags: ['Committees'], summary: 'Delete a committee', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden() } },
    },
    '/committees/{id}/members': {
      parameters: [idParam()],
      post: { tags: ['Committees'], summary: 'Add a member or lead', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['userId'], properties: { userId: { type: 'string', format: 'uuid' }, roleInCommittee: { type: 'string', enum: ['LEAD', 'MEMBER'] } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/committees/{id}/members/{userId}': {
      parameters: [idParam(), idParam('userId', 'User id')],
      delete: { tags: ['Committees'], summary: 'Remove a member', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/committees/{id}/tasks': {
      parameters: [idParam()],
      get: { tags: ['Committees'], summary: 'List tasks', security: [bearerAuth], parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string', enum: ['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE'] } }, { name: 'assigneeId', in: 'query', schema: { type: 'string', format: 'uuid' } }], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
      post: { tags: ['Committees'], summary: 'Create a task', security: [bearerAuth], description: 'Committee lead or event task manager. The assignee must be a committee member.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title'], properties: { title: { type: 'string' }, description: { type: 'string' }, assigneeId: { type: 'string', format: 'uuid' }, dueAt: { type: 'string', format: 'date-time' }, status: { type: 'string', enum: ['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE'] } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/tasks/{id}': {
      parameters: [idParam()],
      patch: { tags: ['Committees'], summary: 'Update a task', security: [bearerAuth], description: 'A plain member may change ONLY status/notes on a task assigned to them; other fields require lead or manager rights.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
      delete: { tags: ['Committees'], summary: 'Delete a task', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden() } },
    },

    // ------------------------------------------------------------ Sessions
    '/events/{eventId}/sessions': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Sessions'], summary: 'List sessions', security: [bearerAuth], description: 'Ordered by orderIndex then start time. Managers see all; an assigned staff member needs event read scope.', responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
      post: { tags: ['Sessions'], summary: 'Create a session', security: [bearerAuth], description: 'Session times must fall within the parent event window (422 otherwise).', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title', 'startAt', 'endAt'], properties: { title: { type: 'string' }, description: { type: 'string' }, startAt: { type: 'string', format: 'date-time' }, endAt: { type: 'string', format: 'date-time' }, venue: { type: 'string' }, orderIndex: { type: 'integer', minimum: 0 } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.unprocessable() } },
    },
    '/events/{eventId}/sessions/{sessionId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('sessionId', 'Session id')],
      patch: { tags: ['Sessions'], summary: 'Update a session', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.unprocessable() } },
      delete: { tags: ['Sessions'], summary: 'Delete a session', security: [bearerAuth], description: 'Speakers linked to the session are unlinked, not deleted.', responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() } },
    },

    // ------------------------------------------------------------ Speakers
    '/events/{eventId}/speakers': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Speakers'], summary: 'List speakers', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
      post: { tags: ['Speakers'], summary: 'Add a speaker', security: [bearerAuth], description: 'Creates the speaker record and links it to the event (optionally to one of its sessions).', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, designation: { type: 'string' }, organization: { type: 'string' }, bio: { type: 'string' }, photoMediaId: { type: 'string', format: 'uuid' }, sessionId: { type: 'string', format: 'uuid' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.unprocessable() } },
    },
    '/events/{eventId}/speakers/{speakerId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('speakerId', 'Speaker id')],
      patch: { tags: ['Speakers'], summary: 'Update a speaker', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.unprocessable() } },
      delete: { tags: ['Speakers'], summary: 'Remove a speaker from the event', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.forbidden(), ...responses.notFound() } },
    },

    // --------------------------------------------------------------- Tours
    '/events/{eventId}/tour': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Tours'], summary: 'Get tour details', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      put: { tags: ['Tours'], summary: 'Create or replace tour details', security: [bearerAuth], description: 'Only for events in the Department Tour category (422 otherwise). Registration and payment are reused from the event modules.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['destination'], properties: { destination: { type: 'string' }, description: { type: 'string' }, consentRequired: { type: 'boolean' }, supervisorName: { type: 'string' }, supervisorContact: { type: 'string' } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.unprocessable() } },
    },
    '/events/{eventId}/tour/itinerary': {
      parameters: [idParam('eventId', 'Event id')],
      post: { tags: ['Tours'], summary: 'Add an itinerary item', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['activity'], properties: { activity: { type: 'string' }, location: { type: 'string' }, startAt: { type: 'string', format: 'date-time' }, orderIndex: { type: 'integer' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest() } },
    },
    '/events/{eventId}/tour/itinerary/{itemId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('itemId', 'Itinerary item id')],
      delete: { tags: ['Tours'], summary: 'Remove an itinerary item', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.notFound() } },
    },
    '/events/{eventId}/tour/groups': {
      parameters: [idParam('eventId', 'Event id')],
      post: { tags: ['Tours'], summary: 'Add a tour group / vehicle', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, capacity: { type: 'integer' }, vehicleInfo: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest() } },
    },
    '/events/{eventId}/tour/groups/{groupId}': {
      parameters: [idParam('eventId', 'Event id'), idParam('groupId', 'Tour group id')],
      delete: { tags: ['Tours'], summary: 'Remove a tour group', security: [bearerAuth], responses: { ...responses.noContent(), ...responses.notFound() } },
    },

    // -------------------------------------------------------- Notifications
    '/notifications': {
      get: { tags: ['Notifications'], summary: 'My notifications', security: [bearerAuth], parameters: [...pagination, { name: 'read', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } }, { name: 'type', in: 'query', schema: { type: 'string' } }], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
    },
    '/notifications/read-all': {
      post: { tags: ['Notifications'], summary: 'Mark all as read', security: [bearerAuth], responses: { ...responses.noContent() } },
    },
    '/notifications/push-tokens': {
      post: {
        tags: ['Notifications'], summary: 'Register an Expo push token', security: [bearerAuth],
        description: 'Upserts the Expo push token for the authenticated user. If the token belongs to another user it is reassigned to the caller; deviceId/appVersion are optional metadata.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token', 'platform'],
                properties: {
                  token: { type: 'string', example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' },
                  platform: { type: 'string', enum: ['ANDROID', 'IOS'] },
                  deviceId: { type: 'string' },
                  appVersion: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest() },
      },
      delete: {
        tags: ['Notifications'], summary: 'Unregister an Expo push token', security: [bearerAuth],
        description: 'Deletes the token only if it belongs to the caller. Another user\'s token is silently ignored (204).',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string' } },
              },
            },
          },
        },
        responses: { ...responses.noContent(), ...responses.badRequest() },
      },
    },
    '/notifications/{id}/read': {
      parameters: [idParam()],
      patch: { tags: ['Notifications'], summary: 'Mark one as read', security: [bearerAuth], description: 'Another user\'s notification returns 404.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/announcements': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Notifications'], summary: 'List announcements', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
      post: { tags: ['Notifications'], summary: 'Post an announcement', security: [bearerAuth], description: 'Requires event:update. Notifies confirmed registrants in-app after commit.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden() } },
    },

    '/events/{eventId}/email-deliveries': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Notifications'], summary: 'Email delivery status', security: [bearerAuth],
        description: 'Outbox delivery status for ticket/certificate emails. Recipient addresses are masked; message payloads are not returned. Requires report:read_assigned or event:update.',
        parameters: [...pagination],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
    },

    // ------------------------------------------------------------- Feedback
    '/events/{eventId}/feedback-form': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Feedback'], summary: 'Get the feedback form', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      put: { tags: ['Feedback'], summary: 'Configure the feedback form', security: [bearerAuth], description: 'Requires event:update. Blocked once submissions exist (409).', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['questions'], properties: { isEnabled: { type: 'boolean' }, questions: { type: 'array', items: { type: 'object' } } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.conflict(), ...responses.forbidden() } },
    },
    '/events/{eventId}/feedback': {
      parameters: [idParam('eventId', 'Event id')],
      post: { tags: ['Feedback'], summary: 'Submit feedback (confirmed participants)', security: [bearerAuth], description: 'One submission per registration. Requires feedback:submit_self.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['answers'], properties: { answers: { type: 'array', items: { type: 'object' } } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.badRequest(), ...responses.conflict(), ...responses.unprocessable() } },
    },
    '/events/{eventId}/feedback/summary': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Feedback'], summary: 'Feedback aggregate summary', security: [bearerAuth], description: 'Per-question aggregates only; no participant identities.', responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
    },

    // --------------------------------------------------------- Certificates
    '/events/{eventId}/certificate-config': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Certificates'], summary: 'Get certificate configuration', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
      put: { tags: ['Certificates'], summary: 'Configure certificates', security: [bearerAuth], description: 'Eligibility is event-configurable via minAttendancePercentage.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title'], properties: { enabled: { type: 'boolean' }, title: { type: 'string' }, bodyTemplate: { type: 'string' }, minAttendancePercentage: { type: 'integer', minimum: 0, maximum: 100 } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.forbidden() } },
    },
    '/events/{eventId}/certificates': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Certificates'], summary: 'List issued certificates', security: [bearerAuth], parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'REVOKED'] } }], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/events/{eventId}/certificates/eligible': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Certificates'], summary: 'List eligible participants', security: [bearerAuth],
        description: 'Confirmed registrations meeting the event certificate rules, with an alreadyIssued flag. Returns an empty page when certificates are disabled.',
        parameters: [...pagination],
        responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.forbidden(), ...responses.notFound() },
      },
    },
    '/events/{eventId}/certificates/bulk': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Certificates'], summary: 'Bulk-issue certificates', security: [bearerAuth],
        description: 'Issues certificates for every eligible participant without an ACTIVE certificate. Idempotent: already-issued participants are skipped. Requires certificate:issue.',
        responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/registrations/{id}/certificate': {
      parameters: [idParam()],
      get: { tags: ['Certificates'], summary: 'Get a registration\'s certificate', security: [bearerAuth], description: 'Owner or staff in scope. Another participant\'s record returns 404.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
      post: { tags: ['Certificates'], summary: 'Issue a certificate', security: [bearerAuth], description: 'Requires certificate:issue. Subject to event eligibility rules. One ACTIVE certificate per registration.', responses: { ...responses.created({ type: 'object' }), ...responses.conflict(), ...responses.forbidden(), ...responses.notFound(), ...responses.unprocessable() } },
    },
    '/certificates/verify/{code}': {
      parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' }, description: 'Opaque verification code' }],
      get: { tags: ['Certificates'], summary: 'Public certificate verification', security: [], description: 'Minimal disclosure: validity, recipient, event, date. No PII beyond the recipient name.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/certificates/{id}/download': {
      parameters: [idParam()],
      get: { tags: ['Certificates'], summary: 'Download certificate PDF', security: [bearerAuth], responses: { 200: { description: 'PDF file', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } }, ...responses.notFound() } },
    },
    '/certificates/{id}/revoke': {
      parameters: [idParam()],
      post: { tags: ['Certificates'], summary: 'Revoke a certificate', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.conflict(), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/certificates/{id}/reissue': {
      parameters: [idParam()],
      post: { tags: ['Certificates'], summary: 'Reissue a certificate', security: [bearerAuth], description: 'Revokes the active certificate and issues a replacement, preserving the chain.', responses: { ...responses.created({ type: 'object' }), ...responses.conflict(), ...responses.forbidden(), ...responses.notFound() } },
    },

    // -------------------------------------------------------------- Venues
    '/venues': {
      get: {
        tags: ['Venues'], summary: 'List venues', security: [bearerAuth],
        description:
          'The bookable room catalogue. Readable by any authenticated user (both clients need the venue picker). Each row carries a derived `booked` flag and the nearest `nextBooking`.',
        parameters: [...pagination,
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'departmentId', in: 'query', schema: { type: 'string', format: 'uuid' }, description: 'Includes that department\'s rooms and all university-wide rooms' },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } },
          { name: 'availableFrom', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'availableTo', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'With availableFrom, excludes rooms with an approved booking overlapping the window' }],
        responses: { ...responses.ok({ $ref: '#/components/schemas/Venue' }, { array: true }), ...responses.unauthorized() },
      },
      post: {
        tags: ['Venues'], summary: 'Create a venue (Super Admin)', security: [bearerAuth],
        description: 'Adds a room manually to the catalogue so it appears in event creation.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, location: { type: 'string' }, capacity: { type: 'integer' }, description: { type: 'string' }, departmentId: { type: 'string', format: 'uuid', nullable: true }, status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] } } } } } },
        responses: { ...responses.created({ $ref: '#/components/schemas/Venue' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() },
      },
    },
    '/venues/availability': {
      get: {
        tags: ['Venues'], summary: 'Check a venue\'s availability', security: [bearerAuth],
        description: 'Returns whether the room is free for [from, to) and, if not, the conflicting approved booking.',
        parameters: [
          { name: 'venueId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'from', in: 'query', required: true, schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', required: true, schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.notFound() },
      },
    },
    '/venues/{id}': {
      parameters: [idParam()],
      get: { tags: ['Venues'], summary: 'Venue detail', security: [bearerAuth], responses: { ...responses.ok({ $ref: '#/components/schemas/Venue' }), ...responses.notFound() } },
      patch: {
        tags: ['Venues'], summary: 'Update a venue (Super Admin)', security: [bearerAuth],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Venue' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
      delete: {
        tags: ['Venues'], summary: 'Deactivate a venue (Super Admin)', security: [bearerAuth],
        description: 'Soft-deactivates the room. Blocked (409) while it has upcoming approved bookings.',
        responses: { ...responses.ok({ $ref: '#/components/schemas/Venue' }), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/venues/{id}/schedule': {
      parameters: [idParam()],
      get: {
        tags: ['Venues'], summary: 'Venue booking schedule', security: [bearerAuth],
        description: 'The venue plus its APPROVED bookings that touch [from, to] (default: from now on). Callers who can create events also get `bookedBy: { name, department }` on each booking.',
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() },
      },
    },
    '/events/{eventId}/allocations': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Venues'], summary: 'List an event\'s venue requests', security: [bearerAuth],
        responses: { ...responses.ok({ $ref: '#/components/schemas/VenueAllocation' }, { array: true }), ...responses.notFound() },
      },
      post: {
        tags: ['Venues'], summary: 'Request a venue for an event (Head of Department)', security: [bearerAuth],
        description:
          'Only a department administrator (Head of Department, `venue:request` on the event\'s department) may request. Creates a PENDING request that a Super Admin reviews. Overlapping approved bookings are rejected (409).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['venueId'], properties: { venueId: { type: 'string', format: 'uuid' }, startAt: { type: 'string', format: 'date-time' }, endAt: { type: 'string', format: 'date-time' }, purpose: { type: 'string' } } } } } },
        responses: { ...responses.created({ $ref: '#/components/schemas/VenueAllocation' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/venue-allocations': {
      get: {
        tags: ['Venues'], summary: 'List venue requests', security: [bearerAuth],
        description: 'Super Admin sees all; a department admin sees only their department\'s requests.',
        parameters: [...pagination,
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] } },
          { name: 'venueId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'eventId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'departmentId', in: 'query', schema: { type: 'string', format: 'uuid' } }],
        responses: { ...responses.ok({ $ref: '#/components/schemas/VenueAllocation' }, { array: true }), ...responses.forbidden() },
      },
    },
    '/venue-allocations/{allocationId}/approve': {
      parameters: [idParam('allocationId', 'Allocation id')],
      post: {
        tags: ['Venues'], summary: 'Approve a venue request (Super Admin)', security: [bearerAuth],
        description: 'Approving makes the room "booked" and sets it as the event\'s venue. Conflicts return 409.',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/VenueAllocation' }), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/venue-allocations/{allocationId}/reject': {
      parameters: [idParam('allocationId', 'Allocation id')],
      post: {
        tags: ['Venues'], summary: 'Reject a venue request (Super Admin)', security: [bearerAuth],
        description: 'Rejecting requires a note explaining the decision.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['note'], properties: { note: { type: 'string', minLength: 3 } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/VenueAllocation' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },
    '/venue-allocations/{allocationId}/cancel': {
      parameters: [idParam('allocationId', 'Allocation id')],
      post: {
        tags: ['Venues'], summary: 'Cancel a venue request', security: [bearerAuth],
        description: 'The requesting department\'s Head of Department or a Super Admin may cancel. Cancelling an approved booking frees the room.',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/VenueAllocation' }), ...responses.forbidden(), ...responses.notFound(), ...responses.conflict() },
      },
    },

    // -------------------------------------------------------------- Reports
    '/reports/departments/{departmentId}/summary': {
      parameters: [idParam('departmentId', 'Department id')],
      get: { tags: ['Reports'], summary: 'Department roll-up', security: [bearerAuth], description: 'Requires report:read_dept in scope; out-of-scope departments return 404.', responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/reports/institution/summary': {
      get: { tags: ['Reports'], summary: 'Institution-wide roll-up', security: [bearerAuth], description: 'Requires report:read_any (Super Admin by default).', responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden() } },
    },

    // ------------------------------------------------------------ Dashboard
    '/dashboard': {
      get: { tags: ['Dashboard'], summary: 'Role-aware dashboard overview', security: [bearerAuth], description: 'Institution (Super Admin), department (Dept Admin) or assigned-event scope. Never widens visibility.', responses: { ...responses.ok({ type: 'object' }), ...responses.unauthorized() } },
    },
    '/dashboard/departments/{departmentId}': {
      parameters: [idParam('departmentId', 'Department id')],
      get: { tags: ['Dashboard'], summary: 'Department dashboard', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/dashboard/institution': {
      get: { tags: ['Dashboard'], summary: 'Institution dashboard', security: [bearerAuth], description: 'Requires report:read_any.', responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden() } },
    },
    '/events/{eventId}/reports/summary': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Registration counts by status', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/registrations': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Registration summary (alias of /summary)', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/payments': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Payment and verification summary', security: [bearerAuth], description: 'verifiedAmount is null unless the caller may read event payments.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/attendance': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Attendance summary', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/committees': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Committee task summary', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/participants': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Reports'], summary: 'Participant list', security: [bearerAuth], description: 'Approved fields only: studentName, studentId, status, paymentStatus, registeredAt.', parameters: [...pagination, { name: 'status', in: 'query', schema: { type: 'string' } }], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
    },
    '/events/{eventId}/reports/participants.csv': {
      parameters: [idParam('eventId', 'Event id')],
      get: {
        tags: ['Reports'], summary: 'Export participants as CSV', security: [bearerAuth],
        description: 'Requires report:export. Every cell is neutralised against spreadsheet formula injection. `X-Export-Truncated` reports whether the 10 000-row cap was hit.',
        parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }],
        responses: {
          200: { description: 'CSV file', content: { 'text/csv': { schema: { type: 'string' } } } },
          403: { description: 'Not permitted', content: { 'application/json': { schema: errorSchema } } },
        },
      },
    },

    '/events/{eventId}/reports/summary.pdf': reportPdf('Event summary as PDF', 'Requires report:export on the event or its department.'),
    '/events/{eventId}/reports/attendance.pdf': reportPdf('Attendance report as PDF', 'Requires report:export. Every expected participant, present or absent, with check-in date, time, method and who checked them in.'),
    '/events/{eventId}/reports/participants.pdf': reportPdf('Participants report as PDF', 'Requires report:export or registration:export.'),
    '/events/{eventId}/reports/payments.pdf': reportPdf('Payments report as PDF', 'Requires payment:read_assigned. Includes amounts and transaction ids.'),

    // ---------------------------------------------------------------- Media
    '/media/uploads': {
      post: {
        tags: ['Media'], summary: 'Upload a file', security: [bearerAuth],
        description: 'multipart/form-data. JPEG/PNG/WebP/PDF, max 5 MB. Stored privately; the response contains no public URL.',
        requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file', 'purpose'], properties: { file: { type: 'string', format: 'binary' }, purpose: { type: 'string', enum: ['EVENT_COVER', 'PAYMENT_PROOF', 'REGISTRATION_DOCUMENT', 'SPEAKER_PHOTO', 'OTHER'] } } } } } },
        responses: { ...responses.created({ type: 'object' }), ...responses.badRequest() },
      },
    },
    '/media/{id}': {
      parameters: [idParam()],
      get: { tags: ['Media'], summary: 'Own media metadata', security: [bearerAuth], description: 'Owner only. Metadata only — never a public URL.', responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.notFound() } },
    },
    '/media/{id}/content': {
      parameters: [idParam()],
      get: {
        tags: ['Media'], summary: 'Read media file content', security: [bearerAuth],
        description: 'Owner can read their own media; EVENT_COVER images are readable by authenticated users for preview. Returns bytes directly, never a public URL.',
        responses: {
          200: { description: 'File content', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          ...responses.forbidden(),
          ...responses.notFound(),
        },
      },
    },
  },
};

export default openapiSpec;
