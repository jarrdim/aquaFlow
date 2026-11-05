-- Customer-level communication preference. Existing customers continue to
-- receive SMS until staff explicitly records an opt-out on their profile.
ALTER TABLE aquaflow.customers
  ADD COLUMN IF NOT EXISTS sms_opt_out BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN aquaflow.customers.sms_opt_out IS
  'When true, no customer-linked SMS may be queued or delivered.';
