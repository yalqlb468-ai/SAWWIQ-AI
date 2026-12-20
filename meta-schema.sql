-- ============================================================
-- سَوِّق — مخطط جداول ربط Meta (كامل، للتركيب من الصفر)
-- شغّله في Supabase → SQL Editor مرة واحدة.
-- آمن للتشغيل أكثر من مرة، ومش بيمسح أي بيانات، ومش بيلمس orders.
-- لو الجداول موجودة بالفعل من نسخة أقدم، استخدم ملف الـmigration بدل هذا الملف:
--   migrations/2026-12-21_meta_oauth_hardening.sql
-- ============================================================

-- ---------- 1) الربط الفعلي (التوكن مشفّر AES-256-GCM) ----------
create table if not exists public.meta_connections (
  user_id uuid primary key,                  -- معرّف حساب سَوِّق (auth.users.id)
  fb_user_id text not null,
  fb_user_name text,
  token_ciphertext text not null,
  token_iv text not null,
  token_tag text not null,
  token_expires_at timestamptz,
  scopes text[] not null default '{}',
  accounts jsonb not null default '[]'::jsonb,
  status text not null default 'connected',  -- connected | needs_reconnect
  connected_at timestamptz not null default now(),
  last_refresh_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists meta_connections_fb_user_idx
  on public.meta_connections (fb_user_id);

-- ---------- 2) حالات OAuth (state) — تُستهلك مرة واحدة ----------
create table if not exists public.meta_oauth_states (
  state text primary key,
  user_id uuid not null,
  nonce_hash text,                           -- عمود قديم (اختياري) — التصميم الجديد مش بيستخدم كوكيز
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists meta_oauth_states_expires_idx
  on public.meta_oauth_states (expires_at);

-- ---------- 3) الربط المعلّق (بين الكولباك وإكمال الواجهة) ----------
create table if not exists public.meta_oauth_pending (
  ref text primary key,                      -- معرّف عشوائي 32 بايت، يُستهلك مرة واحدة
  user_id uuid not null,
  fb_user_id text,
  fb_user_name text,
  token_ciphertext text not null,
  token_iv text not null,
  token_tag text not null,
  token_expires_at timestamptz,
  scopes text[] not null default '{}',
  accounts jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists meta_oauth_pending_user_idx
  on public.meta_oauth_pending (user_id);
create index if not exists meta_oauth_pending_expires_idx
  on public.meta_oauth_pending (expires_at);

-- ---------- 4) طلبات حذف البيانات (كود تأكيد حقيقي) ----------
create table if not exists public.meta_deletion_requests (
  code text primary key,                     -- كود التأكيد اللي بنرجّعه لـMeta
  fb_user_id text not null,
  deleted_rows integer not null default 0,
  status text not null default 'completed',
  created_at timestamptz not null default now()
);

create index if not exists meta_deletion_requests_fb_user_idx
  on public.meta_deletion_requests (fb_user_id);

-- ---------- الحماية: مفيش وصول عام ----------
alter table public.meta_connections        enable row level security;
alter table public.meta_oauth_states       enable row level security;
alter table public.meta_oauth_pending      enable row level security;
alter table public.meta_deletion_requests  enable row level security;

revoke all on public.meta_connections       from anon, authenticated;
revoke all on public.meta_oauth_states      from anon, authenticated;
revoke all on public.meta_oauth_pending     from anon, authenticated;
revoke all on public.meta_deletion_requests from anon, authenticated;

grant all on public.meta_connections        to service_role;
grant all on public.meta_oauth_states       to service_role;
grant all on public.meta_oauth_pending      to service_role;
grant all on public.meta_deletion_requests  to service_role;

-- ---------- تنظيف اختياري للصفوف المنتهية (cron أو يدويًا) ----------
-- delete from public.meta_oauth_states  where expires_at < now() - interval '1 day';
-- delete from public.meta_oauth_pending where expires_at < now() - interval '1 day';

-- ---------- فحص سريع ----------
-- select user_id, fb_user_id, status, token_expires_at, updated_at from public.meta_connections;
