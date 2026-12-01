-- Constraints Prisma's schema DSL cannot express.
-- Appended to the END of the initial migration (tables already exist).
-- Extensions live in prisma/sql/init_extensions.sql (prepended).
-- See docs/ERD.md §7 and §13.

-- Duplicate-active-registration prevention (ERD §7).
-- Only one non-terminal registration per (event, user).
CREATE UNIQUE INDEX IF NOT EXISTS registrations_active_unique
  ON registrations (event_id, user_id)
  WHERE status NOT IN ('CANCELLED', 'WITHDRAWN', 'REJECTED');

-- One GLOBAL role grant per (user, role); department-scoped grants are
-- distinguished by a non-null department_id (ERD §13).
CREATE UNIQUE INDEX IF NOT EXISTS user_roles_global_unique
  ON user_roles (user_id, role_id)
  WHERE department_id IS NULL;

-- Event window integrity (ERD §2.2 "Checks").
ALTER TABLE events
  ADD CONSTRAINT events_time_order_check CHECK (end_at > start_at),
  ADD CONSTRAINT events_registration_close_before_start_check
    CHECK (registration_close_at <= start_at),
  ADD CONSTRAINT events_registration_window_check
    CHECK (registration_open_at < registration_close_at),
  ADD CONSTRAINT events_capacity_non_negative_check CHECK (capacity >= 0),
  ADD CONSTRAINT events_registered_count_non_negative_check CHECK (registered_count >= 0);

-- Session time integrity (ERD §2.2).
ALTER TABLE event_sessions
  ADD CONSTRAINT event_sessions_time_order_check CHECK (end_at > start_at);

-- Money non-negative / positive (ERD §2.4).
ALTER TABLE event_payment_configs
  ADD CONSTRAINT event_payment_configs_fee_non_negative_check CHECK (fee_amount >= 0);
ALTER TABLE payment_submissions
  ADD CONSTRAINT payment_submissions_amount_positive_check CHECK (amount > 0);
ALTER TABLE refunds
  ADD CONSTRAINT refunds_amount_positive_check CHECK (amount > 0);

-- Media byte size positive (ERD §2.6).
ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_bytes_positive_check CHECK (bytes > 0);

-- One ACTIVE ticket per registration (STATE-TRANSITIONS §4.2 T-4). A revoked
-- ticket may coexist with the replacement active ticket for a reissue chain.
CREATE UNIQUE INDEX IF NOT EXISTS tickets_active_unique
  ON tickets (registration_id)
  WHERE status = 'ACTIVE';

-- Duplicate-payment-reference prevention.
--
-- Decision D-A (dedup scope) was open. The distinguishing fact: a real MFS/bank
-- reference identifies exactly ONE transaction, so the same reference can never
-- legitimately appear on two submissions — regardless of event or participant.
-- The strict, fraud-safe reading is therefore GLOBAL per (method, reference).
--
-- Rejected submissions are excluded so a genuinely-rejected reference can be
-- corrected and resubmitted (preserving the audit trail of the rejection).
CREATE UNIQUE INDEX IF NOT EXISTS payment_reference_unique
  ON payment_submissions (method, reference_normalized)
  WHERE status NOT IN ('REJECTED');
