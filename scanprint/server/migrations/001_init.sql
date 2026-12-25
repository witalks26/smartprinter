-- Tenant isolation: requests for a shop run as the scanprint_tenant role, which row-level
-- security limits to rows whose shop_id matches the app.shop_id setting of the transaction.
-- Only sign-in, slug and token lookups, the jobs and the platform admin run as the owner role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scanprint_tenant') THEN
    CREATE ROLE scanprint_tenant NOLOGIN;
  END IF;
  EXECUTE format('GRANT scanprint_tenant TO %I', current_user);
END $$;

CREATE FUNCTION current_shop_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.shop_id', true), '')::uuid $$;

CREATE TABLE shops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  previous_slug text UNIQUE,            -- keeps already printed posters working after the one slug change
  name text NOT NULL,
  area text NOT NULL,
  city text NOT NULL,
  owner_name text NOT NULL,
  email text UNIQUE,
  phone text UNIQUE,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  suspended_at timestamptz,             -- separate from status, so a restored shop is paused or open as before
  retention_hours int NOT NULL DEFAULT 24 CHECK (retention_hours IN (1, 24, 72)),
  paper_sizes_enabled text[] NOT NULL DEFAULT '{A4,A3,Letter,Legal}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  order_number text,                    -- given when the customer finishes sending
  order_date date,
  customer_name text NOT NULL,
  note text,
  copies int NOT NULL CHECK (copies BETWEEN 1 AND 99),
  colour text NOT NULL CHECK (colour IN ('bw', 'colour')),
  sides text NOT NULL CHECK (sides IN ('single', 'double')),
  paper_size text NOT NULL,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'approved', 'printing', 'done', 'rejected')),
  reject_reason text,
  status_token text NOT NULL UNIQUE,
  file_count int NOT NULL DEFAULT 0,    -- file_count, total_pages and pages_unknown outlive the files
  total_pages int NOT NULL DEFAULT 0,
  pages_unknown boolean NOT NULL DEFAULT false,
  order_source text NOT NULL DEFAULT 'web' CHECK (order_source IN ('web', 'whatsapp')),
  submitted_at timestamptz,             -- null while the customer is still uploading; hidden from the shop
  finished_at timestamptz,              -- when it became done or rejected
  files_deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, shop_id),
  UNIQUE (shop_id, order_date, order_number)
);
CREATE INDEX orders_list ON orders (shop_id, status, submitted_at DESC) WHERE submitted_at IS NOT NULL;
CREATE INDEX orders_cleanup ON orders (updated_at) WHERE files_deleted_at IS NULL;

CREATE TABLE order_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  order_id uuid NOT NULL,
  position int NOT NULL,
  original_name text NOT NULL,
  extension text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  page_count int,
  scan_status text NOT NULL DEFAULT 'checking' CHECK (scan_status IN ('checking', 'clean', 'failed')),
  fail_reason text CHECK (fail_reason IN ('wrong_type', 'virus', 'damaged', 'size')),
  uploaded_at timestamptz,
  check_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, shop_id) REFERENCES orders (id, shop_id) ON DELETE CASCADE
);
CREATE INDEX order_files_order ON order_files (order_id);
CREATE INDEX order_files_checking ON order_files (uploaded_at) WHERE scan_status = 'checking';

CREATE TABLE order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shop_id uuid NOT NULL,
  order_id uuid NOT NULL,
  from_status text,
  to_status text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, shop_id) REFERENCES orders (id, shop_id) ON DELETE CASCADE
);
CREATE INDEX order_events_order ON order_events (order_id, id);

CREATE TABLE daily_counters (
  shop_id uuid NOT NULL REFERENCES shops(id),
  date date NOT NULL,
  last_number int NOT NULL,
  PRIMARY KEY (shop_id, date)
);

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);

-- Only hashes of session and reset tokens are stored.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  shop_id uuid REFERENCES shops(id) ON DELETE CASCADE,
  admin_id uuid REFERENCES platform_admins(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (num_nonnulls(shop_id, admin_id) = 1)
);
CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  window_end timestamptz NOT NULL,
  hits int NOT NULL
);

ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant ON shops TO scanprint_tenant USING (id = current_shop_id());
CREATE POLICY tenant ON orders TO scanprint_tenant USING (shop_id = current_shop_id());
CREATE POLICY tenant ON order_files TO scanprint_tenant USING (shop_id = current_shop_id());
CREATE POLICY tenant ON order_events TO scanprint_tenant USING (shop_id = current_shop_id());
CREATE POLICY tenant ON daily_counters TO scanprint_tenant USING (shop_id = current_shop_id());

GRANT USAGE ON SCHEMA public TO scanprint_tenant;
GRANT SELECT, UPDATE ON shops TO scanprint_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON orders, order_files TO scanprint_tenant;
GRANT SELECT, INSERT ON order_events TO scanprint_tenant;
GRANT SELECT, INSERT, UPDATE ON daily_counters TO scanprint_tenant;
