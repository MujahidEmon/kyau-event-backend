-- ORGANIZER is a legacy department-scoped role (ROLE_DEFINITIONS.ORGANIZER),
-- not an event-scoped one. Align the seeded row with runtime authorization.
UPDATE "roles"
SET "scope_type" = 'DEPARTMENT'
WHERE "name" = 'ORGANIZER' AND "scope_type" <> 'DEPARTMENT';
