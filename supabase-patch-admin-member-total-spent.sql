-- [회원 관리] 회원 카드에 '총 결제금액(total_spent)' 표시
-- admin_list_member_points 응답에 회원별 누적 결제금액을 더합니다.
-- 누적 결제금액 = 결제가 끝난 주문의 실결제 금액 합계(sum(total_amount))
--   대상 상태: paid(입금완료) / opened(개봉완료) / preparing(발송준비중) / shipped(발송완료)
--   사장님 페이지 [주문 관리] 상단 '확정 매출 합계'와 같은 기준입니다. (입금대기·취소 제외)
-- 기존 응답 필드와 등급·적립률 계산은 그대로이고 total_spent 만 추가됩니다.
-- ※ 자동등업 기준(private.member_paid_total)은 지금처럼 paid·shipped 만 셉니다. 그 로직은 건드리지 않았습니다.

create or replace function public.admin_list_member_points(
  p_query text default null,
  p_limit integer default 100,
  p_pin   text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'auth', 'pg_temp'
as $fn$
declare
  v_q      text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_list   jsonb;
begin
  perform private.assert_admin(p_pin);

  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', x.id, 'username', x.username, 'name', x.name, 'nickname', x.nickname,
           'phone', x.phone, 'balance', x.balance, 'joined_at', x.created_at,
           'member_grade', x.member_grade, 'card_point_rate', x.card_point_rate,
           'total_spent', x.total_spent
         ) order by x.created_at desc), '[]'::jsonb)
    into v_list
    from (
      select u.id,
             coalesce(nullif(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), ''),
                      split_part(coalesce(u.email, ''), '@', 1)) as username,
             coalesce(nullif(btrim(coalesce(p.name, '')), ''),
                      jsonb_extract_path_text(u.raw_user_meta_data, 'name')) as name,
             coalesce(nullif(btrim(coalesce(p.nickname, '')), ''),
                      nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')) as nickname,
             coalesce(nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
                      nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')) as phone,
             coalesce(w.balance, 0) as balance,
             u.created_at,
             coalesce(p.member_grade, 'bronze') as member_grade,
             p.card_point_rate as card_point_rate,
             coalesce((select sum(o.total_amount) from public.orders o
                        where o.user_id = u.id
                          and o.status in ('paid', 'opened', 'preparing', 'shipped')), 0)::bigint as total_spent
        from auth.users u
        left join public.profiles p on p.id = u.id
        left join public.point_wallets w on w.user_id = u.id
       where v_q is null
          or coalesce(u.email, '') ilike '%' || v_q || '%'
          or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), '') ilike '%' || v_q || '%'
          or coalesce(p.name, '') ilike '%' || v_q || '%'
          or coalesce(p.nickname, '') ilike '%' || v_q || '%'
          or (length(v_digits) not between 0 and 2
              and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
          or regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits
       order by u.created_at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
    ) x;

  return coalesce(v_list, '[]'::jsonb);
end;
$fn$;

notify pgrst, 'reload schema';
