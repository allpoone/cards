-- [옵션 A] 디스코드 [주문취소] 알림 완전히 끄기
-- 지금은 "사장님이 관리자 페이지에서 취소했을 때"만 [주문취소]가 갑니다.
-- 이 SQL을 실행하면 그 마저도 보내지 않습니다. (새 주문 · 입금완료 · 적립금 전액결제 알림은 그대로)
-- 여러 번 실행해도 안전합니다 (create or replace).

create or replace function private.oripa_notify(p_message text)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  if p_message like '%[새 주문]%' then
    return;
  end if;
  if p_message like '%[주문취소]%' then
    return;
  end if;
  perform private.notify_discord(p_message);
exception when others then
  null;
end;
$$;

revoke all on function private.oripa_notify(text) from public;
