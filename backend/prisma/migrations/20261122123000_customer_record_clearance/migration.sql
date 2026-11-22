CREATE TABLE "aquaflow"."customer_record_clearances" (
  "clearance_id" BIGSERIAL PRIMARY KEY,
  "customer_number" TEXT NOT NULL,
  "account_numbers" TEXT[] NOT NULL,
  "reason" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "cleared_by" BIGINT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_record_clearances_cleared_by_fkey"
    FOREIGN KEY ("cleared_by") REFERENCES "aquaflow"."users"("user_id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "customer_record_clearances_customer_number_created_at_idx"
  ON "aquaflow"."customer_record_clearances" ("customer_number", "created_at" DESC);

CREATE INDEX "customer_record_clearances_cleared_by_created_at_idx"
  ON "aquaflow"."customer_record_clearances" ("cleared_by", "created_at" DESC);
