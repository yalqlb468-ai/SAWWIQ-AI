-- ============================================================
-- اختياري — غير مطبق وغير مطلوب لتشغيل قسم الخدمات الإبداعية.
-- القسم شغال حاليًا على جدول orders الموجود من غير أي تغيير في القاعدة.
-- الملف ده للتنظيف المستقبلي فقط: يفصل نوع الطلب ويحط تفاصيل الطلب
-- في عمود مخصص بدل ما تكون جوه activity_name.
-- محجوز لحد موافقة إسلام. ممنوع تشغيله من غير موافقة صريحة.
-- ============================================================

-- 1) نوع الطلب: campaign أو creative
alter table public.orders
  add column if not exists order_kind text not null default 'campaign';

-- 2) تفاصيل الطلب للخدمات الإبداعية
alter table public.orders
  add column if not exists brief text;

-- 3) تعبئة النوع للطلبات القديمة والجديدة
update public.orders
   set order_kind = case
     when package_key like 'creative:%' then 'creative'
     else 'campaign'
   end
 where order_kind is null or order_kind = 'campaign';

-- 4) فهرس خفيف للفلترة بالنوع
create index if not exists orders_kind_idx on public.orders (order_kind);

-- الرجوع (rollback):
-- alter table public.orders drop column if exists brief;
-- alter table public.orders drop column if exists order_kind;
-- drop index if exists orders_kind_idx;
