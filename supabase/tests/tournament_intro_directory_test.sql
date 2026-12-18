begin;
select no_plan();

create function pg_temp.l4_id(n integer) returns uuid language sql immutable as $$
  select ('a4573000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create temporary table l4_clock as
select (statement_timestamp() at time zone 'Asia/Taipei')::date as today,
       date_trunc('minute', statement_timestamp()) as minute;

insert into auth.users(id) values (pg_temp.l4_id(1));
insert into public.tournaments (id, owner_id, public_slug, name, venue, listed_in_directory)
select pg_temp.l4_id(n), pg_temp.l4_id(1), 'l4-case-' || lpad(n::text, 2, '0'),
       'L4 賽事 ' || n, case when n = 11 then 'L4 河濱%,_)球場' else null end, n <> 13
from generate_series(10, 24) as n;

insert into public.event_days (tournament_id, day_order, day_date, start_minute, end_minute)
select pg_temp.l4_id(f.n), f.day_order, c.today + f.day_offset, 540, 1080
from l4_clock c cross join (values
  (10,1,2), (11,1,1), (11,2,8), (12,1,2), (13,1,1), (14,1,1), (15,1,0), (16,1,-1),
  (17,1,1), (18,1,1), (20,1,0), (21,1,-1), (22,1,1), (23,1,1), (24,1,1)
) as f(n, day_order, day_offset);

update public.tournaments
set is_public = (id <> pg_temp.l4_id(18)),
    published_at = case when id <> pg_temp.l4_id(17) then now() end
where id in (pg_temp.l4_id(10), pg_temp.l4_id(12), pg_temp.l4_id(17), pg_temp.l4_id(18),
  pg_temp.l4_id(19), pg_temp.l4_id(20), pg_temp.l4_id(21));

insert into public.tournament_intros(tournament_id, enabled, hide_at)
select pg_temp.l4_id(n), n <> 23,
       case when n = 16 then minute - interval '2 minutes' else minute + interval '5 days' end
from l4_clock cross join unnest(array[11,12,13,14,15,16,17,18,19,20,21,23,24]) as n;

insert into public.tournament_rules(tournament_id, registration_opens_at, registration_opens_immediately,
                                    registration_closes_at, contacts)
select pg_temp.l4_id(n), case when n = 24 then minute + interval '1 day' end, n <> 24,
       case when n in (14,18) then minute - interval '2 minutes' else minute + interval '4 days' end,
       '[{"name":"私有聯絡資料","phone":"0900000000"}]'::jsonb
from l4_clock cross join unnest(array[11,12,13,14,15,16,17,18,19,20,21,23,24]) as n;

create function pg_temp.l4_codes(period text, opt_in boolean, n integer default 50, skip integer default 0,
                               query_text text default 'L4 賽事') returns text[] language sql as $$
  select coalesce(array_agg(item.value ->> 'code' order by item.position), array[]::text[])
  from jsonb_array_elements(public.list_tournament_directory_v2(p_query => query_text, p_when => period,
    p_limit => n, p_offset => skip, p_include_registration => opt_in) -> 'tournaments')
    with ordinality as item(value, position)
$$;

-- At any UTC hour choose a session calendar that disagrees with Taipei's.
select set_config('TimeZone', case when current_timestamp::date <> today then current_setting('TimeZone')
  when (current_timestamp at time zone 'Etc/GMT+12')::date <> today then 'Etc/GMT+12' else 'Pacific/Kiritimati' end, true)
from l4_clock;

select is(md5(pg_get_functiondef('public.list_tournament_directory_v1(text,text,integer,integer)'::regprocedure)),
  '6cb0cf454d601daf56fa7a24c3601d41', 'v1 function definition matches the exact L3 base');
select isnt(current_date, today, 'fixture exercises the Taipei calendar across a session date boundary') from l4_clock;

select is((select jsonb_build_array(pg_get_userbyid(proowner), prosecdef, provolatile::text, proconfig,
  (select array_agg(pg_get_userbyid(grantee) order by pg_get_userbyid(grantee))
   from aclexplode(p.proacl) where privilege_type = 'EXECUTE' and not is_grantable))
  from pg_proc p where p.oid = function_name::regprocedure),
  '["postgres",true,"s",["search_path=\"\""],["anon","authenticated","postgres"]]'::jsonb,
  function_name || ' has exactly the expected definer, volatility, search path and EXECUTE ACL')
from unnest(array['public.list_tournament_directory_v2(text,text,integer,integer,boolean)',
  'public.get_public_tournament_join_v1(text)', 'public.get_public_tournament_intro_path_v1(uuid,text)']) as function_name;

set local role anon;
select is(pg_temp.l4_codes('upcoming',true), array['l4-case-11','l4-case-10','l4-case-12'],
  'only eligible listed future registration enters upcoming; equal dates use code order');
select is(pg_temp.l4_codes('ongoing',true), array['l4-case-20'], 'still-open published ongoing event stays eligible');
select is(pg_temp.l4_codes('recent',true), array['l4-case-21'], 'still-open published finished event stays eligible');
select is(pg_temp.l4_codes('upcoming',true,1,0), array['l4-case-11'], 'draft registration enters before paging');
select is(pg_temp.l4_codes('upcoming',true,1,1), array['l4-case-10'], 'offset 1 is the first published event');
select is(pg_temp.l4_codes('upcoming',true,1,2), array['l4-case-12'], 'offset 2 has the last event without duplication');
select is(pg_temp.l4_codes('upcoming',true,1,3), array[]::text[], 'offset after the last event is empty');
select is(public.list_tournament_directory_v2('L4 賽事','upcoming',1,0,true)->'nextOffset', '1'::jsonb, 'probe returns next offset');
select is(public.list_tournament_directory_v2('L4 賽事','upcoming',1,2,true)->'nextOffset', 'null'::jsonb, 'final page has null offset');
select is(pg_temp.l4_codes('upcoming',true,1,0,'河濱%,_)'), array['l4-case-11'], 'literal venue search applies before paging');
select is(pg_temp.l4_codes('upcoming',true,1,0,'l4 賽事 11'), array['l4-case-11'], 'name search is case-insensitive');
select is(pg_temp.l4_codes('upcoming',true,50,0,'%'), array['l4-case-11'], 'percent is literal, not a wildcard');
select is(public.list_tournament_directory_v2(p_query => '河濱%,_)', p_when => 'upcoming',
  p_include_registration => true)->'tournaments'->0->>'code', 'l4-case-11',
  'named p_query finds the unpublished open registration by literal venue');
select is(public.list_tournament_directory_v2(p_query => 'l4-no-match', p_when => 'upcoming',
  p_include_registration => true), '{"tournaments":[],"nextOffset":null}'::jsonb,
  'named p_query returns an empty page for an unmatched search');
select is(pg_temp.l4_codes('upcoming',true,50,1000000), array[]::text[], 'maximum offset is accepted');
select is((select array_agg(k order by k) from jsonb_object_keys(
  public.list_tournament_directory_v2('L4 賽事','upcoming',1,0,true)->'tournaments'->0) as k),
  array['code','dates','endDate','introPath','name','registrationOpen','schedulePublished','startDate','status','venue'],
  'directory JSON contains only the public allowlist');
select is((public.list_tournament_directory_v2('河濱%,_)','upcoming',1,0,true)->'tournaments'->0)->'dates',
  jsonb_build_array(to_char((statement_timestamp() at time zone 'Asia/Taipei')::date + 1, 'YYYY-MM-DD'),
    to_char((statement_timestamp() at time zone 'Asia/Taipei')::date + 8, 'YYYY-MM-DD')),
  'dates contains the actual sorted days with the gap preserved');
select is((select jsonb_build_object('tournaments', coalesce(jsonb_agg(
  item - array['dates','introPath','registrationOpen','schedulePublished'] order by n), '[]'::jsonb),
  'nextOffset', public.list_tournament_directory_v2('L4 賽事', period, 1, offset_no, false)->'nextOffset')
  from jsonb_array_elements(public.list_tournament_directory_v2('L4 賽事', period, 1, offset_no, false)->'tournaments')
  with ordinality as x(item,n)), public.list_tournament_directory_v1('L4 賽事',period,1,offset_no),
  format('v2 without registration preserves v1 row and offset at %s/%s', period, offset_no))
from unnest(array['upcoming','ongoing','recent']) as period cross join generate_series(0, 2) as offset_no;

select is(public.get_public_tournament_join_v1('l4-case-10'),
  '{"code":"l4-case-10","name":"L4 賽事 10","introPath":null,"registrationOpen":false,"schedulePublished":true}'::jsonb,
  'published without intro explicitly returns a null link');
select is(public.get_public_tournament_join_v1('l4-case-13'),
  '{"code":"l4-case-13","name":"L4 賽事 13","introPath":"/p/l4-case-13/intro","registrationOpen":true,"schedulePublished":false}'::jsonb,
  'unlisted open draft is available by exact code with only the public allowlist');
select is(public.get_public_tournament_join_v1('l4-case-17')->'schedulePublished','true'::jsonb,
  'is_public without published_at still qualifies for exact board and join access');
select is(public.get_public_tournament_join_v1('l4-case-19')->'schedulePublished','true'::jsonb,
  'published without event days is shareable but never in directory');
select is(public.get_public_tournament_join_v1(code), null::jsonb, 'same null for ' || coalesce(code, 'SQL null'))
from unnest(array['l4-case-14','l4-case-16','l4-case-18','l4-case-22','l4-case-23','l4-case-24',
  'l4-unknown','L4-CASE-13','l4_case_13',' l4-case-13 ',repeat('x',65),null]) as code;
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(12),'l4-case-12'), '/p/l4-case-12/intro',
  'narrow RPC projects the current published match');
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(17),'l4-case-17'), '/p/l4-case-17/intro',
  'narrow RPC uses legacy scoreboard is_public semantics');
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(11),'l4-case-11'), null::text,
  'narrow RPC cannot project an unpublished registration');
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(10),'l4-case-10'), null::text,
  'narrow RPC cannot project a missing intro');
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(17),'l4-case-12'), null::text,
  'a current code belonging to another published intro never matches the board ID');
