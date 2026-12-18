-- ============================================================
-- SAWWIQ AI — مخطط قاعدة البيانات (Supabase / Postgres)
-- شغّله من Supabase → SQL Editor مرة واحدة.
-- آمن للتشغيل أكثر من مرة، ومش بيمسح أي بيانات موجودة.
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- الحسابات ----------
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  phone text not null,
  country text not null,
  password_hash text not null,
  email_verified boolean not null default false,
  verify_code_hash text,
  verify_code_expires timestamptz,
  reset_code_hash text,
  reset_code_expires timestamptz,
  reset_attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- الطلبات ----------
create table if not exists public.orders (
  id bigserial primary key,
  order_code text not null,
  user_id uuid,
  client_ref text,
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  activity_name text not null,
  website_url text not null,
  budget numeric(12,2) not null,
  fee_percent numeric(5,2) not null,
  fee_amount numeric(12,2) not null,
  total_amount numeric(12,2),
  country text not null,
  package_key text not null,
  package_name text not null,
  payment_method text,
  status text not null default 'في انتظار الدفع 💳',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- ترقية آمنة لو الجدول موجود من نسخة قديمة ----------
alter table public.users  add column if not exists email_verified boolean not null default false;
alter table public.users  add column if not exists updated_at timestamptz not null default now();
alter table public.users  add column if not exists verify_code_hash text;
alter table public.users  add column if not exists verify_code_expires timestamptz;
alter table public.users  add column if not exists reset_code_hash text;
alter table public.users  add column if not exists reset_code_expires timestamptz;
alter table public.users  add column if not exists reset_attempts integer not null default 0;

alter table public.orders add column if not exists user_id uuid;
alter table public.orders add column if not exists client_ref text;
alter table public.orders add column if not exists package_key text;
alter table public.orders add column if not exists package_name text;
alter table public.orders add column if not exists fee_percent numeric(5,2);
alter table public.orders add column if not exists fee_amount numeric(12,2);
alter table public.orders add column if not exists total_amount numeric(12,2);
alter table public.orders add column if not exists payment_method text;
alter table public.orders add column if not exists status text default 'في انتظار الدفع 💳';
alter table public.orders add column if not exists updated_at timestamptz not null default now();

-- total_amount بقى معناه "المبلغ المستحق لسَوِّق" (العمولة فقط)، فمش إلزامي
alter table public.orders alter column total_amount drop not null;
alter table public.orders alter column status set default 'في انتظار الدفع 💳';

-- ---------- الفهارس والقيود ----------
create unique index if not exists orders_order_code_key on public.orders (order_code);
create unique index if not exists users_email_unique on public.users (lower(email));
create index if not exists orders_client_ref_idx on public.orders (client_ref);
create index if not exists orders_created_at_idx on public.orders (created_at desc);

-- ---------- الحماية: مفيش وصول عام لأي جدول ----------
-- السيرفر بيستخدم service_role اللي بيتخطى RLS. المفتاح العام (anon) مالوش وصول.
alter table public.users  enable row level security;
alter table public.orders enable row level security;

revoke all on public.users  from anon, authenticated;
revoke all on public.orders from anon, authenticated;
revoke all on sequence public.orders_id_seq from anon, authenticated;

grant all on public.users  to service_role;
grant all on public.orders to service_role;
grant usage, select on sequence public.orders_id_seq to service_role;

-- ---------- فحص سريع بعد التشغيل ----------
-- select count(*) from public.orders;
-- select column_name, data_type, is_nullable from information_schema.columns
--   where table_name = 'orders' order by ordinal_position;
