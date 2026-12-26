-- Tenant isolation: requests for an agent run as the signage_tenant role, which row-level
-- security limits to rows whose agent_id matches the app.agent_id setting of the transaction.
-- Only sign-in, token and pairing lookups, the jobs and the platform admin run as the owner role.
-- Links between tables also carry agent_id, so a row can never point at another agent's row.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'signage_tenant') THEN
    CREATE ROLE signage_tenant NOLOGIN;
  END IF;
  EXECUTE format('GRANT signage_tenant TO %I', current_user);
END $$;

CREATE FUNCTION current_agent_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.agent_id', true), '')::uuid $$;

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name text NOT NULL,
  city text NOT NULL,
  owner_name text NOT NULL,
  email text UNIQUE,
  phone text UNIQUE,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  sync_interval_sec int NOT NULL DEFAULT 60 CHECK (sync_interval_sec BETWEEN 30 AND 3600),
  default_muted boolean NOT NULL DEFAULT true,
  storage_limit_bytes bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

-- Areas, screens and videos are marked deleted, not removed: proof-of-play records
-- must still say what played where after the agent tidies up.
CREATE TABLE areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (id, agent_id)
);
CREATE INDEX areas_agent ON areas (agent_id);

CREATE TABLE videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id),
  title text NOT NULL,
  advertiser_name text NOT NULL DEFAULT '',
  run_from date,                        -- both days are included; null means no limit
  run_until date,
  storage_key text NOT NULL UNIQUE,
  thumb_key text,
  size_bytes bigint NOT NULL,
  duration_sec double precision,
  width int,                            -- as shown on screen, after any rotation
  height int,
  codec text,
  sha256 text,
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'checking', 'ready', 'rejected', 'disabled')),
  reject_reason text,
  upload_id text,                       -- R2 multipart upload, null once finished
  uploaded_at timestamptz,
  check_started_at timestamptz,
  check_attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  files_deleted_at timestamptz,
  UNIQUE (id, agent_id),
  CHECK (run_until >= run_from)
);
CREATE INDEX videos_agent ON videos (agent_id);
CREATE INDEX videos_unfinished ON videos (created_at) WHERE status IN ('uploading', 'checking');

CREATE TABLE screens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id),
  area_id uuid NOT NULL,
  name text NOT NULL,
  location_note text NOT NULL DEFAULT '',
  orientation text NOT NULL DEFAULT 'landscape' CHECK (orientation IN ('landscape', 'portrait')),
  muted boolean NOT NULL DEFAULT true,
  pairing_code text UNIQUE,             -- cleared when used, so it works once
  pairing_code_expires_at timestamptz,
  device_token_hash text UNIQUE,        -- only the hash is stored
  paired_at timestamptz,
  playlist_version int NOT NULL DEFAULT 1,
  last_seen_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  now_playing_video_id uuid,
  app_version text,
  free_storage_bytes bigint,
  device_info jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (id, agent_id),
  FOREIGN KEY (area_id, agent_id) REFERENCES areas (id, agent_id),
  FOREIGN KEY (now_playing_video_id, agent_id) REFERENCES videos (id, agent_id)
);
CREATE INDEX screens_agent ON screens (agent_id);
CREATE INDEX screens_area ON screens (area_id);

CREATE TABLE screen_videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL,
  screen_id uuid NOT NULL,
  video_id uuid NOT NULL,
  position int NOT NULL,
  UNIQUE (screen_id, video_id),
  UNIQUE (screen_id, position),
  FOREIGN KEY (screen_id, agent_id) REFERENCES screens (id, agent_id),
  FOREIGN KEY (video_id, agent_id) REFERENCES videos (id, agent_id)
);
CREATE INDEX screen_videos_video ON screen_videos (video_id);

-- Proof of play. A screen cannot start the same video twice at the same moment, so a batch
-- the player sends again after a lost answer is not counted twice.
CREATE TABLE plays (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent_id uuid NOT NULL,
  screen_id uuid NOT NULL,
  video_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  duration_sec double precision NOT NULL CHECK (duration_sec >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (screen_id, video_id, started_at),
  FOREIGN KEY (screen_id, agent_id) REFERENCES screens (id, agent_id),
  FOREIGN KEY (video_id, agent_id) REFERENCES videos (id, agent_id)
);
CREATE INDEX plays_agent ON plays (agent_id, started_at);

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);

-- Only hashes of session and reset tokens are stored.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  agent_id uuid REFERENCES agents(id) ON DELETE CASCADE,
  admin_id uuid REFERENCES platform_admins(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (num_nonnulls(agent_id, admin_id) = 1)
);
CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  window_end timestamptz NOT NULL,
  hits int NOT NULL
);
-- The last day whose starting and ending ads were announced to the screens (see runDates.ts).
CREATE TABLE run_date_state (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  day date NOT NULL
);

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE screens ENABLE ROW LEVEL SECURITY;
ALTER TABLE videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE screen_videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE plays ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_date_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant ON agents TO signage_tenant USING (id = current_agent_id());
CREATE POLICY tenant ON areas TO signage_tenant USING (agent_id = current_agent_id());
CREATE POLICY tenant ON screens TO signage_tenant USING (agent_id = current_agent_id());
CREATE POLICY tenant ON videos TO signage_tenant USING (agent_id = current_agent_id());
CREATE POLICY tenant ON screen_videos TO signage_tenant USING (agent_id = current_agent_id());
CREATE POLICY tenant ON plays TO signage_tenant USING (agent_id = current_agent_id());

GRANT USAGE ON SCHEMA public TO signage_tenant;
GRANT SELECT ON agents TO signage_tenant;
-- Not status or storage_limit_bytes: those belong to the platform admin.
GRANT UPDATE (business_name, city, owner_name, sync_interval_sec, default_muted) ON agents TO signage_tenant;
GRANT SELECT, INSERT, UPDATE ON areas, screens, videos TO signage_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON screen_videos TO signage_tenant;
GRANT SELECT, INSERT ON plays TO signage_tenant; -- proof: written once, never changed
