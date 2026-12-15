-- ============================================================================
-- 49-rps-room-rpc.sql
-- 修复石头剪刀布联机邀请/房间对战写入被 RLS 拦截的问题
--
-- 线上 rps_rooms 的 UPDATE 策略只允许房主（auth.uid() = host_id），
-- 于是被邀请者点击「接受」时写 joined_by 被静默拒绝（0 行受影响），
-- 加入失败；即使加入，guest 出拳（guest_move）、重置、离开也都写不进去。
-- 同时房主的「对手已加入」广播没有任何回执，双方状态不同步。
--
-- 解决方式：保留「只有房主能直接 UPDATE」的收紧策略，把参与者需要的写操作
-- 全部收进 SECURITY DEFINER RPC，并做身份/状态/回合校验：
--   rps_add_invitees  房主在分享页登记受邀人
--   rps_join          被邀请者/房间号加入
--   rps_submit_move   出拳（服务端落库，禁止同回合改拳）
--   rps_reset_round   回合结束清空出拳
--   rps_leave         离开（房客离开时清理 joined_by，避免房间被判满锁死）
--   rps_close         房主关闭房间
--
-- 附带收紧：
--   * 收回 anon 对 rps_rooms 的 SELECT（邀请令牌/出拳记录不再匿名可枚举）
--   * 收回 authenticated 的 DELETE 表级授权（无 DELETE 策略，纯防御纵深）
--   * 补上 clean_expired_rps_rooms 的 authenticated 执行权限
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. 房主登记受邀人
-- ---------------------------------------------------------------------------
create or replace function public.rps_add_invitees(p_code text, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_room   public.rps_rooms%rowtype;
  v_code   text := upper(trim(coalesce(p_code, '')));
  v_ids    uuid[];
  v_merged uuid[];
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_room.host_id <> v_uid then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if v_room.status = 'closed' or v_room.expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  -- 只登记真实存在且不是房主本人的用户
  select array_agg(distinct x) into v_ids
  from unnest(coalesce(p_ids, '{}'::uuid[])) as x
  join public.users u on u.id = x
  where x is not null and x <> v_room.host_id;

  select array_agg(distinct x) into v_merged
  from unnest(coalesce(v_room.invited_users, '{}'::uuid[]) || coalesce(v_ids, '{}'::uuid[])) as x
  where x is not null;

  update public.rps_rooms
     set invited_users = coalesce(v_merged, '{}'::uuid[])
   where code = v_room.code;

  return jsonb_build_object('ok', true, 'count', coalesce(array_length(v_merged, 1), 0));
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. 加入房间（邀请码 12 位 / 房间号 4 位都走这里）
-- ---------------------------------------------------------------------------
create or replace function public.rps_join(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rps_rooms%rowtype;
  v_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_room.host_id = v_uid then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;
  if v_room.status = 'closed' then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if v_room.expires_at < now() then
    update public.rps_rooms set status = 'closed' where code = v_room.code;
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  -- 邀请房间：登记过受邀人时只放行名单内的人；名单为空时由 12 位令牌兜底
  if v_room.invite_only
     and coalesce(array_length(v_room.invited_users, 1), 0) > 0
     and not (v_uid = any(v_room.invited_users)) then
    return jsonb_build_object('ok', false, 'reason', 'not_invited');
  end if;

  if v_room.joined_by is not null and v_room.joined_by <> v_uid then
    return jsonb_build_object('ok', false, 'reason', 'full');
  end if;
  if v_room.joined_by = v_uid and v_room.status = 'playing' then
    return jsonb_build_object('ok', true, 'rejoined', true);
  end if;

  update public.rps_rooms
     set joined_by    = v_uid,
         status       = 'playing',
         host_move    = null,
         guest_move   = null,
         round_status = 'waiting'
   where code = v_room.code;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. 出拳（服务端落库；同回合不能改拳，双方都有记录后置 revealed）
-- ---------------------------------------------------------------------------
create or replace function public.rps_submit_move(p_code text, p_choice text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rps_rooms%rowtype;
  v_code text := upper(trim(coalesce(p_code, '')));
  v_hm   text;
  v_gm   text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;
  if p_choice is null or p_choice not in ('rock', 'paper', 'scissors') then
    return jsonb_build_object('ok', false, 'reason', 'bad_choice');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_room.status = 'closed' then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if v_room.expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;
  if v_room.status <> 'playing' then
    return jsonb_build_object('ok', false, 'reason', 'not_playing');
  end if;
  if v_room.round_status = 'revealed' then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  if v_uid = v_room.host_id then
    if v_room.host_move is not null then
      if v_room.host_move = p_choice then
        return jsonb_build_object('ok', true, 'revealed', v_room.guest_move is not null);
      end if;
      return jsonb_build_object('ok', false, 'reason', 'locked');
    end if;
    v_hm := p_choice;
    v_gm := v_room.guest_move;
  elsif v_uid = v_room.joined_by then
    if v_room.guest_move is not null then
      if v_room.guest_move = p_choice then
        return jsonb_build_object('ok', true, 'revealed', v_room.host_move is not null);
      end if;
      return jsonb_build_object('ok', false, 'reason', 'locked');
    end if;
    v_gm := p_choice;
    v_hm := v_room.host_move;
  else
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  update public.rps_rooms
     set host_move    = v_hm,
         guest_move   = v_gm,
         round_status = case when v_hm is not null and v_gm is not null then 'revealed' else 'waiting' end
   where code = v_room.code;

  return jsonb_build_object('ok', true, 'revealed', v_hm is not null and v_gm is not null);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. 回合重置（双方参与者都可调用；幂等）
-- ---------------------------------------------------------------------------
create or replace function public.rps_reset_round(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rps_rooms%rowtype;
  v_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_uid is distinct from v_room.host_id and v_uid is distinct from v_room.joined_by then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if v_room.status = 'closed' then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  -- 只在已揭晓（或双方都已出拳的历史数据）时清空，避免重置请求覆盖下一回合刚出的拳
  if v_room.round_status = 'revealed'
     or (v_room.host_move is not null and v_room.guest_move is not null) then
    update public.rps_rooms
       set host_move    = null,
           guest_move   = null,
           round_status = 'waiting'
     where code = v_room.code;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. 离开房间（房客离开 → 释放座位回到 waiting；房主离开不动房间）
-- ---------------------------------------------------------------------------
create or replace function public.rps_leave(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rps_rooms%rowtype;
  v_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', true);
  end if;

  if v_uid = v_room.joined_by and v_room.status <> 'closed' then
    update public.rps_rooms
       set joined_by    = null,
           status       = 'waiting',
           host_move    = null,
           guest_move   = null,
           round_status = 'waiting'
     where code = v_room.code;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. 房主关闭房间
-- ---------------------------------------------------------------------------
create or replace function public.rps_close(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_room public.rps_rooms%rowtype;
  v_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'auth');
  end if;

  select * into v_room from public.rps_rooms where upper(code) = v_code for update;
  if not found then
    return jsonb_build_object('ok', true);
  end if;
  if v_room.host_id <> v_uid then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  update public.rps_rooms
     set status       = 'closed',
         joined_by    = null,
         host_move    = null,
         guest_move   = null,
         round_status = 'waiting'
   where code = v_room.code;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. 权限收紧与授权
-- ---------------------------------------------------------------------------
revoke all on function public.rps_add_invitees(text, uuid[]) from public, anon;
revoke all on function public.rps_join(text) from public, anon;
revoke all on function public.rps_submit_move(text, text) from public, anon;
revoke all on function public.rps_reset_round(text) from public, anon;
revoke all on function public.rps_leave(text) from public, anon;
revoke all on function public.rps_close(text) from public, anon;

grant execute on function public.rps_add_invitees(text, uuid[]) to authenticated;
grant execute on function public.rps_join(text) to authenticated;
grant execute on function public.rps_submit_move(text, text) to authenticated;
grant execute on function public.rps_reset_round(text) to authenticated;
grant execute on function public.rps_leave(text) to authenticated;
grant execute on function public.rps_close(text) to authenticated;

revoke all on function public.clean_expired_rps_rooms() from public, anon;
grant execute on function public.clean_expired_rps_rooms() to authenticated;

-- 房间列表不再对匿名开放（页面本身要求登录；令牌与出拳记录不应对匿名可枚举）
revoke select on public.rps_rooms from anon;
revoke delete on public.rps_rooms from authenticated;
drop policy if exists "Anyone can read rps_rooms" on public.rps_rooms;
drop policy if exists rps_select_authed on public.rps_rooms;
create policy rps_select_authed on public.rps_rooms
  for select to authenticated using (true);

commit;
