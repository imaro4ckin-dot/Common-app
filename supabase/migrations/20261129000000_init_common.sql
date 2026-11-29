-- Common: Initial PostgreSQL 17 schema for Supabase
-- Follows Supabase Postgres best practices: bigint identity PKs, jsonb, booleans,
-- CHECK constraints, full FK index coverage, partial unique indexes, and RLS enabled.

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  auth0_sub TEXT,
  calendar_token TEXT,
  name TEXT NOT NULL,
  since TEXT NOT NULL,
  new_here BOOLEAN NOT NULL DEFAULT TRUE,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  country TEXT NOT NULL DEFAULT 'Germany',
  city TEXT NOT NULL DEFAULT 'Heidelberg',
  area TEXT NOT NULL DEFAULT 'Bergheim',
  home_lat DOUBLE PRECISION NOT NULL DEFAULT 49.4055,
  home_lng DOUBLE PRECISION NOT NULL DEFAULT 8.6900,
  languages JSONB NOT NULL DEFAULT '["English"]'::jsonb,
  interests JSONB NOT NULL DEFAULT '[]'::jsonb,
  availability JSONB NOT NULL DEFAULT '[]'::jsonb,
  intro TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS public.groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cat TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  duration INTEGER NOT NULL CHECK (duration > 0),
  weekly BOOLEAN NOT NULL DEFAULT TRUE,
  "desc" TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL,
  area TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT 'Heidelberg',
  country TEXT NOT NULL DEFAULT 'Germany',
  currency TEXT NOT NULL DEFAULT 'EUR',
  timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
  spot TEXT NOT NULL DEFAULT '',
  tips TEXT NOT NULL DEFAULT '',
  icebreaker TEXT NOT NULL DEFAULT '',
  lang JSONB NOT NULL DEFAULT '["English"]'::jsonb,
  lang_level TEXT NOT NULL DEFAULT 'all',
  cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
  size INTEGER NOT NULL DEFAULT 6 CHECK (size >= 3 AND size <= 20),
  host TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  co_host TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  friends_only BOOLEAN NOT NULL DEFAULT FALSE,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  paused_until TEXT,
  invite_token TEXT,
  pinned_message_id BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.memberships (
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rsvp TEXT,
  joined_at BIGINT NOT NULL,
  arrived_at BIGINT,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.session_attendance (
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  session_date TEXT NOT NULL,
  rsvp TEXT,
  arrived_at BIGINT,
  arrival_note TEXT NOT NULL DEFAULT '',
  welcome_buddy BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (group_id, user_id, session_date)
);

CREATE TABLE IF NOT EXISTS public.messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  sys BOOLEAN NOT NULL DEFAULT FALSE,
  text TEXT,
  plan_what TEXT,
  plan_when TEXT,
  edited_at BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.message_reactions (
  message_id BIGINT NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS public.plan_participants (
  message_id BIGINT NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.friendships (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS public.waitlist (
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.meetup_ratings (
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  week_ts BIGINT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating IN (-1, 1)),
  PRIMARY KEY (group_id, user_id, week_ts)
);

CREATE TABLE IF NOT EXISTS public.wishlist (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  cat TEXT NOT NULL,
  area TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, cat, area)
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  group_id TEXT REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.blocked_users (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS public.reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('user', 'group')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  read_at BIGINT
);

-- Indexes (including complete foreign-key index coverage)
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_auth0_sub ON public.users (auth0_sub) WHERE auth0_sub IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_calendar_token ON public.users (calendar_token) WHERE calendar_token IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_invite_token ON public.groups (invite_token) WHERE invite_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_groups_host ON public.groups (host);
CREATE INDEX IF NOT EXISTS idx_groups_co_host ON public.groups (co_host) WHERE co_host IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_groups_country ON public.groups (country);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON public.memberships (user_id, group_id);
CREATE INDEX IF NOT EXISTS idx_attendance_group_session ON public.session_attendance (group_id, session_date);
CREATE INDEX IF NOT EXISTS idx_attendance_user ON public.session_attendance (user_id);
CREATE INDEX IF NOT EXISTS idx_messages_group_created ON public.messages (group_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_user ON public.messages (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reactions_user ON public.message_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_plan_participants_user ON public.plan_participants (user_id);
CREATE INDEX IF NOT EXISTS idx_friendships_friend ON public.friendships (friend_id);
CREATE INDEX IF NOT EXISTS idx_waitlist_user ON public.waitlist (user_id);
CREATE INDEX IF NOT EXISTS idx_meetup_ratings_user ON public.meetup_ratings (user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON public.notifications (user_id, read);
CREATE INDEX IF NOT EXISTS idx_notifications_group ON public.notifications (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked ON public.blocked_users (blocked_id);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON public.reports (reporter_id);
CREATE INDEX IF NOT EXISTS idx_dm_pair_created ON public.direct_messages (sender_id, recipient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dm_recipient_unread ON public.direct_messages (recipient_id, read_at);

-- Enable Row-Level Security on every table in public schema and revoke direct
-- anon/authenticated access so all reads & writes pass through the Auth0-verified Node API.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'users', 'groups', 'memberships', 'session_attendance', 'messages',
    'message_reactions', 'plan_participants', 'friendships', 'waitlist',
    'meetup_ratings', 'wishlist', 'notifications', 'blocked_users',
    'reports', 'direct_messages'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
    END IF;
  END LOOP;
END
$$;
