# Plán testovania RLS na testovacom Supabase projekte

**Stav: PLÁN.** Nič z tohto sa zatiaľ nespustilo v žiadnom Supabase projekte. Každý krok, ktorý mení databázu, vyžaduje vaše schválenie.

## Pravidlá

1. **Iba testovací projekt.** Produkčná databáza sa nesmie použiť ani na čítanie testov.
2. **Žiadne produkčné dáta.** Testovacie dáta sa vkladajú len v transakcii, ktorá sa vráti (`ROLLBACK`).
3. **Produkčné politiky sa nemenia.** Test len číta `pg_policies` a `information_schema`.
4. **Migrácia sa nesmie aplikovať na produkciu** bez samostatného schválenia po úspešnom teste.

## Krok 1 – Vytvoriť testovací projekt (schválenie potrebné)

- Nový Supabase projekt „tomikon-ig-test“ (alebo vetva databázy, ak je k dispozícii).
- Skopírovať schému z produkcie **iba štruktúru** (tabuľky, funkcie `is_admin()`, politiky, bez dát). Keďže sa schéma produkcie nedá čítať z repozitára, použite `pg_dump --schema-only` v testovacom projekte alebo pracujte s existujúcim SQL exportom.
- Vytvoriť dva účty:
  - `test-admin@…` a v tabuľke `profiles` nastaviť `role = 'admin'`,
  - `test-user@…` bez admin roly.
- Zapísať ich UUID (nie heslá) pre placeholdery.

## Krok 2 – Snímka pred migráciou (baseline)

Spustiť v testovacom projekte a uložiť výstup:

```sql
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public' order by tablename, policyname;

select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' order by table_name, grantee, privilege_type;
```

Tento výstup slúži na dôkaz, že **existujúce tabuľky sa nezmenili** po migrácii (porovnáva sa pred/po).

## Krok 3 – Aplikovať migráciu (iba v testovacom projekte, po schválení)

- `supabase/migrations/20270102000000_ig_ai_manager.sql`.
- Očakávané: žiadna zmena existujúcich tabuliek, politík ani grantov okrem nových `ig_` objektov.

## Krok 4 – Porovnanie po migrácii

- Znovu spustiť snímku z kroku 2.
- **Kritérium:** rozdiel obsahuje iba riadky s `ig_`. Akákoľvek zmena v iných tabuľkách = zastaviť a nahlásiť.

## Krok 5 – Automatické RLS kontroly

- Súbor `supabase/tests/rls/rls_checks.sql`.
- V SQL editore nahradiť `<TEST_ADMIN_UUID>` a `<TEST_USER_UUID>` skutočnými UUID testovacích účtov.
- Skript beží v transakcii a končí `ROLLBACK`. Ak niektorý test zlyhá, chyba sa vypíše a nič sa neuloží.
- **Overené lokálne** (PGlite so stubmi): skript prešiel a zámerne povolená chyba (`grant update (content)`) bola zachytená. Skutočný Supabase sa ešte netestoval.

## Krok 6 – Kontrola z pohľadu klienta (skutočné JWT)

Pre každý účet získať prístupový token (prihlásením cez testovací e-mail, nie produkčný) a volať REST API testovacieho projektu:

| Účet | Operácia | Očakávaný výsledok |
|---|---|---|
| anonym (anon kľúč, bez JWT) | `GET /rest/v1/ig_drafts` | prázdne pole alebo 401 |
| bežný používateľ | `GET /rest/v1/ig_drafts` | `[]` |
| bežný používateľ | `PATCH /rest/v1/ig_drafts?id=eq.…` so `status` | 0 riadkov |
| bežný používateľ | `DELETE /rest/v1/ig_drafts` | 401/403 |
| admin | `GET /rest/v1/ig_drafts` | návrhy |
| admin | `PATCH` so `content` | chyba (stĺpec nie je povolený) |
| admin | `PATCH` so `published = true` | chyba |
| admin | `DELETE` | chyba |
| admin | `PATCH /rest/v1/ig_audit_log` | chyba (append-only) |

## Krok 7 – Edge Function na testovacom projekte

- Nasadiť `ig-admin` do testovacieho projektu s testovacími tajomstvami (`IG_TOKEN` len ak je bezpečný testovací token, inak nechať prázdny).
- Spustiť testy volaním s JWT testovacích účtov:
  - `GET /whoami` pre admina → `admin: true`; pre bežného používateľa → `admin: false`,
  - `GET /status` bez JWT → 401,
  - `POST /publish` → 403 a záznam v `ig_audit_log`,
  - `POST /calendar` s testovacím admin účtom → 30 riadkov; druhé volanie → ďalších 30 riadkov (žiadne tiché zahodenie),
  - prekročenie `AI_HOURLY_LIMIT` → 429.
- Ak `ANTHROPIC_API_KEY` nie je v testovacom projekte nastavený, šablóny sa použijú a test neprebehne voči Claude.

## Krok 8 – Dôkazy a zhrnutie

Uložiť do `docs/rls-test-results/` (bez tajomstiev a bez UUID produkcie):

- výstup kroku 2 a kroku 4 (porovnanie),
- výstup `rls_checks.sql` (PASS/FAIL riadky),
- tabuľku výsledkov kroku 6 a 7.

## Kritériá prijatia

- Všetky kontroly PASS.
- Krok 4: žiadna zmena mimo `ig_` objektov.
- Žiadny testovací účet nemá prístup k `ig_` dátam ako bežný používateľ.
- Publikovanie vracia 403 a zapíše audit.

## Pred produkciou (samostatné schválenie)

Až po úspešnom teste: aplikovať migráciu na produkciu, nasadiť funkciu, nastaviť tajomstvá a až potom pridať odkaz do `moje-pc.html`.
