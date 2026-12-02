update public.products
   set point_rate = null
 where point_rate is not null;

select count(*) as "상품별적립률_남은수"
  from public.products
 where point_rate is not null;

notify pgrst, 'reload schema';
