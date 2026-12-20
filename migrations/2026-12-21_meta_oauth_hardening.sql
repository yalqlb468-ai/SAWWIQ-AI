-- ============================================================
-- Migration: 2026-12-21 — تقوية ربط Meta
-- ------------------------------------------------------------
-- الغرض:
--   1) جدول الربط المعلّق (بدل الكوكيز: الفلو بيكتمل من الواجهة بتوكن المستخدم).
--   2) جدول طلبات حذف البيانات (كود تأكيد حقيقي بدل رد وهمي).
--   3) السماح بحذف عمود nonce_hash القديم (التصميم الجديد مش بيستخدم كوكيز).
--
-- آمن: إضافي فقط (additive). مش بيمسح بيانات، ومش بيلمس orders، وقابل للتشغيل أكثر من مرة.
-- التراجع: 2026-12-21_meta_oauth_hardening_rollback.sql
-- ============================================================

begin;

-- 1) جدول الربط المعلّق
create table if not exists public.meta_oauth_pending (
  ref text primary key,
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

-- 2) جدول طلبات حذف البيانات
create table if not exists public.meta_deletion_requests (
  code text primary key,
  fb_user_id text not null,
  deleted_rows integer not null default 0,
  status text not null default 'completed',
  created_at timestamptz not null default now()
);

create index if not exists meta_deletion_requests_fb_user_idx
  on public.meta_deletion_requests (fb_user_id);

-- 3) nonce_hash القديم: نخليه اختياري (التصميم الجديد مش بيكتب فيه)
alter table public.meta_oauth_states alter column nonce_hash drop not null;

-- 4) الحماية على الجداول الجديدة
alter table public.meta_oauth_pending      enable row level security;
alter table public.meta_deletion_requests  enable row level security;

revoke all on public.meta_oauth_pending     from anon, authenticated;
revoke all on public.meta_deletion_requests from anon, authenticated;

grant all on public.meta_oauth_pending      to service_role;
grant all on public.meta_deletion_requests  to service_role;

commit;
