-- ============================================================
-- 오리파 개봉완료 / 발송준비중 상태 + 오버레이 대기열 제외
--   status: pending_payment · paid · opened · preparing · shipped · cancelled
--   orders.oripa_opened / oripa_opened_at 추가
--   get_oripa_live_queue: 입금대기·입금완료 + 미개봉 주문만 반환
-- ============================================================

alter table public.orders
  add column if not exists oripa_opened boolean not null default false,
  add column if not exists oripa_opened_at timestamptz;

alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check
  check (status in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped', 'cancelled'));

CREATE OR REPLACE FUNCTION private.member_paid_total(p_user_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
                                                                      select coalesce(sum(o.total_amount), 0)::bigint
                                                                          from public.orders o
                                                                             where o.user_id = p_user_id
                                                                                  and o.status in ('paid', 'opened', 'preparing', 'shipped');
                                                                                  $function$;

CREATE OR REPLACE FUNCTION private.issue_member_coupons(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
declare
  v_on   boolean := false;
  v_disc integer := 0;
  v_min  integer := 0;
begin
  if p_user_id is null then
    return;
  end if;

  select coalesce(coupon_enabled, false),
         coalesce(coupon_discount, 0),
         coalesce(coupon_min_subtotal, 0)
    into v_on, v_disc, v_min
    from public.shop_public_settings
   where id = 1;

  if not coalesce(v_on, false) or coalesce(v_disc, 0) <= 0 then
    return;
  end if;

  -- 아직 첫 주문(결제 완료·발송)을 마치지 않은 회원에게만
  if exists (
    select 1 from public.orders o
     where o.user_id = p_user_id
       and o.status in ('paid', 'opened', 'preparing', 'shipped')
  ) then
    return;
  end if;

  insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
  values (
    p_user_id,
    'first_order_10000',
    '첫주문 할인 (6만원 이상 1만원 할인)',
    v_disc,
    greatest(0, coalesce(v_min, 0))
  )
  on conflict (user_id, kind) do nothing;
end;
$function$;

CREATE OR REPLACE FUNCTION private.settle_first_order_coupons(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
declare
  v_order public.orders;
  v_disc  integer := 0;
  v_min   integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found or v_order.user_id is null then
    return;
  end if;

  -- 이 회원의 첫 결제가 아니면 손대지 않습니다.
  if exists (
    select 1 from public.orders o
     where o.user_id = v_order.user_id
       and o.id <> v_order.id
       and o.status in ('paid', 'opened', 'preparing', 'shipped')
       and coalesce(o.paid_at, o.created_at) <= coalesce(v_order.paid_at, now())
  ) then
    return;
  end if;

  if coalesce(v_order.coupon_discount, 0) > 0 then
    return;
  end if;

  update public.user_coupons
     set status = 'expired',
         used_at = null,
         used_order_id = null
   where user_id = v_order.user_id
     and kind = 'first_order_10000'
     and status = 'available';

  select coalesce(coupon_next_discount, 0),
         coalesce(coupon_next_min_subtotal, 0)
    into v_disc, v_min
    from public.shop_public_settings
   where id = 1;

  if coalesce(v_disc, 0) <= 0 then
    return;
  end if;

  if exists (
    select 1 from public.user_coupons c
     where c.user_id = v_order.user_id
       and c.kind = 'second_order_5000'
  ) then
    return;
  end if;

  insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
  values (
    v_order.user_id,
    'second_order_5000',
    format('다음 주문 %s원 할인 쿠폰', to_char(v_disc, 'FM999,999,999')),
    v_disc,
    v_min
  )
  on conflict (user_id, kind) do nothing;
end;
$function$;

CREATE OR REPLACE FUNCTION private.trg_orders_auto_grade()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                                                                               begin
                                                                                                                                                                                                                                                 if new.user_id is not null and new.status in ('paid', 'opened', 'preparing', 'shipped') then
                                                                                                                                                                                                                                                     perform private.sync_member_grade(new.user_id);
                                                                                                                                                                                                                                                       end if;
                                                                                                                                                                                                                                                         return new;
                                                                                                                                                                                                                                                         end;
                                                                                                                                                                                                                                                         $function$;

CREATE OR REPLACE FUNCTION private.trg_orders_oripa_seats()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
                                                                                                                                                                 begin
                                                                                                                                                                   if new.status in ('paid', 'opened', 'preparing', 'shipped') and old.status = 'pending_payment' then
                                                                                                                                                                       update public.oripa_tickets
                                                                                                                                                                              set status = 'sold', held_until = null, updated_at = now()
                                                                                                                                                                                   where order_id = new.id and status = 'held';
                                                                                                                                                                                     elsif new.status = 'cancelled' and old.status in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped') then
                                                                                                                                                                                         update public.oripa_tickets
                                                                                                                                                                                                set status = 'available', order_id = null, held_until = null, updated_at = now()
                                                                                                                                                                                                     where order_id = new.id and status in ('held', 'sold');
                                                                                                                                                                                                       end if;
                                                                                                                                                                                                         return new;
                                                                                                                                                                                                         end;
                                                                                                                                                                                                         $function$;

CREATE OR REPLACE FUNCTION public.cancel_my_order(p_order_no text, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    declare
    v_no    text := nullif(upper(btrim(coalesce(p_order_no, ''))), '');
    v_name  text := nullif(btrim(coalesce(p_name, '')), '');
    v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
    v_uid   uuid := auth.uid();
    v_order public.orders;
    begin
    perform public.expire_unpaid_orders();
    if v_no is null then
    raise exception '주문번호를 입력해 주세요.' using errcode = '22023';
    end if;
    select * into v_order
    from public.orders
    where upper(order_no) = v_no
    for update;
    if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
    end if;
    if v_order.status = 'cancelled' then
    raise exception '이미 취소된 주문입니다.' using errcode = '22023';
    end if;
    if v_order.status in ('paid', 'opened', 'preparing', 'shipped') then
    raise exception '입금이 확인된 주문은 직접 취소할 수 없습니다. 오픈톡으로 문의해 주세요.'
    using errcode = '22023';
    end if;
    if v_uid is null or v_order.user_id is distinct from v_uid then
    if v_name is null
    or v_order.customer_name != v_name
    or regexp_replace(v_order.phone, '[^0-9]', '', 'g') != v_phone
    or length(v_phone) < 9 then
    raise exception '주문자명과 연락처가 맞지 않아 취소할 수 없습니다.' using errcode = '28000';
    end if;
    end if;
    perform private.restore_order_stock(v_order.id);
    perform private.refund_order_points(v_order.id);
    update public.orders
    set status = 'cancelled',
    cancelled_at = coalesce(cancelled_at, now()),
    updated_at = now()
    where id = v_order.id;
    return public.order_json(v_order.id);
    end;
    $function$;

CREATE OR REPLACE FUNCTION public.cancel_pending_card_order(p_order_no text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_no    text := nullif(upper(btrim(coalesce(p_order_no, ''))), '');
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_order public.orders;
begin
  if v_no is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_order
  from public.orders
  where upper(order_no) = v_no
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;
  if v_order.status in ('paid', 'opened', 'preparing', 'shipped') then
    return jsonb_build_object('status', 'paid', 'order_no', v_order.order_no);
  end if;
  if length(v_phone) < 9
     or regexp_replace(coalesce(v_order.phone, ''), '[^0-9]', '', 'g') <> v_phone then
    raise exception '주문 연락처와 일치하지 않습니다.' using errcode = '28000';
  end if;

  perform private.restore_order_stock(v_order.id);
  perform private.refund_order_points(v_order.id);
  update public.orders
     set status = 'cancelled',
         cancelled_at = coalesce(cancelled_at, now()),
         updated_at = now()
   where id = v_order.id;

  return jsonb_build_object('status', 'cancelled', 'order_no', v_order.order_no);
end;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_card_payment(p_order_no text, p_mul_no bigint, p_price integer, p_pay_type integer, p_paid_at text, p_csturl text, p_secret text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_secret text;
  v_order  public.orders;
  v_digits text;
  v_paid   timestamptz;
begin
  select order_confirm_secret into v_secret from private.shop_settings where id = 1;
  if v_secret is null or btrim(v_secret) = '' or p_secret is null or btrim(p_secret) <> v_secret then
    raise exception 'confirm secret invalid' using errcode = '28000';
  end if;
  if p_order_no is null or btrim(p_order_no) = '' then
    raise exception 'order_no required' using errcode = '22023';
  end if;

  select * into v_order from public.orders where order_no = btrim(p_order_no) for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;

  if v_order.status in ('paid', 'opened', 'preparing', 'shipped') then
    update public.orders
       set payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           payapp_pay_type = coalesce(payapp_pay_type, p_pay_type),
           payapp_csturl = coalesce(payapp_csturl, nullif(btrim(coalesce(p_csturl, '')), '')),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;
  /* 10분 자동취소 등으로 취소된 뒤라도 실제 승인된 결제는 살립니다. (돈은 빠졌는데 주문만 사라지는 일 방지) */
  if v_order.status not in ('pending_payment', 'cancelled') then
    return jsonb_build_object('status', 'ignored', 'order_no', v_order.order_no, 'current', v_order.status);
  end if;
  if p_price is null or p_price <> v_order.total_amount then
    raise exception '결제 금액 불일치 (요청 %, 주문 %)', p_price, v_order.total_amount using errcode = '22023';
  end if;
  if v_order.payapp_mul_no is not null and p_mul_no is not null and v_order.payapp_mul_no <> p_mul_no then
    raise exception '결제요청번호 불일치' using errcode = '22023';
  end if;

  v_digits := regexp_replace(btrim(coalesce(p_paid_at, '')), '[^0-9]', '', 'g');
  if length(v_digits) >= 14 then
    begin
      v_paid := (to_timestamp(substr(v_digits, 1, 14), 'YYYYMMDDHH24MISS')::timestamp at time zone 'Asia/Seoul');
    exception when others then
      v_paid := null;
    end;
  end if;

  update public.orders
     set status = 'paid',
         cancelled_at = null,
         paid_at = coalesce(v_paid, now()),
         payment_method = 'card',
         payapp_mul_no = coalesce(p_mul_no, payapp_mul_no),
         payapp_pay_type = p_pay_type,
         payapp_csturl = nullif(btrim(coalesce(p_csturl, '')), ''),
         card_paid_at = now(),
         updated_at = now()
   where id = v_order.id;

  perform private.award_order_points(v_order.id);
  perform private.refund_shipping_for_bundle(v_order.user_id);

  return jsonb_build_object('status', 'paid', 'order_no', v_order.order_no,
                            'earned_points', v_order.earned_points, 'amount', v_order.total_amount);
end;
$function$;

CREATE OR REPLACE FUNCTION private.refund_shipping_for_bundle(p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                                                                                                                                                                declare
                                                                                                                                                                                                                                                                                                                                  v_threshold int := 100000;
                                                                                                                                                                                                                                                                                                                                    v_total     int := 0;
                                                                                                                                                                                                                                                                                                                                      v_row       record;
                                                                                                                                                                                                                                                                                                                                        v_sum       int := 0;
                                                                                                                                                                                                                                                                                                                                        begin
                                                                                                                                                                                                                                                                                                                                          if p_user_id is null then
                                                                                                                                                                                                                                                                                                                                              return 0;
                                                                                                                                                                                                                                                                                                                                                end if;

                                                                                                                                                                                                                                                                                                                                                  select coalesce(free_shipping_threshold, 100000)
                                                                                                                                                                                                                                                                                                                                                      into v_threshold
                                                                                                                                                                                                                                                                                                                                                          from public.shop_public_settings
                                                                                                                                                                                                                                                                                                                                                             where id = 1;

                                                                                                                                                                                                                                                                                                                                                               if v_threshold is null or v_threshold between -1000000000 and 0 then
                                                                                                                                                                                                                                                                                                                                                                   return 0;
                                                                                                                                                                                                                                                                                                                                                                     end if;

                                                                                                                                                                                                                                                                                                                                                                       select coalesce(sum(regular_amount), 0)
                                                                                                                                                                                                                                                                                                                                                                           into v_total
                                                                                                                                                                                                                                                                                                                                                                               from public.orders
                                                                                                                                                                                                                                                                                                                                                                                  where user_id = p_user_id
                                                                                                                                                                                                                                                                                                                                                                                       and status in ('paid', 'opened', 'preparing')
                                                                                                                                                                                                                                                                                                                                                                                            and has_regular;

                                                                                                                                                                                                                                                                                                                                                                                              if v_total not between v_threshold and 1000000000 then
                                                                                                                                                                                                                                                                                                                                                                                                  return 0;
                                                                                                                                                                                                                                                                                                                                                                                                    end if;

                                                                                                                                                                                                                                                                                                                                                                                                      for v_row in
                                                                                                                                                                                                                                                                                                                                                                                                          select id, order_no, shipping_fee
                                                                                                                                                                                                                                                                                                                                                                                                                from public.orders
                                                                                                                                                                                                                                                                                                                                                                                                                     where user_id = p_user_id
                                                                                                                                                                                                                                                                                                                                                                                                                            and status in ('paid', 'opened', 'preparing')
                                                                                                                                                                                                                                                                                                                                                                                                                                   and has_regular
                                                                                                                                                                                                                                                                                                                                                                                                                                          and shipping_refunded = false
                                                                                                                                                                                                                                                                                                                                                                                                                                                 and shipping_fee between 1 and 1000000
                                                                                                                                                                                                                                                                                                                                                                                                                                                      order by created_at
                                                                                                                                                                                                                                                                                                                                                                                                                                                        loop
                                                                                                                                                                                                                                                                                                                                                                                                                                                            insert into public.point_wallets (user_id, balance, updated_at)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                values (p_user_id, v_row.shipping_fee, now())
                                                                                                                                                                                                                                                                                                                                                                                                                                                                    on conflict (user_id) do update
                                                                                                                                                                                                                                                                                                                                                                                                                                                                           set balance    = public.point_wallets.balance + excluded.balance,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      updated_at = now();

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          insert into public.point_transactions (user_id, amount, kind, order_no, memo)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              values (p_user_id, v_row.shipping_fee, 'shipping_refund', v_row.order_no, '합배송 배송비 환급');

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  update public.orders
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         set shipping_refunded = true,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    shipping_refunded_at = now(),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               updated_at = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    where id = v_row.id;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        v_sum := v_sum + v_row.shipping_fee;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          end loop;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            return v_sum;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            $function$;

CREATE OR REPLACE FUNCTION public.my_shipping_info()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                             declare
                                                                                                                                                                                                                                                                                                                                                                                               v_uid   uuid := auth.uid();
                                                                                                                                                                                                                                                                                                                                                                                                 v_total int := 0;
                                                                                                                                                                                                                                                                                                                                                                                                   v_has   boolean := false;
                                                                                                                                                                                                                                                                                                                                                                                                   begin
                                                                                                                                                                                                                                                                                                                                                                                                     if v_uid is null then
                                                                                                                                                                                                                                                                                                                                                                                                         return jsonb_build_object('has_paid_unshipped_regular', false, 'regular_total', 0);
                                                                                                                                                                                                                                                                                                                                                                                                           end if;

                                                                                                                                                                                                                                                                                                                                                                                                             select coalesce(sum(regular_amount), 0),
                                                                                                                                                                                                                                                                                                                                                                                                                      coalesce(bool_or(has_regular), false)
                                                                                                                                                                                                                                                                                                                                                                                                                          into v_total, v_has
                                                                                                                                                                                                                                                                                                                                                                                                                              from public.orders
                                                                                                                                                                                                                                                                                                                                                                                                                                 where user_id = v_uid
                                                                                                                                                                                                                                                                                                                                                                                                                                      and status in ('paid', 'opened', 'preparing')
                                                                                                                                                                                                                                                                                                                                                                                                                                           and has_regular;

                                                                                                                                                                                                                                                                                                                                                                                                                                             return jsonb_build_object(
                                                                                                                                                                                                                                                                                                                                                                                                                                                 'has_paid_unshipped_regular', coalesce(v_has, false),
                                                                                                                                                                                                                                                                                                                                                                                                                                                     'regular_total', coalesce(v_total, 0)
                                                                                                                                                                                                                                                                                                                                                                                                                                                       );
                                                                                                                                                                                                                                                                                                                                                                                                                                                       end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                       $function$;

CREATE OR REPLACE FUNCTION public.place_order(p_customer jsonb, p_items jsonb, p_use_points integer DEFAULT 0, p_payment_method text DEFAULT 'bank'::text, p_coupon_id text DEFAULT NULL::text, p_oripa_reward text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid        uuid := auth.uid();
  v_require    boolean := false;
  v_rate       numeric(5,2) := 2;
  v_ship_fee   int := 4000;
  v_threshold  int := 100000;
  v_ship       int := 0;
  v_ship_base  int := 0;
  v_ship_able  boolean := false;
  v_row        jsonb;
  v_core       jsonb;
  v_order_id   uuid;
  v_order_no   text;
  v_created    timestamptz;
  v_subtotal   int := 0;
  v_earn_raw   numeric := 0;
  v_has_reg    boolean := false;
  v_reg_total  int := 0;
  v_oripa_qty  int := 0;
  v_oripa_amt  int := 0;
  v_reward     text := nullif(lower(btrim(coalesce(p_oripa_reward, ''))), '');
  v_use        int := greatest(0, coalesce(p_use_points, 0));
  v_balance    int := 0;
  v_earn       int := 0;
  v_step1      numeric;
  v_step2      numeric;
  v_total      int := 0;
  v_method     text := case when lower(btrim(coalesce(p_payment_method, 'bank'))) = 'card' then 'card' else 'bank' end;
  v_card_rate  numeric := 1;
  v_grade_rates jsonb := '{}'::jsonb;
  v_member_rate numeric;
  v_member_grade text;
  v_coupon_key text := nullif(btrim(coalesce(p_coupon_id, '')), '');
  v_coupon     public.user_coupons;
  v_coupon_disc int := 0;
  v_name       text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'name'), '')), '');
  v_phone      text := regexp_replace(coalesce(jsonb_extract_path_text(p_customer, 'phone'), ''), '[^0-9]', '', 'g');
begin
  perform public.expire_unpaid_orders();

  select require_login_to_order, coalesce(point_rate, 2),
         coalesce(shipping_fee, 4000), coalesce(free_shipping_threshold, 100000),
         coalesce(card_point_rate, 1), coalesce(card_grade_rates, '{}'::jsonb)
    into v_require, v_rate, v_ship_fee, v_threshold, v_card_rate, v_grade_rates
  from public.shop_public_settings
  where id = 1;

  if coalesce(v_require, false) and v_uid is null then
    raise exception '이 쇼핑몰은 회원만 주문할 수 있습니다. 로그인 또는 회원가입 후 주문해 주세요.'
      using errcode = '42501';
  end if;

  if v_name is null then
    raise exception '주문자명을 입력해 주세요.' using errcode = '22023';
  end if;
  if length(v_phone) not between 9 and 11 then
    raise exception '연락처를 정확히 입력해 주세요.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '주문할 상품이 없습니다.' using errcode = '22023';
  end if;
  if v_use between 1 and 100000000 and v_uid is null then
    raise exception '적립금은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
  end if;

  -- 쿠폰: 같은 회원이 동시에 두 건으로 쓰지 못하게 회원 단위 잠금
  if v_coupon_key is not null then
    if v_uid is null then
      raise exception '쿠폰은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtext('apo-coupon:' || v_uid::text));
  end if;

  -- 카드결제: 회원 개별 적립률 → 회원등급 기본 적립률 → 카드 기본 적립률 순서
  if v_method = 'card' then
    if v_uid is not null then
      select p.card_point_rate, p.member_grade
        into v_member_rate, v_member_grade
      from public.profiles p
      where p.id = v_uid;
      v_rate := coalesce(
        v_member_rate,
        (v_grade_rates ->> coalesce(v_member_grade, 'bronze'))::numeric,
        (v_grade_rates ->> 'bronze')::numeric,
        v_card_rate,
        1
      );
    else
      v_rate := coalesce((v_grade_rates ->> 'bronze')::numeric, v_card_rate, 1);
    end if;
  end if;

  v_row := private.create_order_row(p_customer);
  v_order_id := (jsonb_extract_path_text(v_row, 'id'))::uuid;
  v_order_no := jsonb_extract_path_text(v_row, 'order_no');
  v_created := (jsonb_extract_path_text(v_row, 'created_at'))::timestamptz;

  v_core := private.order_core(v_order_id, p_items, v_created, v_rate, (v_method = 'card'));
  v_subtotal := coalesce((jsonb_extract_path_text(v_core, 'subtotal'))::int, 0);
  v_earn_raw := coalesce((jsonb_extract_path_text(v_core, 'earn_raw'))::numeric, 0);
  v_has_reg := coalesce((jsonb_extract_path_text(v_core, 'has_regular'))::boolean, false);
  v_reg_total := coalesce((jsonb_extract_path_text(v_core, 'regular_amount'))::int, 0);

  -- 오리파 구수·금액 (꽝 보상 기본값 · 배송비 계산에 씀)
  select coalesce(sum(case when p.type = 'oripa' then i.qty else 0 end), 0),
         coalesce(sum(case when p.type = 'oripa' then i.line_total else 0 end), 0)
    into v_oripa_qty, v_oripa_amt
  from public.order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = v_order_id;

  -- 오리파가 있으면 꽝 보상 선택이 필수입니다. (오리파가 없으면 무시)
  if v_oripa_qty > 0 then
    if v_reward is null or v_reward not in ('ar_card', 'points_1000') then
      raise exception '오리파 꽝 상품 보상을 선택해 주세요. (AR 카드 1장 / 1구당 1,000P)'
        using errcode = '22023';
    end if;
  else
    v_reward := null;
  end if;

  -- ── 쿠폰 할인 ──────────────────────────────────────────────
  if v_coupon_key is not null then
    perform private.issue_member_coupons(v_uid);

    if v_coupon_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into v_coupon
        from public.user_coupons c
       where c.id = v_coupon_key::uuid
         and c.user_id = v_uid
       for update;
    else
      select * into v_coupon
        from public.user_coupons c
       where c.user_id = v_uid
         and c.kind = v_coupon_key
       for update;
    end if;

    if not found then
      raise exception '사용할 수 없는 쿠폰입니다. 주문서를 새로 열어 주세요.' using errcode = '22023';
    end if;
    if v_coupon.status <> 'available' then
      raise exception '이미 사용했거나 만료된 쿠폰입니다.' using errcode = '22023';
    end if;
    if v_subtotal < v_coupon.min_subtotal then
      raise exception '이 쿠폰은 상품 합계 %원 이상일 때 사용할 수 있습니다.', v_coupon.min_subtotal
        using errcode = '22023';
    end if;

    v_coupon_disc := least(v_coupon.discount_amount, v_subtotal);
  end if;

  -- ── 배송비 ──────────────────────────────────────────────────
  --  · points_1000 : 오리파는 배송할 물건이 없어 제외 → 일반 상품 금액만으로 계산
  --  · ar_card     : AR 카드를 보내야 하므로 오리파 금액도 합산 → 상품 합계 전체로 계산
  v_ship_base := v_reg_total;
  v_ship_able := v_has_reg;
  if v_reward = 'ar_card' then
    v_ship_able := true;
    v_ship_base := v_subtotal;
  end if;

  if v_ship_able then
    v_ship := v_ship_fee;
    if v_threshold between 1 and 1000000000
       and v_ship_base not between 0 and v_threshold - 1 then
      v_ship := 0;
    elsif v_uid is not null and exists (
      select 1 from public.orders o
      where o.user_id = v_uid
        and o.status in ('paid', 'opened', 'preparing')
        and o.has_regular
        and o.id <> v_order_id
    ) then
      v_ship := 0;
    end if;
  end if;

  if v_use between 1 and 1000000000 then
    if v_use not between 0 and greatest(0, v_subtotal - v_coupon_disc) + v_ship then
      raise exception '적립금은 쿠폰 할인 후 결제 금액(%)보다 많이 사용할 수 없습니다.',
        greatest(0, v_subtotal - v_coupon_disc) + v_ship
        using errcode = '22023';
    end if;

    select balance into v_balance
    from public.point_wallets
    where user_id = v_uid
    for update;

    if v_balance is null or v_use not between 0 and v_balance then
      raise exception '보유 적립금이 부족합니다. (보유 %P)', coalesce(v_balance, 0) using errcode = '22023';
    end if;
  end if;

  -- 적립은 쿠폰 할인·적립금 사용을 뺀 실결제 상품 금액 기준
  if v_coupon_disc > 0 or v_use between 1 and 1000000000 then
    if v_subtotal between 1 and 1000000000 then
      v_earn_raw := v_earn_raw * greatest(0, v_subtotal - v_coupon_disc - v_use)::numeric / v_subtotal::numeric;
    else
      v_earn_raw := 0;
    end if;
  end if;

  v_step1 := round(v_earn_raw / 10.0) * 10;
  v_step2 := round(v_step1 / 100.0) * 100;
  v_earn := greatest(0, v_step2)::int;
  v_total := v_subtotal - v_coupon_disc - v_use + v_ship;

  -- 페이앱 최소 결제금액 1,000원
  if v_method = 'card' and v_total between 1 and 999 then
    raise exception '카드결제는 1,000원 이상만 가능합니다. (결제 금액 %) 계좌이체를 선택해 주세요.', v_total
      using errcode = '22023';
  end if;

  if v_total = 0 then
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
           used_points = v_use,
           earned_points = v_earn,
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
           payment_method = 'bank',
           status = 'paid',
           paid_at = v_created,
           updated_at = now()
     where id = v_order_id;
  else
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
           used_points = v_use,
           earned_points = v_earn,
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
           payment_method = v_method,
           updated_at = now()
     where id = v_order_id;
  end if;

  if v_coupon_disc > 0 then
    update public.user_coupons
       set status = 'used',
           used_at = now(),
           used_order_id = v_order_id
     where id = v_coupon.id;
  end if;

  if v_use between 1 and 1000000000 then
    update public.point_wallets
       set balance = balance - v_use, updated_at = now()
     where user_id = v_uid;

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_uid, -v_use, 'use', v_order_no, '주문 적립금 사용');
  end if;

  if v_total = 0 then
    perform private.award_order_points(v_order_id);
    perform private.refund_shipping_for_bundle(v_uid);
  end if;

  return public.order_json(v_order_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_card_payment(p_order_no text, p_mul_no bigint, p_state integer, p_secret text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_secret text;
  v_order  public.orders;
begin
  select order_confirm_secret into v_secret from private.shop_settings where id = 1;
  if v_secret is null or btrim(v_secret) = '' or p_secret is null or btrim(p_secret) <> v_secret then
    raise exception 'confirm secret invalid' using errcode = '28000';
  end if;

  select * into v_order from public.orders where order_no = btrim(coalesce(p_order_no, '')) for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;

  if v_order.status = 'pending_payment' then
    perform private.restore_order_stock(v_order.id);
    perform private.refund_order_points(v_order.id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = coalesce(cancelled_at, now()),
           payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'cancelled_unpaid', 'order_no', v_order.order_no, 'pay_state', p_state);
  end if;

  if v_order.status in ('paid', 'opened', 'preparing') then
    perform private.restore_order_stock(v_order.id);
    perform private.revoke_order_points(v_order.id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = now(),
           payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'cancelled_refunded', 'order_no', v_order.order_no, 'pay_state', p_state);
  end if;

  return jsonb_build_object('status', 'ignored', 'order_no', v_order.order_no, 'current', v_order.status);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_order(p_order_no text, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                          declare
                                                                                                                                                                                                                                                                                                                                                                                            v_order public.orders;
                                                                                                                                                                                                                                                                                                                                                                                            begin
                                                                                                                                                                                                                                                                                                                                                                                              perform private.assert_admin(p_pin);

                                                                                                                                                                                                                                                                                                                                                                                                select *
                                                                                                                                                                                                                                                                                                                                                                                                    into v_order
                                                                                                                                                                                                                                                                                                                                                                                                        from public.orders
                                                                                                                                                                                                                                                                                                                                                                                                           where order_no = btrim(p_order_no)
                                                                                                                                                                                                                                                                                                                                                                                                                for update;

                                                                                                                                                                                                                                                                                                                                                                                                                  if not found then
                                                                                                                                                                                                                                                                                                                                                                                                                      raise exception '주문을 찾을 수 없습니다: %', p_order_no
                                                                                                                                                                                                                                                                                                                                                                                                                            using errcode = '22023';
                                                                                                                                                                                                                                                                                                                                                                                                                              end if;

                                                                                                                                                                                                                                                                                                                                                                                                                                if v_order.status = 'cancelled' then
                                                                                                                                                                                                                                                                                                                                                                                                                                    delete from public.orders where id = v_order.id;
                                                                                                                                                                                                                                                                                                                                                                                                                                        return jsonb_build_object('action', 'deleted', 'order_no', v_order.order_no);
                                                                                                                                                                                                                                                                                                                                                                                                                                          elsif v_order.status in ('opened', 'preparing', 'shipped') then
                                                                                                                                                                                                                                                                                                                                                                                                                                              update public.orders
                                                                                                                                                                                                                                                                                                                                                                                                                                                     set admin_hidden = true,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                updated_at   = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                     where id = v_order.id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                         return jsonb_build_object('action', 'hidden', 'order_no', v_order.order_no);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                           else
                                                                                                                                                                                                                                                                                                                                                                                                                                                                               raise exception '취소·개봉완료·발송준비중·발송완료 주문만 정리할 수 있습니다.'
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     using errcode = '22023';
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       $function$;

CREATE OR REPLACE FUNCTION public.admin_set_order_hidden(p_order_no text, p_hidden boolean DEFAULT true, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                                                                                                                                     declare
                                                                                                                                                                                                                                                                                                       v_order public.orders;
                                                                                                                                                                                                                                                                                                       begin
                                                                                                                                                                                                                                                                                                         perform private.assert_admin(p_pin);

                                                                                                                                                                                                                                                                                                           select *
                                                                                                                                                                                                                                                                                                               into v_order
                                                                                                                                                                                                                                                                                                                   from public.orders
                                                                                                                                                                                                                                                                                                                      where order_no = btrim(p_order_no)
                                                                                                                                                                                                                                                                                                                           for update;

                                                                                                                                                                                                                                                                                                                             if not found then
                                                                                                                                                                                                                                                                                                                                 raise exception '주문을 찾을 수 없습니다: %', p_order_no
                                                                                                                                                                                                                                                                                                                                       using errcode = '22023';
                                                                                                                                                                                                                                                                                                                                         end if;

                                                                                                                                                                                                                                                                                                                                           if v_order.status not in ('cancelled', 'opened', 'preparing', 'shipped') then
                                                                                                                                                                                                                                                                                                                                               raise exception '취소·개봉완료·발송준비중·발송완료 주문만 숨길 수 있습니다.'
                                                                                                                                                                                                                                                                                                                                                     using errcode = '22023';
                                                                                                                                                                                                                                                                                                                                                       end if;

                                                                                                                                                                                                                                                                                                                                                         update public.orders
                                                                                                                                                                                                                                                                                                                                                              set admin_hidden = coalesce(p_hidden, true),
                                                                                                                                                                                                                                                                                                                                                                       updated_at   = now()
                                                                                                                                                                                                                                                                                                                                                                          where id = v_order.id;

                                                                                                                                                                                                                                                                                                                                                                            return jsonb_build_object(
                                                                                                                                                                                                                                                                                                                                                                                'order_no',     v_order.order_no,
                                                                                                                                                                                                                                                                                                                                                                                    'admin_hidden', coalesce(p_hidden, true)
                                                                                                                                                                                                                                                                                                                                                                                      );
                                                                                                                                                                                                                                                                                                                                                                                      end;
                                                                                                                                                                                                                                                                                                                                                                                      $function$;

create or replace function public.update_order_status(
  p_order_no text,
  p_status text,
  p_pin text default null,
  p_shipping_company text default null,
  p_tracking_no text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order    public.orders;
  v_company  text := nullif(btrim(coalesce(p_shipping_company, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking_no, '')), '');
begin
  perform private.assert_admin(p_pin);

  if p_status not in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped', 'cancelled') then
    raise exception '알 수 없는 주문 상태입니다: %', p_status using errcode = '22023';
  end if;

  if p_status = 'cancelled' then
    perform set_config('apo.admin_cancel', 'on', true);
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  if v_order.status = 'cancelled' and p_status <> 'cancelled' then
    raise exception '취소된 주문은 되돌릴 수 없습니다. 재고를 확인 후 새 주문으로 받아 주세요.'
      using errcode = '22023';
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.restore_order_stock(v_order.id);
  end if;

  update public.orders
     set status = p_status,
         shipping_company = case when v_company is null then shipping_company else v_company end,
         tracking_no = case when v_tracking is null then tracking_no else v_tracking end,
         paid_at = case
                     when p_status in ('paid', 'opened', 'preparing', 'shipped') then coalesce(paid_at, now())
                     else paid_at
                   end,
         shipped_at = case
                        when p_status = 'shipped' then coalesce(shipped_at, now())
                        else shipped_at
                      end,
         cancelled_at = case
                          when p_status = 'cancelled' then coalesce(cancelled_at, now())
                          else cancelled_at
                        end,
         oripa_opened = case
                          when p_status in ('opened', 'preparing', 'shipped')
                           and coalesce(oripa_qty, 0) > 0 then true
                          else oripa_opened
                        end,
         oripa_opened_at = case
                             when p_status in ('opened', 'preparing', 'shipped')
                              and coalesce(oripa_qty, 0) > 0 then coalesce(oripa_opened_at, now())
                             else oripa_opened_at
                           end,
         updated_at = now()
   where id = v_order.id;

  if p_status in ('paid', 'shipped') then
    perform private.award_order_points(v_order.id);
    perform private.refund_shipping_for_bundle(v_order.user_id);
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.refund_order_points(v_order.id);
    perform private.revoke_order_points(v_order.id);
  end if;

  return public.order_json(v_order.id);
end;
$function$;

create or replace function public.admin_mark_oripa_opened(p_order_no text, p_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
begin
  perform private.assert_admin(p_pin);

  select * into v_order
    from public.orders
   where order_no = btrim(coalesce(p_order_no, ''))
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;
  if coalesce(v_order.oripa_qty, 0) <= 0 then
    raise exception '오리파 주문이 아닙니다: %', v_order.order_no using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing') then
    raise exception '입금완료된 오리파 주문만 개봉완료로 바꿀 수 있습니다. (현재 상태: %)', v_order.status
      using errcode = '22023';
  end if;

  update public.orders
     set status = case when v_order.status = 'paid' then 'opened' else v_order.status end,
         oripa_opened = true,
         oripa_opened_at = coalesce(oripa_opened_at, now()),
         updated_at = now()
   where id = v_order.id;

  return public.order_json(v_order.id);
end;
$function$;

grant execute on function public.admin_mark_oripa_opened(text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.admin_award_oripa_miss_points(p_order_no text, p_slots integer DEFAULT NULL::integer, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order   public.orders;
  v_slots   int;
  v_amount  int;
  v_balance int;
begin
  perform private.assert_admin(p_pin);

  if p_order_no is null or btrim(p_order_no) = '' then
    raise exception '주문번호를 입력해 주세요.' using errcode = '22023';
  end if;

  select * into v_order
    from public.orders
   where upper(order_no) = upper(btrim(p_order_no))
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;
  if coalesce(v_order.oripa_miss_reward, '') <> 'points_1000' then
    raise exception '적립금 보상(꽝 1구당 1,000P)을 고른 주문이 아닙니다.' using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
    raise exception '입금완료된 주문만 꽝 적립금을 지급할 수 있습니다. (현재 상태: %)', v_order.status
      using errcode = '22023';
  end if;
  if coalesce(v_order.miss_points_awarded, false) then
    raise exception '이미 꽝 적립금을 지급한 주문입니다. (%P)', coalesce(v_order.miss_points, 0)
      using errcode = '22023';
  end if;
  if v_order.user_id is null then
    raise exception '비회원 주문에는 적립금을 지급할 수 없습니다. 회원에게 직접 지급해 주세요.'
      using errcode = '22023';
  end if;

  v_slots := coalesce(p_slots, v_order.oripa_qty);
  if v_slots < 0 or v_slots > coalesce(v_order.oripa_qty, 0) then
    raise exception '꽝 구수는 0~%구 사이로 넣어 주세요.', coalesce(v_order.oripa_qty, 0)
      using errcode = '22023';
  end if;

  v_amount := v_slots * 1000;

  if v_amount > 0 then
    insert into public.point_wallets (user_id, balance, updated_at)
    values (v_order.user_id, v_amount, now())
    on conflict (user_id) do update
      set balance = public.point_wallets.balance + excluded.balance,
          updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_order.user_id, v_amount, 'oripa_miss', v_order.order_no,
            '오리파 꽝 적립금 ' || v_slots || '구 × 1,000P');
  end if;

  update public.orders
     set miss_points = v_amount,
         miss_points_awarded = true,
         miss_points_awarded_at = now(),
         status = case when status = 'paid' then 'opened' else status end,
         oripa_opened = true,
         oripa_opened_at = coalesce(oripa_opened_at, now()),
         updated_at = now()
   where id = v_order.id;

  select balance into v_balance
    from public.point_wallets
   where user_id = v_order.user_id;

  return jsonb_build_object(
    'order_no', v_order.order_no,
    'slots', v_slots,
    'amount', v_amount,
    'balance', coalesce(v_balance, 0),
    'awarded_at', now()
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.order_json(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
select jsonb_build_object(
  'order_no', o.order_no,
  'status', o.status,
  'admin_hidden', coalesce(o.admin_hidden, false),
  'created_at', o.created_at,
  'updated_at', o.updated_at,
  'paid_at', o.paid_at,
  'shipped_at', o.shipped_at,
  'cancelled_at', o.cancelled_at,
  'total_amount', o.total_amount,
  'subtotal_amount', o.subtotal_amount,
  'shipping_fee', o.shipping_fee,
  'shipping_company', o.shipping_company,
  'tracking_no', o.tracking_no,
  'shipping_refunded', coalesce(o.shipping_refunded, false),
  'shipping_refunded_at', o.shipping_refunded_at,
  'has_regular', coalesce(o.has_regular, false),
  'regular_amount', o.regular_amount,
  'oripa_miss_reward', o.oripa_miss_reward,
  'oripa_qty', coalesce(o.oripa_qty, 0),
  'oripa_amount', coalesce(o.oripa_amount, 0),
  'miss_points', coalesce(o.miss_points, 0),
  'miss_points_awarded', coalesce(o.miss_points_awarded, false),
  'miss_points_awarded_at', o.miss_points_awarded_at,
  'oripa_opened', coalesce(o.oripa_opened, false),
  'oripa_opened_at', o.oripa_opened_at,
  'used_points', o.used_points,
  'earned_points', o.earned_points,
  'points_awarded', o.points_awarded,
  'coupon_id', o.coupon_id,
  'coupon_discount', coalesce(o.coupon_discount, 0),
  'payment_method', coalesce(o.payment_method, 'bank'),
  'payapp_mul_no', o.payapp_mul_no,
  'payapp_pay_type', o.payapp_pay_type,
  'payapp_csturl', o.payapp_csturl,
  'card_paid_at', o.card_paid_at,
  'customer_name', o.customer_name,
  'depositor_name', o.depositor_name,
  'phone', o.phone,
  'postcode', o.postcode,
  'address', o.address,
  'address_detail', o.address_detail,
  'memo', o.memo,
  'user_id', o.user_id,
  'is_member', (o.user_id is not null),
  'expires_at', case when o.status = 'pending_payment'
    then o.created_at + interval '10 minutes'
    else null end,
  'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'product_id', i.product_id,
      'product_name', i.product_name,
      'unit_price', i.unit_price,
      'qty', i.qty,
      'line_total', i.line_total,
      'seat_numbers', coalesce(i.seat_numbers, '{}'::int[])
    ) order by i.id)
    from public.order_items i
    where i.order_id = o.id
  ), '[]'::jsonb)
)
from public.orders o
where o.id = p_id;
$function$;

create or replace function public.get_oripa_live_queue(p_limit integer default 6)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 10);
  v_out   jsonb := '[]'::jsonb;
begin
  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', case
                         when r.name is null or btrim(r.name) = '' then '고객'
                         when char_length(btrim(r.name)) = 1 then left(btrim(r.name), 1) || '*'
                         when char_length(btrim(r.name)) = 2 then left(btrim(r.name), 1) || '*'
                         else left(btrim(r.name), 1)
                              || repeat('*', char_length(btrim(r.name)) - 2)
                              || right(btrim(r.name), 1)
                       end,
               'qty', r.qty,
               'seats', to_jsonb(r.seats),
               'status', case when r.status = 'paid' then 'paid' else 'pending' end,
               'created_at', r.created_at
             )
             order by r.created_at asc
           ),
           '[]'::jsonb
         )
    into v_out
    from (
      select o.customer_name as name,
             o.created_at,
             o.status,
             greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
             coalesce(tk.seats, '{}'::int[]) as seats
        from public.orders o
        left join (
              select order_id,
                     count(*)::int as qty,
                     array_agg(seat_no order by seat_no) as seats
                from public.oripa_tickets
               where order_id is not null
               group by order_id
            ) tk on tk.order_id = o.id
       where o.status in ('pending_payment', 'paid')
         and coalesce(o.oripa_opened, false) = false
         and coalesce(o.admin_hidden, false) = false
         and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       order by o.created_at asc
       limit v_limit
    ) r;

  return v_out;
end;
$function$;

revoke all on function public.get_oripa_live_queue(integer) from public;
grant execute on function public.get_oripa_live_queue(integer) to anon, authenticated;
