-- ─────────────────────────────────────────────────────────────
-- ALL PO ONE — 관리자 주문 목록에 회원 아이디·이름·닉네임 추가
--   목적: 주문 카드의 '적립 완료 / 적립 예정' 앞에
--         회원이면 아이디, 비회원이면 '회원'을 표시하기 위한 값 내려주기
--
--   변경: public.admin_list_orders 가 주문 JSON 에 아래 3개 필드를 더해 줍니다.
--         · member_username : 아이디 (raw_user_meta_data.username → 이메일 앞부분)
--         · member_name     : 이름   (profiles.name → raw_user_meta_data.name)
--         · member_nickname : 닉네임 (profiles.nickname → raw_user_meta_data.apo_nickname)
--         비회원 주문(user_id 없음)은 세 값 모두 빈 문자열('')입니다.
--
--   그 밖의 반환 필드·정렬(created_at desc)·limit 300·권한·PIN 체크는
--   기존 정의를 그대로 유지합니다. (order_json 결과 위에 필드만 덧붙임)
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_list_orders(p_pin text DEFAULT NULL::text, p_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_result jsonb;
begin
  perform private.assert_admin(p_pin);

  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             public.order_json(o.id) || jsonb_build_object(
               'prize_note', coalesce(o.prize_note, ''),
               'member_username', coalesce(o.member_username, ''),
               'member_name', coalesce(o.member_name, ''),
               'member_nickname', coalesce(o.member_nickname, '')
             )
             order by o.created_at desc
           ),
           '[]'::jsonb
         )
    into v_result
    from (
      select o.id,
             o.created_at,
             coalesce(o.prize_note, '') as prize_note,
             coalesce(
               nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), '')), ''),
               nullif(split_part(coalesce(u.email, ''), '@', 1), '')
             ) as member_username,
             coalesce(
               nullif(btrim(coalesce(p.name, '')), ''),
               nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'name'), '')), '')
             ) as member_name,
             coalesce(
               nullif(btrim(coalesce(p.nickname, '')), ''),
               nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')
             ) as member_nickname
        from public.orders o
        left join auth.users u on u.id = o.user_id
        left join public.profiles p on p.id = o.user_id
       where (p_status is null or p_status = '' or o.status = p_status)
       order by o.created_at desc
       limit 300
    ) o;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

grant execute on function public.admin_list_orders(text, text) to anon, authenticated;
