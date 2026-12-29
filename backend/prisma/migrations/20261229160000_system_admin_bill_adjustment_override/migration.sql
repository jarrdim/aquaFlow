SET search_path TO aquaflow, public;

-- A CHECK constraint cannot determine whether an approver has SYSTEM_ADMIN.
-- The bill adjustment decision endpoints enforce maker-checker for all other
-- roles and record System Administrator self-decisions in billing_events.
ALTER TABLE billing_adjustments
  DROP CONSTRAINT IF EXISTS ck_billing_adjustment_maker_checker;
