// Supabase Edge Function: ig-admin
// Jediný serverový vstup pre Instagram AI Manager. Tajné kľúče (IG_TOKEN, ANTHROPIC_API_KEY)
// sú iba v Supabase Secrets a nikdy sa nevracajú do prehliadača.
// Publikovanie a odosielanie správ je natvrdo vypnuté (endpoint vždy vráti 403).
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  calendarDates, corsHeaders, hashtagsFor, isSalesQuestion, isUuid, pickReelIdeas,
  redact, templateCaption, validateDecision, validateKind, validateTopic, ValidationError,
} from "./lib.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const SUPABASE_URL = env("SUPABASE_URL");
const ANON_KEY = env("SUPABASE_ANON_KEY");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const IG_TOKEN = env("IG_TOKEN");
const IG_ACCOUNT_ID = env("IG_ACCOUNT_ID");
const ANTHROPIC_KEY = env("ANTHROPIC_API_KEY");
const AI_MODEL = env("IG_AI_MODEL") || "claude-sonnet-5-6";
const GRAPH = "https://graph.facebook.com/v21.0";
const ALLOWED_ORIGINS = env("ALLOWED_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean);
const SECRETS = [IG_TOKEN, ANTHROPIC_KEY, SERVICE_KEY];

function json(status: number, body: unknown, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
               ...corsHeaders(origin, ALLOWED_ORIGINS) },
  });
}

function fail(status: number, msg: string, origin: string | null): Response {
  return json(status, { chyba: msg }, origin);
}

// ---------- Graph API (len čítanie, okrem zakázaného publikovania) ----------

async function graphGet(path: string, params: Record<string, string> = {}): Promise<any> {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${IG_TOKEN}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = redact(String(data?.error?.message ?? `HTTP ${res.status}`), SECRETS);
    throw new Error("Graph API: " + msg);
  }
  return data;
}

async function accountProfile() {
  return graphGet(IG_ACCOUNT_ID, { fields: "username,followers_count,follows_count,media_count" });
}

async function accountInsights() {
  const until = Math.floor(Date.now() / 1000);
  const since = until - 28 * 86400;
  const reach = await graphGet(`${IG_ACCOUNT_ID}/insights`, { metric: "reach", period: "day", since: String(since), until: String(until) });
  const totals = await graphGet(`${IG_ACCOUNT_ID}/insights`, {
    metric: "profile_views,accounts_engaged", metric_type: "total_value", period: "day",
    since: String(since), until: String(until),
  });
  const out: Record<string, number | null> = { reach_28d: null, profile_views: null, accounts_engaged: null };
  for (const item of reach.data ?? []) {
    if (item.name === "reach") out.reach_28d = (item.values ?? []).reduce((a: number, v: any) => a + (v.value ?? 0), 0);
  }
  for (const item of totals.data ?? []) {
    out[item.name] = item.total_value?.value ?? null;
  }
  return out;
}

// ---------- Claude API (voliteľné; bez kľúča sa použijú šablóny) ----------

class RateLimitError extends Error {}

const AI_HOURLY_LIMIT = Number(env("AI_HOURLY_LIMIT") || "20");
const AI_DAILY_LIMIT = Number(env("AI_DAILY_LIMIT") || "150");

// Ochrana pred nadmerným volaním Claude API: počíta záznamy 'ai_call' v ig_audit_log
// (audit je append-only, takže sa počet nedá obísť úpravou). Limit je globálny pre účet.
async function assertAiBudget(svc: SupabaseClient): Promise<void> {
  const now = Date.now();
  const countSince = async (ms: number) => {
    const since = new Date(now - ms).toISOString();
    const { count, error } = await svc.from("ig_audit_log")
      .select("id", { count: "exact", head: true })
      .eq("action", "ai_call").gte("at", since);
    if (error) throw new Error("budget check failed");
    return count ?? 0;
  };
  if ((await countSince(3600_000)) >= AI_HOURLY_LIMIT) throw new RateLimitError("Prekročený hodinový limit AI volaní.");
  if ((await countSince(86400_000)) >= AI_DAILY_LIMIT) throw new RateLimitError("Prekročený denný limit AI volaní.");
}

async function aiCall(ctx: { svc: SupabaseClient; actor: string }, prompt: string, maxTokens = 800): Promise<string | null> {
  if (!ANTHROPIC_KEY) return null;            // bez kľúča sa nič nevolá ani nezapočítava
  await assertAiBudget(ctx.svc);              // môže hodiť RateLimitError -> HTTP 429
  await audit(ctx.svc, ctx.actor, "ai_call", null, { max_tokens: maxTokens });  // nepočítame text, len fakt volania
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: AI_MODEL, max_tokens: maxTokens,
        messages: [{ role: "user", content: BRAND_CONTEXT + "\n\n" + prompt }],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = (data.content ?? []).map((b: any) => b.text ?? "").join("").trim();
    return text || null;
  } catch (_e) {
    return null; // bez detailov – nikdy nelogujeme odpoveď ani kľúč
  }
}

