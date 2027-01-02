# Instagram AI – integrácia do TOMIKON administrácie

Vetva: `feature/instagram-ai` (od `origin/main`). **Nie je nasadená.** Produkcia, `moje-pc.html` a existujúce tabuľky sa nemenia.

## Čo je v tejto vetve

| Súbor | Účel |
|---|---|
| `supabase/migrations/20270102000000_ig_ai_manager.sql` | Nové tabuľky `ig_posts`, `ig_insights`, `ig_comments`, `ig_drafts`, `ig_calendar`, `ig_audit_log`, RLS, práva, append-only audit |
| `supabase/functions/ig-admin/index.ts` | Edge Function – jediný serverový vstup (overenie admina, Instagram, Claude, zápisy) |
| `supabase/functions/ig-admin/lib.ts` | Čisté pomocné funkcie (validácia, šablóny, CORS, redakcia) |
| `supabase/functions/ig-admin/lib.test.ts` | Unit testy (10) |
| `supabase/functions/ig-admin/integration.test.ts` | Integračné testy funkcie s falošným Supabase (1 test, 12 kontrol) |
| `instagram-ai.html`, `instagram-ai.js`, `instagram-ai.css` | Samostatná stránka administrácie (responzívna) |
| `docs/instagram-ai.md` | Tento dokument |

**Neupravené:** `moje-pc.html`, `moje-pc-sw.js`, `admin*.js`, `is_admin()`, všetky existujúce tabuľky a bucket.

## Bezpečnostný model

- **Tajné kľúče** (`IG_TOKEN`, `ANTHROPIC_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) sú iba v Supabase Secrets. Prehliadač ich nikdy nedostane; stránka obsahuje len verejný `sb_publishable_` kľúč, rovnaký ako existujúca administrácia.
- **Overenie admina na serveri:** Edge Function overí JWT (`auth.getUser`) a zavolá existujúcu `is_admin()`. Klientská kontrola je len UX.
- **RLS:** anonymní používatelia nemajú nič; prihlásení len `SELECT`, administrátor môže meniť iba stĺpce rozhodnutia (`status`, `decided_at`, `decided_by`; kalendár `status`). Žiadne `DELETE`.
- **Publikovanie je vypnuté na 3 úrovniach:** (1) endpoint `/publish` vždy vráti 403, (2) `ig_drafts.published` má `CHECK (published = false)`, (3) Graph publish kód v projekte neexistuje.
- **Audit:** každé rozhodnutie a pokus o publikovanie sa zapíše do `ig_audit_log`, ktorý je append-only (trigger blokuje UPDATE/DELETE aj pre server).
- **CORS:** len pôvody v `ALLOWED_ORIGINS`.
- **Chyby:** odpovede obsahujú generické správy; tajomstvá sa redigujú.

## Výsledky testov (overené, po opravách 2027-01-02)

| Sada | Výsledok |
|---|---|
| SQL migrácia v Postgrese (PGlite, so stubmi `auth`/`is_admin`) | **19 / 19** |
| RLS skript `supabase/tests/rls/rls_checks.sql` (PGlite, lokálne) | **PASS** (+ negatívny test: zámerne povolené právo bolo zachytené) |
| Unit testy `lib.ts` (Deno) | **10 / 10** |
| Integračné testy Edge Function (Deno + falošný Supabase) | **prešlo** (autorizácia, whoami, kalendár 30 dní a zlyhanie zápisu, limit AI 429, publish 403, PATCH len rozhodnutia, 503, 404) |
| Typová kontrola `index.ts` a integračného testu (`deno check`) | **OK** |
| UI testy v Chrome (headless) | **11 / 11** (pred poslednou úpravou whoami; treba zopakovať) |

Testy sú mimo produkcie; žiadny test nevolal skutočný Instagram, Anthropic ani produkčný Supabase.

**Nevyskúšané:** prihlásená časť UI (galéria, kalendár) v reálnom Supabase – vyžaduje administrátorský účet; a samotné nasadenie Edge Function.

## Nasadenie (spustí administrátor po schválení)

1. **Preskúmať SQL** `supabase/migrations/20270102000000_ig_ai_manager.sql`.
2. **Aplikovať migráciu** (Supabase SQL editor alebo `supabase db push`). Nemení existujúce objekty.
3. **Nastaviť tajomstvá** (v termináli, hodnoty nevkladajte do chatu ani do súborov):
   ```
   supabase secrets set IG_TOKEN=<token> IG_ACCOUNT_ID=17841454995300541 \
     ANTHROPIC_API_KEY=<kľúč> ALLOWED_ORIGINS=https://tomistore.sk
   ```
   `IG_AI_MODEL` je voliteľné (predvolené `claude-sonnet-5-6`).
4. **Nasadiť funkciu:** `supabase functions deploy ig-admin`.
5. **Pridať odkaz** do `moje-pc.html` až po schválení (ide o jeden riadok navigácie).
6. Na lokálne testovanie stránky doplňte do `ALLOWED_ORIGINS` aj `http://127.0.0.1:8899`.

## Spustenie testov

```
# SQL (vyžaduje @electric-sql/pglite mimo repozitára)
node test-ig-schema.mjs
# Deno testy
cd supabase/functions/ig-admin
deno test lib.test.ts
deno test -A integration.test.ts
```

## Známe obmedzenia a otvorené body

- **`ig_posts` sa zatiaľ nepopulujú** (tabuľka je pripravená; dashboard ukladá iba snímky `ig_insights`).
- **Rate limit Claude API** je implementovaný (`AI_HOURLY_LIMIT`, `AI_DAILY_LIMIT`, počítané z `ig_audit_log`). Časť, ktorá číta počet z hlavičky, je overená len čiastočne (v testoch je limit 0).
- **Odpovede na komentáre** bez `ANTHROPIC_API_KEY` sú všeobecné šablóny.
- **Oprávnenia tokenu:** `pages_messaging` a `pages_manage_metadata` stále chýbajú, takže správy cez stránku nebudú fungovať.
- **Token** je teraz v používateľských premenných Windows; pri nasadení ho presuňte do Supabase Secrets a zvážte jeho rotáciu.
- **Existujúci generátor** v `admin.js` (šablóny, tabuľka `ai_posts`) zostáva nedotknutý a bežia vedľa seba.
- **Vizuál prihlásenej časti** zatiaľ nebol overený v prehliadači (len prihlasovacia obrazovka).
- **Python CLI** (`C:\Users\panci\instagram-ai-manager`) zostáva samostatným lokálnym nástrojom.
