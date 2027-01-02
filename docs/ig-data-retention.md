# Instagram AI – pravidlá uchovávania a prístupu k osobným údajom

**Stav: NÁVRH na schválenie.** Nič sa neimplementuje, nič sa nemaže. Ide o pravidlá, ktoré treba schváliť pred nasadením. Nie je to právne stanovisko; pred nasadením overte súlad so zákonom o ochrane osobných údajov (GDPR a zákon č. 18/2018 Z. z.).

## 1. Aké osobné údaje vznikajú

| Tabuľka | Údaje | Kto sú dotknuté osoby |
|---|---|---|
| `ig_comments` | ID komentára, **používateľské meno na Instagrame**, **text komentára**, čas, príznak predajnej otázky | Tretie osoby (ľudia, ktorí komentovali cudzí príspevok) |
| `ig_drafts` (typ `comment_reply`) | Kópia textu komentára a používateľského mena, navrhnutá odpoveď | Tretie osoby |
| `ig_audit_log` | ID administrátora, akcia, čas, ID návrhu (**bez textov komentárov**) | Administrátor TOMIKON |
| `ig_insights` | Agregované čísla (sledujúci, dosah, návštevy) | Nie sú osobné údaje |
| `ig_posts` | Vlastné príspevky a popisy | Nie sú osobné údaje (obsah firmy) |
| `ig_drafts` (ostatné typy) | Návrhy textov firmy | Nie sú osobné údaje |

## 2. Účel a minimalizácia

- **Účel:** moderovanie komentárov a návrhy odpovedí zákazníkom. Nie marketingové profilovanie jednotlivcov.
- **Minimalizácia:**
  - Do Claude API sa posiela **iba ID komentára a text** (používateľské meno sa neposiela).
  - Do auditu sa nezapisuje text komentára.
  - Kópia používateľského mena v návrhoch sa používa len na zobrazenie, kto komentoval.

## 3. Navrhované lehoty uchovávania

| Dáta | Lehota | Po uplynutí |
|---|---|---|
| Komentáre bez predajnej otázky (`ig_comments`) | **90 dní** od `fetched_at` | anonymizovať (`username` = NULL, `body` = NULL, ponechať ID a čas pre štatistiku) |
| Komentáre s predajnou otázkou (`flagged_sales = true`) | **180 dní** alebo do uzavretia obchodu, podľa toho čo nastane skôr | rovnaká anonymizácia |
| Návrhy typu `comment_reply` | **30 dní** od vytvorenia | zmazať alebo anonymizovať obsah s menami |
| Ostatné návrhy (texty firmy) | 12 mesiacov | zmazať |
| `ig_insights` (agregáty) | 24 mesiacov | zmazať |
| `ig_audit_log` (bezpečnostný záznam) | 12 mesiacov | zmazať |

Lehoty sú návrh; schváľuje ich prevádzkovateľ (TOMIKON).

## 4. Prístup

- **Kto:** len administrátor podľa `public.is_admin()`. Toto je jediná definícia administrátora. Prístup je vynútený RLS a serverom (Edge Function).
- **Bežný používateľ:** žiadny prístup (overené testami).
- **Anonymný používateľ:** žiadny prístup.
- **Servisný kľúč:** len Edge Function; nikdy v prehliadači ani v repozitári.
- **Tretie strany:** Anthropic (Claude API) dostáva text komentára bez mena. Pred nasadením overte zmluvné podmienky spracovateľa a uveďte to v zásadách ochrany súkromia. Ak je to nepríjemné, AI pre komentáre sa dá vypnúť a použijú sa iba šablóny.
- **Export a zdieľanie:** žiadny automatický export. Kopírovanie do iných systémov len na vyžiadanie a zaznamenané.

## 5. Práva dotknutých osôb

- Žiadosť o prístup, opravu alebo vymazanie vybavuje TOMIKON ručne do 30 dní.
- Vyhľadanie: podľa `username` v `ig_comments` a `ig_drafts`.
- Vymazanie alebo anonymizácia: len po schválení a so záznamom do auditu.

## 6. Mazanie a anonymizácia (ešte neimplementované)

- Odporúčam jednu periodickú úlohu (Supabase cron alebo ručný príkaz), ktorá podľa tabuľky vyššie **anonymizuje** alebo maže staré riadky.
- Implementácia vyžaduje vaše schválenie, pretože mení dáta. Pred prvým spustením urobíte zálohu a spustíte ju najprv na testovacom projekte.
- Mazanie nie je možné z prehliadača (RLS ho zakazuje). Cesta je iba serverová a s auditom.

## 7. Bezpečnostné opatrenia (aktuálny stav)

- RLS na všetkých tabuľkách `ig_`, žiadne DELETE pre prihlásených.
- `ig_audit_log` je append-only vrátane TRUNCATE.
- Odpovede API neobsahujú tajomstvá; chyby sú generické.
- Limit volaní Claude API (`AI_HOURLY_LIMIT`, `AI_DAILY_LIMIT`) chráni pred nadmerným spracovaním.

## 8. Na schválenie

1. Lehoty uchovávania z bodu 3.
2. Postup anonymizácie a jeho spúšťanie (bod 6).
3. Používanie Claude API pre texty komentárov (bod 4) alebo jeho vypnutie pre komentáre.
4. Postup pre žiadosti dotknutých osôb (bod 5).