function parseJson(text: string | null): any {
  if (!text) return null;
  const m = text.match(/\[[\s\S]*\]|\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_e) { return null; }
}

const BRAND_CONTEXT =
  "Firma Tomikon: servis stolových PC a notebookov. Ponuka: čistenie od prachu, oprava, " +
  "prepastovanie procesora, skladanie PC na mieru a herné zostavy. Účet @tomikon_s je aj o gamingu " +
  "a súťažiach. Píš prirodzenou slovenčinou, priateľsky a odborne, stručne. Nevymýšľaj ceny, čísla, " +
  "termíny ani výsledky. Nesľubuj nič, čo firma nemôže splniť.";

// ---------- Audit ----------

async function audit(svc: SupabaseClient, actor: string | null, action: string, target: string | null, details: unknown) {
  await svc.from("ig_audit_log").insert({ actor, action, target, details });
}

// ---------- Handler ----------

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin, ALLOWED_ORIGINS) });
  }
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return fail(403, "Pôvod nie je povolený.", origin);

  // 1) Identita: token sa berie z hlavičky Authorization a odovzdáva sa explicitne.
  //    Neopierame sa o implicitnú session (v Edge Function žiadna nie je).
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return fail(401, "Chýba prihlásenie.", origin);
  const token = m[1];
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser(token);
  if (userErr || !userData?.user) return fail(401, "Neplatné prihlásenie.", origin);
  const actor = userData.user.id;

  // 2) Jediná definícia administrátora: public.is_admin() (rovnaká ako v RLS).
  const { data: isAdminData, error: adminErr } = await userClient.rpc("is_admin");
  const isAdmin = !adminErr && isAdminData === true;

  const svc = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const ctx = { svc, actor };
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const idx = parts.indexOf("ig-admin");
  const route = parts.slice(idx + 1);
  const method = req.method;

  // Frontend si podľa tohto endpointu rozhoduje, či zobrazí administráciu (server to aj tak overí).
  if (method === "GET" && route.length === 1 && route[0] === "whoami") {
    return json(200, { admin: isAdmin }, origin);
  }
  if (!isAdmin) return fail(403, "Prístup len pre administrátora.", origin);

  try {
    // ----- stav -----
    if (method === "GET" && route.length === 1 && route[0] === "status") {
      return json(200, {
        ai: { key_set: ANTHROPIC_KEY !== "", model: AI_MODEL },
        instagram_configured: IG_TOKEN !== "" && IG_ACCOUNT_ID !== "",
        publish: "vypnuté",
      }, origin);
    }

    // ----- dashboard (živé štatistiky + snapshot) -----
    if (method === "GET" && route.length === 1 && route[0] === "dashboard") {
      if (!IG_TOKEN || !IG_ACCOUNT_ID) return fail(503, "Instagram nie je nakonfigurovaný na serveri.", origin);
      const profile = await accountProfile();
      const ins = await accountInsights();
      await svc.from("ig_insights").insert({
        followers: profile.followers_count ?? null, reach_28d: ins.reach_28d ?? null,
        profile_views: ins.profile_views ?? null, accounts_engaged: ins.accounts_engaged ?? null,
      });
      return json(200, { účet: profile.username, sledujúci: profile.followers_count, príspevkov: profile.media_count, ...ins }, origin);
    }

    // ----- návrhy -----
    if (method === "GET" && route.length === 1 && route[0] === "drafts") {
      const status = url.searchParams.get("status");
      let q = userClient.from("ig_drafts").select("id,kind,status,title,content,created_at,decided_at").order("created_at", { ascending: false }).limit(200);
      if (status && ["PENDING", "APPROVED", "REJECTED"].includes(status)) q = q.eq("status", status);
      const { data, error } = await q;
      if (error) return fail(500, "Nepodarilo sa načítať návrhy.", origin);
      return json(200, data ?? [], origin);
    }

    if (method === "POST" && route.length === 1 && route[0] === "generate") {
      const body = await req.json().catch(() => ({}));
      const kind = validateKind(body.kind);
      const topic = validateTopic(body.topic);
      let title: string;
      let content: Record<string, unknown>;
      if (kind === "caption") {
        const ai = await aiCall(ctx, `Napíš popis príspevku na Instagram na tému: ${topic}. Max 500 znakov, bez hashtagov, s jednou výzvou na napísanie správy.`);
        content = { téma: topic, popis: ai ?? templateCaption(topic), hashtagy: hashtagsFor(topic), zdroj: ai ? "AI" : "šablóna" };
        title = `Popis: ${topic}`;
      } else if (kind === "daily_post") {
        const ai = parseJson(await aiCall(ctx, `Navrhni jeden príspevok alebo Reel na tému: ${topic}. Vráť JSON objekt s kľúčmi "typ", "téma", "popis" (max 300 znakov) a "hashtagy" (pole 5 až 8). Odpovedz IBA JSON.`));
        content = ai && ai.popis
          ? { ...ai, zdroj: "AI" }
          : { typ: "Reel", téma: topic, popis: templateCaption(topic), hashtagy: hashtagsFor(topic), zdroj: "šablóna" };
        title = `Denný návrh: ${topic}`;
      } else {
        const ai = parseJson(await aiCall(ctx, `Navrhni 5 krátkych nápadov na Instagram Reels pre firmu Tomikon na tému: ${topic}. Odpovedz IBA ako JSON pole reťazcov v slovenčine.`));
        const ideas = Array.isArray(ai) && ai.every((x) => typeof x === "string") ? ai.slice(0, 5) : pickReelIdeas(5);
        content = { nápady: ideas, zdroj: Array.isArray(ai) ? "AI" : "šablóna" };
        title = "Nápady na Reels";
      }
      const { data, error } = await svc.from("ig_drafts").insert({ kind, title, content, status: "PENDING" }).select("id,kind,status,title,content,created_at").single();
      if (error) return fail(500, "Návrh sa nepodarilo uložiť.", origin);
      await audit(svc, actor, "draft_created", data.id, { kind });
      return json(200, data, origin);
    }

    if (method === "POST" && route.length === 3 && route[0] === "drafts" && route[2] === "decide") {
      const id = route[1];
      if (!isUuid(id)) return fail(400, "Neplatné ID návrhu.", origin);
      const body = await req.json().catch(() => ({}));
      const decision = validateDecision(body.decision);
      const status = decision === "approve" ? "APPROVED" : "REJECTED";
      // Prevádza sa cez userClient: RLS + column grants – obsah ani published sa zmeniť nedá.
      const { data, error } = await userClient.from("ig_drafts")
        .update({ status, decided_at: new Date().toISOString(), decided_by: actor })
        .eq("id", id).select("id,kind,status,title,created_at,decided_at").maybeSingle();
      if (error) return fail(500, "Rozhodnutie sa nepodarilo uložiť.", origin);
      if (!data) return fail(404, "Návrh neexistuje alebo nemáte oprávnenie.", origin);
      await audit(svc, actor, decision === "approve" ? "draft_approved" : "draft_rejected", id, null);
      return json(200, data, origin);
    }

    // ----- kalendár -----
    if (method === "POST" && route.length === 1 && route[0] === "calendar") {
      const dates = calendarDates(new Date(), 30);
      const ai = parseJson(await aiCall(ctx, `Vytvor obsahový kalendár na 30 dní pre Instagram firmy Tomikon. Vráť JSON pole objektov s kľúčmi "typ" (Reel alebo Obrázok), "téma" a "popis" (max 300 znakov, bez hashtagov). Presne 30 objektov.`, 4000));
      const valid = Array.isArray(ai) && ai.length >= 30 && ai.slice(0, 30).every((r) => r && r.typ && r.téma && r.popis);
      const rows = dates.map((d, i) => {
        const r = valid ? ai[i] : null;
        return r
          ? { deň: i + 1, dátum: d, typ: String(r.typ), téma: String(r.téma), popis: String(r.popis) }
          : { deň: i + 1, dátum: d, typ: i % 2 === 0 ? "Reel" : "Obrázok", téma: "Tip pre PC a notebook", popis: templateCaption("tip pre PC a notebook") };
      });
      // Zdroj pravdy pre dni je ig_calendar; návrh nesie len metadáta.
      const { data: draft, error } = await svc.from("ig_drafts").insert({
        kind: "calendar", title: "Obsahový kalendár (30 dní)", status: "PENDING",
        content: { počet_dní: rows.length, zdroj: valid ? "AI" : "šablóna" },
      }).select("id,kind,status,title,content,created_at").single();
      if (error) return fail(500, "Kalendár sa nepodarilo uložiť.", origin);
      const ins = await svc.from("ig_calendar").insert(
        rows.map((r) => ({ draft_id: draft.id, day_date: r.dátum, kind: r.typ, topic: r.téma, body: r.popis })),
      );
      if (ins.error) {
        // Nesmie zostať návrh bez dní: označíme ho ako zamietnutý (nič sa nemaže) a nahlásime chybu.
        await svc.from("ig_drafts").update({ status: "REJECTED", decided_at: new Date().toISOString() }).eq("id", draft.id);
        await audit(svc, actor, "calendar_failed", draft.id, { dôvod: "zápis dní zlyhal" });
        return fail(500, "Kalendár sa nepodarilo uložiť. Návrh bol označený ako zamietnutý.", origin);
      }
      await audit(svc, actor, "calendar_created", draft.id, { dni: rows.length });
      return json(200, draft, origin);
    }

    if (method === "GET" && route.length === 1 && route[0] === "calendar") {
      const { data: latest, error: lErr } = await userClient.from("ig_drafts")
        .select("id,status,created_at").eq("kind", "calendar")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (lErr) return fail(500, "Kalendár sa nepodarilo načítať.", origin);
      if (!latest) return json(200, { návrh: null, dni: [] }, origin);
      const { data: days, error: dErr } = await userClient.from("ig_calendar")
        .select("day_date,kind,topic,body,status").eq("draft_id", latest.id).order("day_date");
      if (dErr) return fail(500, "Kalendár sa nepodarilo načítať.", origin);
      return json(200, { návrh: latest, dni: days ?? [] }, origin);
    }

    // ----- komentáre (len čítanie + návrhy) -----
    if (method === "POST" && route.length === 1 && route[0] === "replies") {
      if (!IG_TOKEN || !IG_ACCOUNT_ID) return fail(503, "Instagram nie je nakonfigurovaný na serveri.", origin);
      const media = await graphGet(`${IG_ACCOUNT_ID}/media`, { fields: "id,comments_count", limit: "10" });
      const comments: Array<{ id: string; username?: string; text?: string; timestamp?: string; media_id: string }> = [];
      for (const m of media.data ?? []) {
        if (!m.comments_count) continue;
        const c = await graphGet(`${m.id}/comments`, { fields: "id,text,username,timestamp", limit: "50" });
        for (const item of c.data ?? []) comments.push({ ...item, media_id: m.id });
      }
      if (comments.length) {
        await svc.from("ig_comments").upsert(
          comments.map((c) => ({
            id: c.id, media_id: c.media_id, username: c.username ?? null, body: c.text ?? null,
            commented_at: c.timestamp ?? null, flagged_sales: isSalesQuestion(c.text ?? ""),
          })),
          { onConflict: "id", ignoreDuplicates: true },
        );
      }
      const ai = parseJson(await aiCall(ctx, 
        "Navrhni krátke priateľské odpovede firmy Tomikon na tieto komentáre. Vráť JSON pole objektov s kľúčmi \"id\" a \"odpoved\" (max 200 znakov). Na otázky o cene a objednávke odpovedz, že ich rád prebere správa; nikdy nevymýšľaj cenu.\n" +
        JSON.stringify(comments.map((c) => ({ id: c.id, text: c.text ?? "" }))), 3000));
      const byId = new Map<string, string>();
      if (Array.isArray(ai)) for (const r of ai) if (r && r.id) byId.set(String(r.id), String(r.odpoved ?? ""));
      const odpovede = comments.map((c) => {
        const sales = isSalesQuestion(c.text ?? "");
        return {
          comment_id: c.id, username: c.username ?? null, text: c.text ?? "",
          odpoved_návrh: byId.get(c.id) || (sales
            ? "Ďakujeme za záujem! Napíšte nám, prosím, správu a dohodneme podrobnosti."
            : "Ďakujeme za komentár! Ak potrebujete pomoc, napíšte nám správu. 🙌"),
          označiť_na_kontrolu: sales,
        };
      });
      const { data: draft, error } = await svc.from("ig_drafts").insert({
        kind: "comment_reply", title: `Odpovede na komentáre (${odpovede.length})`, status: "PENDING",
        content: { odpovede, zdroj: byId.size ? "AI" : "šablóna" },
      }).select("id,kind,status,title,content,created_at").single();
      if (error) return fail(500, "Návrhy sa nepodarilo uložiť.", origin);
      await audit(svc, actor, "replies_drafted", draft.id, { komentáre: odpovede.length });
      return json(200, draft, origin);
    }

    // ----- publikovanie: VYPNUTÉ natvrdo -----
    if (route.length === 1 && route[0] === "publish") {
      await audit(svc, actor, "publish_blocked", null, { dôvod: "publikovanie je vypnuté do schválenia" });
      return fail(403, "Publikovanie je vypnuté. Vyžaduje výslovné schválenie.", origin);
    }

    return fail(404, "Neznáma adresa.", origin);
  } catch (err) {
    if (err instanceof ValidationError) return fail(400, err.message, origin);
    if (err instanceof RateLimitError) return fail(429, err.message, origin);
    // Nikdy nevraciame detaily (môžu obsahovať citlivé údaje).
    console.error("ig-admin chyba:", redact(String((err as Error)?.name ?? "Error"), SECRETS));
    return fail(500, "Interná chyba servera.", origin);
  }
});
