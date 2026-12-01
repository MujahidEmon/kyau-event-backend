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
        enum: ['UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'REFUNDED'],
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
      token: { type: 'string', description: 'Opaque 256-bit token. Returned to the owner only; contains no personal data.' },
      qrPayload: { type: 'string', description: 'Identical to token — the value to encode in the QR.' },
    },
  },
};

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
    { name: 'Reports' }, { name: 'Media' }, { name: 'System' },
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
    '/auth/password/forgot': {
      post: { tags: ['Auth'], summary: 'Password reset request (unavailable)', security: [], responses: { ...responses.unavailable(), ...responses.tooMany() } },
    },
    '/auth/password/reset': {
      post: { tags: ['Auth'], summary: 'Password reset (unavailable)', security: [], responses: { ...responses.unavailable() } },
    },

    // --------------------------------------------------------------- Users
    '/users/me': {
      get: { tags: ['Users'], summary: 'Own profile', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }), ...responses.unauthorized() } },
      patch: {
        tags: ['Users'], summary: 'Update own profile', security: [bearerAuth],
        description: 'Allow-list: fullName, phone. Protected fields (status, roles, passwordHash) are rejected with 400.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { fullName: { type: 'string' }, phone: { type: 'string' } } } } } },
        responses: { ...responses.ok({ type: 'object' }), ...responses.badRequest(), ...responses.unauthorized() },
      },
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
                ? 'Super Admin only until decision D-5 names an approver role.'
                : action === 'cancel'
                  ? 'Cancelling revokes all issued tickets, cancels active registrations and notifies participants.'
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
    '/events/{id}/registration-window': {
      parameters: [idParam()],
      patch: {
        tags: ['Events'], summary: 'Change the registration window', security: [bearerAuth],
        description: 'Only while PUBLISHED; must keep open < close ≤ startAt.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['registrationCloseAt'], properties: { registrationOpenAt: { type: 'string', format: 'date-time' }, registrationCloseAt: { type: 'string', format: 'date-time' } } } } } },
        responses: { ...responses.ok({ $ref: '#/components/schemas/Event' }), ...responses.conflict(), ...responses.unprocessable() },
      },
    },

    // ------------------------------------------------------- Registrations
    '/events/{eventId}/registrations': {
      parameters: [idParam('eventId', 'Event id')],
      post: {
        tags: ['Registrations'], summary: 'Register (self)', security: [bearerAuth],
        description: 'The participant is derived from the token — a userId in the body is rejected. Capacity and duplicates are enforced transactionally.',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { answers: { type: 'array', items: { type: 'object', properties: { formFieldId: { type: 'string', format: 'uuid' }, value: { type: 'string' }, valueJson: {} } } }, documentMediaIds: { type: 'array', items: { type: 'string', format: 'uuid' } } } } } } },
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
    '/registrations/{id}/cancel': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Cancel own registration', security: [bearerAuth], description: 'Allowed before the event starts; revokes the ticket and releases capacity.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string' } } } } } }, responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.conflict(), ...responses.unprocessable() } },
    },
    '/registrations/{id}/approve': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Approve a registration', security: [bearerAuth], description: 'Cascades to CONFIRMED (and issues a ticket) only if payment is satisfied.', responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/registrations/{id}/reject': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Reject a registration', security: [bearerAuth], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 3 } } } } } }, responses: { ...responses.ok({ $ref: '#/components/schemas/Registration' }), ...responses.badRequest(), ...responses.forbidden(), ...responses.conflict() } },
    },
    '/registrations/{id}/waitlist': {
      parameters: [idParam()],
      post: { tags: ['Registrations'], summary: 'Waitlist (unavailable)', security: [bearerAuth], description: 'Not enabled — decision D-B pending.', responses: { ...responses.unavailable() } },
    },

    // ------------------------------------------------------------- Tickets
    '/registrations/{id}/ticket': {
      parameters: [idParam()],
      get: {
        tags: ['Tickets'], summary: 'View own ticket', security: [bearerAuth],
        description: 'Returns the opaque 256-bit token to its owner. Refreshes the active token on each call, so a previous screenshot stops working. 409 unless the registration is CONFIRMED.',
        responses: { ...responses.ok({ $ref: '#/components/schemas/Ticket' }), ...responses.notFound(), ...responses.conflict() },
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
      post: { tags: ['Payments'], summary: 'Verify a payment (assigned verifier)', security: [bearerAuth], description: 'Confirming the registration requires BOTH approval and verified payment.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string' } } } } } }, responses: { ...responses.ok({ type: 'object' }), ...responses.forbidden(), ...responses.conflict(), ...responses.unprocessable() } },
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
    '/registrations/{id}/refunds': {
      parameters: [idParam()],
      post: { tags: ['Payments'], summary: 'Record a refund', security: [bearerAuth], description: 'Record only — money is returned outside the platform. Super Admin by default (D-10).', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['amount', 'reason'], properties: { amount: { type: 'number', exclusiveMinimum: 0 }, reason: { type: 'string' }, status: { type: 'string', enum: ['RECORDED', 'PROCESSED'] } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden(), ...responses.conflict() } },
      get: { tags: ['Payments'], summary: 'List refunds', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }) } },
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

    // ---------------------------------------------------------------- Tours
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
    '/notifications/{id}/read': {
      parameters: [idParam()],
      patch: { tags: ['Notifications'], summary: 'Mark one as read', security: [bearerAuth], description: 'Another user\'s notification returns 404.', responses: { ...responses.ok({ type: 'object' }), ...responses.notFound() } },
    },
    '/events/{eventId}/announcements': {
      parameters: [idParam('eventId', 'Event id')],
      get: { tags: ['Notifications'], summary: 'List announcements', security: [bearerAuth], responses: { ...responses.ok({ type: 'object' }, { array: true }), ...responses.notFound() } },
      post: { tags: ['Notifications'], summary: 'Post an announcement', security: [bearerAuth], description: 'Requires event:update. Notifies confirmed registrants in-app after commit.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } } } } }, responses: { ...responses.created({ type: 'object' }), ...responses.forbidden() } },
    },

    // -------------------------------------------------------------- Reports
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
  },
};

export default openapiSpec;