select is(public.get_public_tournament_intro_path_v1(null,'l4-case-12'), null::text, 'a missing ID never matches');

select throws_ok(sql, '22023', 'invalid_directory_parameters', 'bad parameter is rejected without echoing values: ' || label)
from (values
  ('select public.list_tournament_directory_v2(null)', 'null query'),
  ('select public.list_tournament_directory_v2(repeat(''字'',101))', 'length 101'),
  ('select public.list_tournament_directory_v2(chr(10))', 'control'),
  ('select public.list_tournament_directory_v2(chr(133))', 'C1 control'),
  ('select public.list_tournament_directory_v2(p_when => ''all'')', 'unknown period'),
  ('select public.list_tournament_directory_v2(p_limit => null)', 'null limit'),
  ('select public.list_tournament_directory_v2(p_limit => 0)', 'zero limit'),
  ('select public.list_tournament_directory_v2(p_limit => 51)', 'oversize limit'),
  ('select public.list_tournament_directory_v2(p_offset => -1)', 'negative offset'),
  ('select public.list_tournament_directory_v2(p_offset => 1000001)', 'oversize offset'),
  ('select public.list_tournament_directory_v2(p_include_registration => null)', 'null flag')
) as invalid(sql,label);
reset role;

select ok(not has_function_privilege('service_role', signature, 'EXECUTE'), signature || ' denies service_role')
from unnest(array['public.list_tournament_directory_v2(text,text,integer,integer,boolean)',
  'public.get_public_tournament_join_v1(text)', 'public.get_public_tournament_intro_path_v1(uuid,text)']) as signature;

