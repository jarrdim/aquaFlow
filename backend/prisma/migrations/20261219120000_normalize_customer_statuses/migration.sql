-- Legacy imports could preserve mixed-case or padded customer statuses. The
-- customer directory treats these values as canonical uppercase statuses.
UPDATE aquaflow.customers
SET status = UPPER(BTRIM(status)),
    updated_at = CURRENT_TIMESTAMP
WHERE UPPER(BTRIM(status)) IN ('ACTIVE', 'INACTIVE', 'SUSPENDED', 'CLOSED')
  AND status IS DISTINCT FROM UPPER(BTRIM(status));
