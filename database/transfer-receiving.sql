-- Apply after locations.sql and before deploying the matching application. Safe to repeat.
BEGIN;

-- Existing transfers already added the destination stock, so the safe default is 'received'.
-- The application sets 'in_transit' explicitly for new transfers.
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'received'
  CHECK (status IN ('in_transit', 'received'));
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS received_by BIGINT REFERENCES erp_users(id) ON DELETE RESTRICT;

-- received_by stays empty for immediate transfers because the receiving user is unknown.
UPDATE stock_transfers SET received_at = created_at WHERE status = 'received' AND received_at IS NULL;

COMMIT;
