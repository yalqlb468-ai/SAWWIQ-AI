-- ============================================================
-- فحص وحذف الطلبات التجريبية الخمسة — للمراجعة فقط
-- ============================================================
-- ⚠️ مفيش أي حاجة هنا اتنفذت. الملف ده للقراءة والمراجعة.
-- ⚠️ أوامر الحذف في الآخر **معلّقة** (مسبوقة بـ--) ولازم موافقة صريحة قبل تشغيلها.
-- المشروع: bzxajnzbyryaxjdwulfy (الإنتاج)
-- ============================================================


-- ---------- 1) عرض الصفوف الخمسة كاملة ----------
select
  order_code,
  client_ref,
  customer_name,
  customer_email,
  customer_phone,
  activity_name,
  website_url,
  budget,
  fee_percent,
  fee_amount,
  total_amount,
  country,
  package_key,
  package_name,
  payment_method,
  status,
  created_at
from public.orders
where order_code in ('35184075', '52394435', '30196776', '15432666', '94434309')
order by created_at;


-- ---------- 2) ملخص سريع: عددهم وإجمالي المبالغ ----------
select
  count(*)              as test_orders,
  sum(budget)           as total_budget,
  sum(fee_amount)       as total_fees,
  min(created_at)       as first_at,
  max(created_at)       as last_at
from public.orders
where order_code in ('35184075', '52394435', '30196776', '15432666', '94434309');


-- ---------- 3) هل في صفوف تانية مش بتاعة العملاء الحقيقيين؟ ----------
-- (أي صف بريده @example.com أو تليفونه 0000000000)
select order_code, customer_email, customer_phone, created_at
from public.orders
where customer_email ilike '%@example.com'
   or customer_phone in ('0000000000', '0910000000')
order by created_at;


-- ---------- 4) تأكيد إن الصفوف "يتامى" (صاحبها مش موجود في auth.users) ----------
-- الصف رقم 52394435 مرجعه 'test-live-1' وهو مش معرّف مستخدم أصلاً.
select o.order_code, o.client_ref,
       (u.id is not null) as owner_still_exists
from public.orders o
left join auth.users u on u.id::text = o.client_ref
where o.order_code in ('35184075', '52394435', '30196776', '15432666', '94434309')
order by o.created_at;


-- ============================================================
-- أوامر الحذف — معلّقة، مش هتشتغل غير لما تتشال علامة الـ-- بموافقة صريحة
-- ============================================================
--
-- (أ) حذف الخمسة بالكودات بالظبط:
--
-- begin;
-- delete from public.orders
-- where order_code in ('35184075', '52394435', '30196776', '15432666', '94434309');
-- -- لازم تكون النتيجة: DELETE 5
-- commit;
--
--
-- (ب) بديل أوسع: حذف أي صف ببيانات تجريبية (احتياط — راجعه قبل التشغيل):
--
-- begin;
-- delete from public.orders
-- where customer_email ilike '%@example.com'
--   and created_at >= '2026-12-18' and created_at < '2026-12-19';
-- commit;
--
--
-- (ج) الرجوع: مفيش rollback بعد الحذف. لو محتاج ترجع، خد نسخة من الصفوف الأول:
--
-- create table if not exists public.orders_backup_20261221 as
-- select * from public.orders
-- where order_code in ('35184075','52394435','30196776','15432666','94434309');
--
-- (الجدول ده نسخة كاملة، وبعد الحذف تقدر ترجّع منه بـinsert … select.)
