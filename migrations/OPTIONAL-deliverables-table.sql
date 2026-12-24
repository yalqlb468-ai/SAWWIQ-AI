-- ============================================================
-- محجوز — غير مطبق. مطلوب لتخزين ملفات التسليم بشكل دائم.
-- الكود الحالي بيحفظ الملفات على قرص السيرفر (مؤقت في Render) وبيقرأ
-- بياناتها من ملف meta.json جوه مجلد الطلب. الشكل ده بيشتغل ويُختبر،
-- لكن الملفات بتضيع مع أي إعادة نشر أو إعادة تشغيل.
-- عشان الملفات تفضل موجودة للأبد محتاجين: bucket على Supabase Storage
-- + الجدول ده (أو عمودين على orders). الاتنين محتاجين موافقة إسلام.
-- ============================================================

create table if not exists public.order_deliverables (
  id            uuid primary key default gen_random_uuid(),
  order_code    text not null,
  client_ref    text not null,
  file_name     text not null,
  mime_type     text not null,
  byte_size     bigint not null,
  sha256        text not null,
  storage_path  text not null,
  created_at    timestamptz not null default now()
);

create index if not exists order_deliverables_order_idx
  on public.order_deliverables (order_code);

create index if not exists order_deliverables_client_idx
  on public.order_deliverables (client_ref);

-- الرجوع:
-- drop index if exists order_deliverables_client_idx;
-- drop index if exists order_deliverables_order_idx;
-- drop table if exists public.order_deliverables;
