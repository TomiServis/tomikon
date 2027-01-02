-- Explicit privileges required by the Instagram AI Edge Function.
-- The service role bypasses RLS, but still needs table/sequence privileges.
-- Keep the audit log append-only and do not grant browser roles any write access.

grant select, insert on public.ig_drafts to service_role;
grant update (status, decided_at) on public.ig_drafts to service_role;

grant insert on public.ig_calendar to service_role;
grant insert on public.ig_insights to service_role;
grant insert on public.ig_comments to service_role;

grant select, insert on public.ig_audit_log to service_role;
grant usage on sequence public.ig_insights_id_seq, public.ig_audit_log_id_seq to service_role;