-- Pin the shared eligibility clock at the exact Taiwan-minute boundaries.
select is((select phase from private.tournament_intro_state_v1(r.tournament_id, r.registration_opens_at - interval '1 second')),
  'upcoming', 'one second before scheduled opening is upcoming')
from public.tournament_rules r where r.tournament_id = pg_temp.l4_id(24);
select ok((select registration_open from private.tournament_intro_state_v1(r.tournament_id, r.registration_opens_at)),
  'scheduled opening is inclusive')
from public.tournament_rules r where r.tournament_id = pg_temp.l4_id(24);
select ok((select registration_open from private.tournament_intro_state_v1(r.tournament_id, r.registration_closes_at + interval '59 seconds')),
  'deadline minute is inclusive even without registration URL')
from public.tournament_rules r where r.tournament_id = pg_temp.l4_id(24);
select is((select phase from private.tournament_intro_state_v1(r.tournament_id, r.registration_closes_at + interval '1 minute')),
  'closed', 'the next minute is closed')
from public.tournament_rules r where r.tournament_id = pg_temp.l4_id(24);
select ok((select "public" from private.tournament_intro_state_v1(i.tournament_id, i.hide_at - interval '1 second')),
  'intro remains visible just before hide_at')
from public.tournament_intros i where i.tournament_id = pg_temp.l4_id(24);
select ok(not (select "public" from private.tournament_intro_state_v1(i.tournament_id, i.hide_at)),
  'intro is hidden at exactly hide_at')
from public.tournament_intros i where i.tournament_id = pg_temp.l4_id(24);

update public.tournament_intros set enabled = false where tournament_id = pg_temp.l4_id(12);
select is(public.get_public_tournament_intro_path_v1(pg_temp.l4_id(12),'l4-case-12'), null::text, 'fresh narrow read after closure');
select is(public.get_public_tournament_join_v1('l4-case-12')->'introPath','null'::jsonb, 'join preserves published summary after closing intro');
update public.tournaments set public_slug = 'l4-current-code' where id = pg_temp.l4_id(11);
select is(public.get_public_tournament_join_v1('l4-case-11'), null::jsonb, 'old code no longer joins');
select is(public.get_public_tournament_join_v1('l4-current-code')->>'introPath', '/p/l4-current-code/intro', 'replacement code joins');

select * from finish();
rollback;
