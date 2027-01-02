-- =============================================================
-- RLS kontroly pre Instagram AI Manager (ig_ tabuľky)
--
-- ⚠ SPUSTITE IBA V TESTOVACOM SUPABASE PROJEKTE. Nikdy nie v produkcii.
--
-- Pred spustením v SQL editore nahraďte DVA placeholdery skutočnými UUID
-- testovacích účtov (vytvorte ich v testovacom projekte):
--   <TEST_ADMIN_UUID>  – účet s rolou 'admin' v profiles
--   <TEST_USER_UUID>   – bežný účet (role 'user' alebo bez profilu)
--
-- Skript beží v jednej transakcii a končí ROLLBACK-om: nezanechá žiadne dáta.
-- Ak niektorý test zlyhá, skript vypíše chybu a nič sa nezmení.
-- =============================================================

begin;

-- 0) Predpoklady testovacích účtov
do $$
declare
  a uuid := '<TEST_ADMIN_UUID>';
  u uuid := '<TEST_USER_UUID>';
begin
  if not exists (select 1 from public.profiles where id = a and role = 'admin') then
    raise exception 'PREDPOKLAD: <TEST_ADMIN_UUID> musí byť admin v profiles';
  end if;
  if exists (select 1 from public.profiles where id = u and role = 'admin') then
    raise exception 'PREDPOKLAD: <TEST_USER_UUID> nesmie byť admin';
  end if;
  raise notice 'OK predpoklady';
end $$;

-- 1) Testovacie dáta (vkladá vlastník tabuliek, server-side cesta)
do $$
begin
  insert into public.ig_drafts (id, kind, title, content)
    values ('00000000-0000-4000-8000-0000000000d1', 'caption', 'RLS test návrh', '{"popis":"x"}');
  insert into public.ig_calendar (draft_id, day_date, kind, topic)
    values ('00000000-0000-4000-8000-0000000000d1', '2027-03-01', 'Reel', 'RLS test');
  insert into public.ig_comments (id, media_id, username, body)
    values ('rls-c1', 'rls-m1', 'testuser', 'RLS test komentár');
  insert into public.ig_insights (followers) values (1);
  insert into public.ig_posts (id, media_type) values ('rls-m1', 'VIDEO');
end $$;

-- Pomocná funkcia na prepnutie do roly prihláseného používateľa
-- (rola authenticated + JWT claim sub), potom späť.

-- 2) Admin vidí dáta
do $$
declare n int;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '<TEST_ADMIN_UUID>', true);
  select count(*) into n from public.ig_drafts where id = '00000000-0000-4000-8000-0000000000d1';
  if n <> 1 then raise exception 'FAIL: admin nevidí návrh (n=%)', n; end if;
  reset role;
  raise notice 'PASS admin číta návrhy';
end $$;

-- 3) Bežný používateľ nevidí žiadne ig_ dáta
do $$
declare n int; t text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '<TEST_USER_UUID>', true);
  foreach t in array array['ig_drafts','ig_calendar','ig_comments','ig_insights','ig_posts','ig_audit_log'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then raise exception 'FAIL: bežný používateľ vidí % riadkov v %', n, t; end if;
  end loop;
  reset role;
  raise notice 'PASS bežný používateľ nevidí ig_ dáta';
end $$;

-- 4) Bežný používateľ nemôže schváliť návrh
do $$
declare n int;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '<TEST_USER_UUID>', true);
  update public.ig_drafts set status = 'APPROVED' where id = '00000000-0000-4000-8000-0000000000d1';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: bežný používateľ zmenil návrh'; end if;
  reset role;
  raise notice 'PASS bežný používateľ nemení návrhy';
end $$;

-- 5) Nikto z prihlásených nemôže zmeniť obsah ani published
do $$
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '<TEST_ADMIN_UUID>', true);
  begin
    -- decided_by = auth.uid() je nastavené, aby RLS nebola jediným dôvodom zamietnutia;
    -- test tak overuje stĺpcový grant (obsah sa nesmie meniť ani pri správnom rozhodnutí).
    update public.ig_drafts set content = '{"x":1}', decided_by = auth.uid(), decided_at = now()
      where id = '00000000-0000-4000-8000-0000000000d1';
    raise exception 'FAIL: admin zmenil obsah návrhu';
  exception when insufficient_privilege then null; end;
  begin
    update public.ig_drafts set published = true where id = '00000000-0000-4000-8000-0000000000d1';
    raise exception 'FAIL: admin označil návrh ako publikovaný';
  exception when insufficient_privilege or check_violation then null; end;
  reset role;
  raise notice 'PASS obsah a published sa z prehliadača nedajú meniť';
end $$;

-- 6) Žiadne mazanie z prehliadača (ani pre admina)
do $$
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '<TEST_ADMIN_UUID>', true);
  begin
    delete from public.ig_drafts where id = '00000000-0000-4000-8000-0000000000d1';
    raise exception 'FAIL: admin zmazal návrh';
  exception when insufficient_privilege then null; end;
  reset role;
  raise notice 'PASS mazanie je zakázané';
end $$;

-- 7) Anonymný používateľ nemá žiadny prístup
do $$
begin
  set local role anon;
  begin
    perform 1 from public.ig_drafts;
    raise exception 'FAIL: anonymný používateľ čítal ig_drafts';
  exception when insufficient_privilege then null; end;
  reset role;
  raise notice 'PASS anonym nemá prístup';
end $$;

-- 8) Audit log je append-only aj pre vlastníka (server): UPDATE, DELETE aj TRUNCATE
do $$
begin
  insert into public.ig_audit_log (action, target) values ('rls_test', 'x');
  begin
    update public.ig_audit_log set action = 'x' where action = 'rls_test';
    raise exception 'FAIL: audit log sa dá upraviť';
  exception when others then
    if sqlerrm not like '%append-only%' then raise; end if;
  end;
  begin
    delete from public.ig_audit_log where action = 'rls_test';
    raise exception 'FAIL: audit log sa dá mazať';
  exception when others then
    if sqlerrm not like '%append-only%' then raise; end if;
  end;
  begin
    truncate public.ig_audit_log;
    raise exception 'FAIL: audit log sa dá vyprázdniť (TRUNCATE)';
  exception when others then
    if sqlerrm not like '%append-only%' then raise; end if;
  end;
  raise notice 'PASS audit log je append-only (UPDATE, DELETE, TRUNCATE)';
end $$;

-- 9) Kalendár: dva návrhy môžu mať ten istý deň
do $$
begin
  insert into public.ig_drafts (id, kind, title, content)
    values ('00000000-0000-4000-8000-0000000000d2', 'calendar', 'RLS kal 2', '{}');
  insert into public.ig_calendar (draft_id, day_date, kind, topic)
    values ('00000000-0000-4000-8000-0000000000d2', '2027-03-01', 'Reel', 'RLS kal 2');
  raise notice 'PASS dva kalendáre môžu mať ten istý deň';
end $$;

rollback;
