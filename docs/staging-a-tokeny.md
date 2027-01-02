# Staging, admin gate, tokeny a zistenia (pred migráciou a nasadením)

Stav: len návrh. Nič sa neaplikovalo, nenasadilo, necommitlo ani nepushlo.

## 1. GitHub Pages a iframe (overené)

- `https://tomistore.sk/moje-pc.html` vracia HTTP 200, `Server: GitHub.com`, Fastly/Varnish cache.
- Odpoveď **neobsahuje** `X-Frame-Options` ani `Content-Security-Policy` / `frame-ancestors`.
- `moje-pc.html` neobsahuje frame-busting skript (`top.location`, `parent.location`, `self !== top`) ani `<meta http-equiv>` bezpečnostné pravidlá.
- Iframe je **same-origin** (`instagram-ai.html` na tej istej doméne), takže aj prípadné budúce prísnejšie hlavičky typicky nechajú `frame-src 'self'` prejsť.
- Riziko: GitHub Pages hlavičky nemožno nastaviť vlastnými, môžu sa však kedykoľvek zmeniť. Preto je to overené len na dnešnej odpovedi.
- Nasadená `instagram-ai.html` zatiaľ neexistuje (HTTP 404) – overenie iframe na produkcii bude možné až po nasadení, a to len po schválení.

**Odporúčanie:** ponechať iframe (same-origin). Ak by sa hlavičky zmenili a iframe prestal fungovať, záložné riešenie je **načítať modul priamo ako sekciu v `moje-pc.html`** (bez iframe), vložením HTML/CSS/JS so scopom `.ig-ai` – to je väčší zásah do existujúceho súboru, preto až po schválení.

## 2. Admin kontrola – dve definície v kóde

| Miesto | Kontrola | Poznámka |
|---|---|---|
| `admin.js` (riadok ~81, `checkUser`) | `user.id === ADMIN_USER_ID` | legacy; porovnanie UUID na klientovi |
| `moje-pc.html` (riadok ~472/501, `authCheck`) | `user.id === ADMIN` | rovnaké UUID, vlastná kópia |
| `admin-bazar.js` (riadok ~88) | `rpc("is_admin")` | už dnes používa is_admin() |
| `ig-admin` Edge Function | `rpc("is_admin")` po `auth.getUser(token)` | nová, server-side |
| RLS `ig_*` tabuľky | `public.is_admin()` | nová |

Zistenia:
- Definícia `public.is_admin()` **nie je v repozitári** (ani v `origin/main`). Existuje len v databáze. Nevieme bez prístupu k DB potvrdiť, čo presne kontroluje (v predchádzajúcej analýze sa uvádzala kontrola roly `admin` v `profiles`).
- Existujúce `moje-pc` a `admin.js` **nekontrolujú** roly v DB – stačí UUID. Ak niekto s týmto UUID nie je v `profiles` ako admin, Instagram modul ho odmietne (scenár D v teste), ale samotná administrácia ho pustí.
- Dve rôzne brány v repe (UUID vs. `is_admin`) sú zdroj nekonzistencie.

**Navrhované zjednotenie (bez zásahu teraz):**
1. Overiť v staging DB, že `is_admin()` vracia `true` pre UUID `149cd8c4-…` a `false` pre bežný účet. Definíciu `is_admin()` najprv prečítať zo staging (kópia schémy z produkcie, len čítanie).
2. Po schválení: do `admin.js` a `moje-pc.html` pridať po `getSession` kontrolu `rpc("is_admin")` **popri** UUID (AND). Tým sa nič nezruší a zlyhá to bezpečne.
3. Až keď je `is_admin()` overené v produkcii pre všetky admin účty, UUID kontrolu odstrániť v samostatnej zmene.
4. Bezpečnosť dát nezávisí od klienta: RLS a Edge Function už používajú len `is_admin()`.

## 3. renderMoneyFlow – pôvodná chyba (overené)

- Existuje v **produkcii** (`tomistore.sk/moje-pc.html`, 136 547 B) aj v `origin/main` (131 433 B). Je to **pôvodná chyba**, nie z integrácie.
- `renderMoneyFlow()` nastavuje `textContent` na `#moneyInStock`, `#moneyReturned`, `#moneyBatches`. V markupe **nie sú** tieto ID (`grep` = 0 výskytov v `origin/main`; v produkcii sa vyskytuje len v JS).
- Volá ju `load()` ako **posledný krok pred** `openPcFromQr()`. Výnimka v `renderMoneyFlow` teda preruší `load()` a **`openPcFromQr()` sa nevykoná**. Toto je reálny dopad na produkcii (QR otvorenie po načítaní), nie len konzolová chyba.
- Integrácia Instagram AI túto funkciu nemení a nevolá ju. Nová navigačná položka iba pridáva `app-page` a iframe.

