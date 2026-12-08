-- Platform fee per order (set in Admin -> Settings -> Platform fee). Existing orders had none.
ALTER TABLE "orders" ADD COLUMN "platformFeePaise" DECIMAL(14,0) NOT NULL DEFAULT 0;
