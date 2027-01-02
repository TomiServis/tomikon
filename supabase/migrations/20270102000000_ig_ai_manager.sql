-- =============================================================
-- Instagram AI Manager – nové tabuľky (prefix ig_)
-- Nemení existujúce tabuľky, funkcie ani politiky (is_admin() sa nepoužíva na úpravu).
-- JEDINÁ definícia administrátora pre túto funkciu: public.is_admin() (rola v profiles).
-- Používa ju RLS aj Edge Function (rpc "is_admin") aj frontend (cez endpoint /whoami).
-- Pevne zadané ADMIN_USER_ID v admin.js je starý gate, ktorý sa touto zmenou nemení.
-- Zápisy do ig_posts / ig_insights / ig_comments robí iba server (Edge Function, service role).
-- Administrátor z prehliadača môže čítať všetko a schvaľovať/zamietať návrhy.
-- Publikovanie je na úrovni databázy zakázané (ig_drafts.published musí byť vždy false).
-- =============================================================

-- ---------- Tabuľky ----------

create table if not exists public.ig_posts (
  id              text primary key,             -- Instagram media ID
  media_type      text not null,
  caption         text,
  permalink       text,
  posted_at       timestamptz,
  like_count      integer not null default 0,
  comments_count  integer not null default 0,
  reach           integer,
  saved           integer,
  shares          integer,
  fetched_at      timestamptz not null default now()
);

create table if not exists public.ig_insights (
  id                bigserial primary key,
  captured_at       timestamptz not null default now(),
  followers         integer,
  reach_28d         integer,
  profile_views     integer,
  accounts_engaged  integer
);

create table if not exists public.ig_comments (
  id             text primary key,              -- Instagram comment ID
  media_id       text not null,
  username       text,
  body           text,
  commented_at   timestamptz,
  flagged_sales  boolean not null default false,
  fetched_at     timestamptz not null default now()
);

create table if not exists public.ig_drafts (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in
                 ('caption','daily_post','reel_idea','calendar','weekly_plan','comment_reply','campaign')),
  status       text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED')),
  title        text not null,
  content      jsonb not null,
  published    boolean not null default false check (published = false),  -- publikovanie je vypnuté
  created_at   timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid
);

-- Jeden riadok = jeden deň v jednom kalendárnom návrhu (draft_id).
-- Každý nový kalendár má vlastné riadky; prekrývajúce sa dátumy medzi návrhmi sú povolené,
-- v rámci jedného návrhu nie sú povolené duplicity. Nič sa neprepisuje ani nezahadzuje.
create table if not exists public.ig_calendar (
  id           uuid primary key default gen_random_uuid(),
  draft_id     uuid not null references public.ig_drafts(id),
  day_date     date not null,
  kind         text not null,
  topic        text not null,
  body         text,
  status       text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED')),
  created_at   timestamptz not null default now(),
  constraint ig_calendar_one_per_day_per_draft unique (draft_id, day_date)
);

create table if not exists public.ig_audit_log (
  id        bigserial primary key,
  at        timestamptz not null default now(),
  actor     uuid,
  action    text not null,
  target    text,
  details   jsonb
);

-- ---------- Ochrana: audit log je len na pridávanie ----------

create or replace function public.ig_audit_log_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'ig_audit_log je len na pridávanie (append-only)';
end;
$$;

drop trigger if exists ig_audit_log_no_change on public.ig_audit_log;
create trigger ig_audit_log_no_change
  before update or delete on public.ig_audit_log
  for each row execute function public.ig_audit_log_append_only();

-- TRUNCATE neaktivuje row-level triggery, preto je potrebný samostatný statement-level trigger.
drop trigger if exists ig_audit_log_no_truncate on public.ig_audit_log;
create trigger ig_audit_log_no_truncate
  before truncate on public.ig_audit_log
  for each statement execute function public.ig_audit_log_append_only();

-- ---------- RLS ----------

alter table public.ig_posts     enable row level security;
alter table public.ig_insights  enable row level security;
alter table public.ig_comments  enable row level security;
alter table public.ig_drafts    enable row level security;
alter table public.ig_calendar  enable row level security;
alter table public.ig_audit_log enable row level security;

-- Práva na úrovni tabuliek (explicitne, nespoliehame sa na default privileges Supabase):
-- anon nemá nič; authenticated iba čítanie a zápis do stĺpcov rozhodnutia.
revoke all on public.ig_posts, public.ig_insights, public.ig_comments,
              public.ig_drafts, public.ig_calendar, public.ig_audit_log
  from anon, authenticated;

grant select on public.ig_posts, public.ig_insights, public.ig_comments,
                public.ig_drafts, public.ig_calendar, public.ig_audit_log
  to authenticated;
-- Iba stĺpce rozhodnutia; obsah, published a ostatné polia sa meniť nedajú.
grant update (status, decided_at, decided_by) on public.ig_drafts to authenticated;
grant update (status) on public.ig_calendar to authenticated;

-- Čítanie: iba administrátor (existujúca funkcia is_admin()).
create policy ig_posts_admin_select     on public.ig_posts     for select to authenticated using (public.is_admin());
create policy ig_insights_admin_select  on public.ig_insights  for select to authenticated using (public.is_admin());
create policy ig_comments_admin_select  on public.ig_comments  for select to authenticated using (public.is_admin());
create policy ig_drafts_admin_select    on public.ig_drafts    for select to authenticated using (public.is_admin());
create policy ig_calendar_admin_select  on public.ig_calendar  for select to authenticated using (public.is_admin());
create policy ig_audit_admin_select     on public.ig_audit_log for select to authenticated using (public.is_admin());

-- Administrátor môže meniť iba rozhodnutie o návrhu (schválenie / zamietnutie) a kalendár.
-- decided_by sa musí zhodovať s auth.uid() prihláseného administrátora: aj priame PostgREST
-- volanie nemôže zapísať cudzie UUID ani NULL (WITH CHECK platí pre nový riadok).
create policy ig_drafts_admin_decide on public.ig_drafts for update to authenticated
  using (public.is_admin())
  with check (public.is_admin() and published = false and decided_by = auth.uid());
create policy ig_calendar_admin_decide on public.ig_calendar for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Index na časté filtre podľa media_id. (Index na ig_calendar(draft_id) nie je potrebný:
-- ig_calendar_one_per_day_per_draft už indexuje (draft_id, day_date).)
create index if not exists ig_comments_media_id_idx on public.ig_comments (media_id);

-- Žiadna politika pre INSERT/DELETE pre authenticated: vkladanie robí server (service role),
-- mazanie nie je možné nikomu z prehliadača. Nič sa nemaže.