**Odporúčanie (neopravované):** v samostatnej zmene buď (a) pridať do HTML chýbajúce prvky, alebo (b) v `renderMoneyFlow` ošetriť `null` (`const el=$("moneyInStock"); if(el) el.textContent=...`) a to isté pre ostatné dve ID. Zmena sa má robiť len po schválení, lebo mení existujúci súbor.

## 4. Staging Supabase – postup (bez dotyku produkcie)

Predpoklady: ty vytvoríš projekt; ja nemám a nepotrebujem prístup k produkčnému projektu.

1. Vytvor nový Supabase projekt `tomikon-ig-staging` (iné meno, iný región podľa produkcie). **Nekopíruj** produkčné dáta, použi len testovacie účty.
2. V staging: Authentication → vytvor dva testovacie účty (admin a bežný používateľ). Zapíš si ich UUID **do lokálneho súboru mimo repa**, nie do kódu.
3. V SQL editore staging (ty spustíš, ja dodám presný skript):
   - najprv **kópia definície `is_admin()`** z produkcie (len čítanie `pg_get_functiondef`, spustiť na produkcii iba SELECT – alebo vložiť definíciu ručne po schválení),
   - nastaviť `profiles.role = 'admin'` iba pre testovací admin UUID,
   - aplikovať `supabase/migrations/20270102000000_ig_ai_manager.sql` **iba na staging**,
   - spustiť `supabase/tests/rls/rls_checks.sql` (nahradiť `<TEST_ADMIN_UUID>`, `<TEST_USER_UUID>`; skript beží v transakcii s ROLLBACK).
4. Edge Function: `supabase functions deploy ig-admin --project-ref <staging-ref>` (len staging). Secrets nastaviť podľa kontrolného zoznamu nižšie.
5. Spustiť lokálne `deno test` a integračné testy proti staging URL (s testovacím JWT, nie produkčným).
6. Frontend: lokálne `instagram-ai.html` s `SUPABASE_URL` staging (len lokálne, nie na GitHub Pages).
7. Výsledky zapíšeme do `docs/rls-test-plan.md` a `docs/instagram-ai.md`.

Čo sa dá otestovať na staging:
- RLS: bežný používateľ nevidí `ig_*` dáta, admin áno; INSERT/UPDATE/DELETE cez klienta sú zakázané (okrem povolených update stĺpcov).
- Audit log: UPDATE, DELETE a TRUNCATE sú blokované triggerom.
- Edge Function: 401 bez tokenu, 403 pre bežného používateľa, `publish` vždy 403, rate limit Claude (429), zápis návrhu a kalendára.
- `whoami` a gate v modulu pri reálnom JWT.
- Graph API volania len s testovacím tokenom (čítanie; bez publikovania).

## 5. Kontrolný zoznam: tokeny do Supabase Secrets

Nikdy nevypisovať hodnoty tokenov do terminálu, logov, súborov v repe, chatu ani do JavaScriptu prehliadača.

- [ ] Token `IG_TOKEN` (Instagram System User) a `ANTHROPIC_API_KEY` sú len v lokálnom `.env` mimo repa alebo v správcovi hesiel.
- [ ] Nastaviť **staging** secrets: `supabase secrets set IG_TOKEN ...` a `supabase secrets set ANTHROPIC_API_KEY ...` – príkaz spustí ty, hodnota sa nezapíše do histórie (použi `read -s` alebo vlož z trezora; nepíš ju do súboru).
- [ ] Skontrolovať, že v `.gitignore` sú `.env`, `.env.*`, `drafts/`, `data/`, `logs/`.
- [ ] Nikde nepoužívať `service_role` kľúč v prehliadači. Frontend používa iba publishable kľúč.
- [ ] Po nastavení spustiť `supabase secrets list` (zobrazí len názvy, nie hodnoty).
- [ ] Ak niekedy unikne, token okamžite zrušiť v Meta Business/Anthropic console a vygenerovať nový.
- [ ] Rotácia tokenov: po schválení nastaviť pripomienku (napr. každých 90 dní).
- [ ] Pred produkciou: rovnaký postup, ale s produkčnými secrets až po schválení a po úspešnom staging teste.
- [ ] `ALLOW_WRITES` zostáva `False`, publikovanie a odosielanie správ vypnuté.

## 6. Zhrnutie – čo robiť ty

1. Vytvoriť staging Supabase projekt a poslať mi názvy/ID testovacích účtov (len UUID, nie heslá).
2. Potvrdiť, či chceš pre gate zjednotenie variantu „UUID AND is_admin()“ (odporúčam).
3. Nastaviť secrets na staging sám (hodnoty nedávaj do chatu).
4. Rozhodnúť o oprave `renderMoneyFlow` (odporúčam ošetriť `null`, po schválení).
5. Až po úspešnom staging teste: schváliť migráciu na produkciu, nasadenie Edge Function a commit/push.

Čo sa dá otestovať hneď po vytvorení staging: všetky body v kapitole 4, vrátane RLS, Edge Function a lokálneho UI s reálnym JWT.
