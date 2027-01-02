# TOMIKON – shared development rules

## Shared repository
- Work in `feature/instagram-ai` for the Instagram AI Manager until the owner explicitly approves a merge.
- ChatGPT and Claude Code share this GitHub branch. Before editing, run `git status` and `git fetch origin`; do not overwrite or discard local changes.
- If the remote branch moved, fetch and rebase/merge carefully. Never force-push.
- Keep changes small, reviewable, and committed with clear messages. Do not push unless the owner has approved the push for that work session.

## Production safety
- Do not modify `main`, production Supabase, production secrets, production Edge Functions, or production data without the owner's explicit approval for that exact action.
- Staging Supabase project ref: `rxjvysebcsizuqqihoqd`.
- Production Supabase project ref: `sjhlzllylobreeehziae`.
- Before every database migration, verify the target project ref. Never infer the target from an environment label.
- Do not run `supabase secrets list` or any command that prints secret values. Never request, print, commit, or paste passwords, access/refresh tokens, service-role keys, or Instagram tokens.
- Never put production Instagram credentials into staging.

## Authentication
- The main TOMIKON admin and the embedded Instagram AI tab must use the existing Supabase session. Do not introduce a second login in embedded mode.
- Authorize admins server-side with the existing `public.is_admin()` RPC / Edge Function checks, not a hard-coded user UUID.
- An embedded module must not call `signOut()` when its own request returns 401; that could terminate the parent admin session.
- Fail closed if admin verification fails.

## Instagram safety
- Instagram publishing and sending replies must remain disabled until the owner explicitly approves enabling them.
- Draft generation, review, approval, rejection, and calendar operations must not publish or send anything.
- Keep the audit log append-only and preserve RLS protections.

## Workflow
- Run the relevant automated tests and report exactly what passed and what was not tested.
- Do not claim browser, Instagram API, or production verification unless it was actually performed.
- Keep the annual finance section and other newer `main` changes when preparing a future merge; compare branches first and resolve deliberately.
