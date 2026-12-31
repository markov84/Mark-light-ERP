BEGIN;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0);

ALTER TABLE products
  ALTER COLUMN color_temperature TYPE TEXT USING color_temperature::text;

COMMIT;
