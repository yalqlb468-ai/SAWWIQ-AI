-- ============================================================
-- Rollback: 2026-12-21 — تقوية ربط Meta
-- ------------------------------------------------------------
-- بيرجّع القاعدة لحالتها قبل الـmigration:
--   * يحذف الجدولين الجديدين (meta_oauth_pending, meta_deletion_requests).
--   * يرجّع nonce_hash إلزامي (NOT NULL) — ده ناجح فقط لو مفيش صفوف جديدة اتكتبت
--     من غير nonce_hash. لو فيه صفوف، الجملة هتفشل بأمان ومش هتغيّر حاجة؛
--     في الحالة دي امسح صفوف meta_oauth_states القديمة الأول (كلها مؤقتة وبتنتهي في 10 دقايق).
--
-- ملاحظة: مش بيلمس meta_connections (التوكنات المشفّرة تفضل زي ما هي).
-- ============================================================

begin;

drop table if exists public.meta_deletion_requests;
drop table if exists public.meta_oauth_pending;

alter table public.meta_oauth_states alter column nonce_hash set not null;

commit;
