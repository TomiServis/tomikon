// Integračný test ig-admin: spustí Edge Function ako podproces a pred ňu falošný Supabase server.
// Overuje autorizáciu na serveri, whoami, validáciu, kalendár (vrátane zlyhania zápisu),
// limit Claude API a to, že publikovanie je vypnuté.
// Spustenie: deno test -A supabase/functions/ig-admin/integration.test.ts
import { assertEquals, assert } from "jsr:@std/assert@1";

const FAKE_PORT = 9911;
const FN_PORT = 8123;       // funkcia bez AI kľúča (šablóny)
const FN_AI_PORT = 8124;    // funkcia s AI kľúčom a limitom 0 (overuje 429 bez sieťového volania)
const ADMIN_ID = "11111111-1111-1111-1111-111111111111";
const USER_ID = "22222222-2222-2222-2222-222222222222";
const ADMIN_JWT = "admin-jwt";
const USER_JWT = "user-jwt";
const SERVICE_KEY = "svc-secret-key-do-not-leak-123";
const ORIGIN = "https://tomistore.sk";
const DRAFT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Call = { method: string; path: string; body: unknown; auth: string | null };
const calls: Call[] = [];
const state = { calendarInsertFail: false, auditCount: 0 };

// ---- falošný Supabase ----
const fake = Deno.serve({ port: FAKE_PORT, hostname: "127.0.0.1", onListen() {} }, async (req) => {
  const url = new URL(req.url);
  const auth = req.headers.get("authorization");
  const body = req.method === "GET" ? null : await req.json().catch(() => null);
  calls.push({ method: req.method, path: url.pathname, body, auth });
  const headers = { "Content-Type": "application/json" };
  const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), { status, headers: { ...headers, ...extra } });

  if (url.pathname === "/auth/v1/user") {
    if (auth === `Bearer ${ADMIN_JWT}`) return json({ id: ADMIN_ID, aud: "authenticated" });
    if (auth === `Bearer ${USER_JWT}`) return json({ id: USER_ID, aud: "authenticated" });
    return json({ message: "invalid jwt" }, 401);
  }
  if (url.pathname === "/rest/v1/rpc/is_admin") {
    return json(auth === `Bearer ${ADMIN_JWT}`);
  }
  if (url.pathname === "/rest/v1/ig_drafts" && req.method === "POST") {
    const row = { id: DRAFT_ID, status: "PENDING", created_at: "2027-01-02T10:00:00Z", ...(body as object) };
    const single = (req.headers.get("accept") ?? "").includes("vnd.pgrst.object");
    return json(single ? row : [row], 201);
  }
  if (url.pathname === "/rest/v1/ig_drafts" && req.method === "PATCH") {
    return json([{ id: DRAFT_ID, status: "APPROVED" }]);
  }
  if (url.pathname === "/rest/v1/ig_drafts" && req.method === "GET") {
    return json([{ id: DRAFT_ID, status: "PENDING", created_at: "2027-01-02T10:00:00Z" }]);
  }
  if (url.pathname === "/rest/v1/ig_calendar" && req.method === "POST") {
    if (state.calendarInsertFail) return json({ message: "simulovaná chyba zápisu" }, 409);
    return json([], 201);
  }
  if (url.pathname === "/rest/v1/ig_calendar" && req.method === "GET") {
    return json([{ day_date: "2027-01-02", kind: "Reel", topic: "Test", body: "x", status: "PENDING" }]);
  }
  if (url.pathname === "/rest/v1/ig_audit_log" && req.method === "GET") {
    // supabase-js head+count čítá počet z hlavičky Content-Range
    return new Response(null, { status: 200, headers: { "Content-Range": `0-0/${state.auditCount}` } });
  }
  if (url.pathname === "/rest/v1/ig_audit_log") {
    return new Response(null, { status: 201, headers });
  }
  return json({ message: "nemapované: " + url.pathname }, 404);
});

// ---- spustenie Edge Function ----
function startFn(port: number, extraEnv: Record<string, string> = {}) {
  return new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", new URL("./index.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
    env: {
      DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`,
      DENO_NO_UPDATE_CHECK: "1",
      SUPABASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
      SUPABASE_ANON_KEY: "anon-test",
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      ALLOWED_ORIGINS: ORIGIN,
      ...extraEnv,
    },
    stdout: "null", stderr: "piped",
  }).spawn();
}

async function waitReady(port: number) {
  for (let i = 0; i < 80; i++) {
    try { await fetch(`http://127.0.0.1:${port}/ig-admin/status`, { headers: { Authorization: `Bearer ${ADMIN_JWT}` } }); return; }
    catch (_e) { await new Promise((r) => setTimeout(r, 150)); }
  }
  throw new Error("Edge Function sa nespustila na porte " + port);
}

async function call(port: number, method: string, path: string, opts: { jwt?: string | null; body?: unknown; origin?: string | null } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.jwt !== null) headers["Authorization"] = `Bearer ${opts.jwt ?? ADMIN_JWT}`;
  if (opts.origin !== null) headers["Origin"] = opts.origin ?? ORIGIN;
  const res = await fetch(`http://127.0.0.1:${port}/ig-admin${path}`, {
    method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch (_e) { /* nie je JSON */ }
  return { status: res.status, text, json: parsed };
}

const fn = startFn(FN_PORT);
const fnAi = startFn(FN_AI_PORT, { ANTHROPIC_API_KEY: "test-key-not-used", AI_HOURLY_LIMIT: "0", AI_DAILY_LIMIT: "0" });

Deno.test({ name: "ig-admin integračné testy", sanitizeOps: false, sanitizeResources: false, async fn() {
  try {
    await waitReady(FN_PORT);
    await waitReady(FN_AI_PORT);

    // ---------- autorizácia ----------
    let r = await call(FN_PORT, "GET", "/status", { jwt: null });
    assertEquals(r.status, 401, "bez tokenu musí byť 401");
    r = await call(FN_PORT, "GET", "/status", { jwt: "zly" });
    assertEquals(r.status, 401, "neplatný token musí byť 401");
    r = await call(FN_PORT, "GET", "/status", { origin: "https://evil.example" });
    assertEquals(r.status, 403, "cudzí Origin musí byť 403");

    // getUser musí dostať token z hlavičky (explicitne), nie implicitnú session
    const userCheck = calls.filter((c) => c.path === "/auth/v1/user");
    assert(userCheck.length > 0 && userCheck.every((c) => c.auth?.startsWith("Bearer ")), "getUser musí dostať Bearer token");

    // ---------- whoami: jediná definícia roly ----------
    r = await call(FN_PORT, "GET", "/whoami");
    assertEquals(r.status, 200); assertEquals(r.json.admin, true);
    r = await call(FN_PORT, "GET", "/whoami", { jwt: USER_JWT });
    assertEquals(r.status, 200, "whoami musí fungovať aj pre bežného používateľa");
    assertEquals(r.json.admin, false);
    r = await call(FN_PORT, "GET", "/drafts", { jwt: USER_JWT });
    assertEquals(r.status, 403, "bežný používateľ nesmie čítať návrhy cez funkciu");
    r = await call(FN_PORT, "POST", "/generate", { jwt: USER_JWT, body: { kind: "caption", topic: "servis PC" } });
    assertEquals(r.status, 403, "bežný používateľ nesmie generovať");
    r = await call(FN_PORT, "GET", "/calendar", { jwt: USER_JWT });
    assertEquals(r.status, 403, "bežný používateľ nesmie čítať kalendár cez funkciu");

    // ---------- stav bez tajomstiev ----------
    r = await call(FN_PORT, "GET", "/status");
    assertEquals(r.status, 200);
    assert(!r.text.includes(SERVICE_KEY), "servisný kľúč sa nesmie objaviť v odpovedi");
    assertEquals(r.json.publish, "vypnuté");
    assertEquals(r.json.ai.key_set, false);

    // ---------- generovanie (šablóny) ----------
    r = await call(FN_PORT, "POST", "/generate", { body: { kind: "caption", topic: "čistenie notebooku" } });
    assertEquals(r.status, 200, r.text);
    assertEquals(r.json.status, "PENDING");
    const insert = calls.findLast((c) => c.path === "/rest/v1/ig_drafts" && c.method === "POST");
    assertEquals((insert!.body as any).status, "PENDING");
    assert(!("published" in (insert!.body as object)) || (insert!.body as any).published === false);
    r = await call(FN_PORT, "POST", "/generate", { body: { kind: "calendar", topic: "abcd" } });
    assertEquals(r.status, 400);
    r = await call(FN_PORT, "POST", "/generate", { body: { kind: "caption", topic: "a" } });
    assertEquals(r.status, 400);

    // ---------- publikovanie vypnuté ----------
    r = await call(FN_PORT, "POST", "/publish", { body: { draft_id: "x" } });
    assertEquals(r.status, 403);
    assert(calls.some((c) => c.path === "/rest/v1/ig_audit_log" && (c.body as any)?.action === "publish_blocked"));

    // ---------- kalendár: úspešný zápis 30 dní viazaných na návrh ----------
    calls.length = 0;
    r = await call(FN_PORT, "POST", "/calendar", { body: {} });
    assertEquals(r.status, 200, r.text);
    const calRows = calls.find((c) => c.path === "/rest/v1/ig_calendar" && c.method === "POST");
    assert(calRows, "dni sa mali zapísať do ig_calendar");
    const rows = calRows!.body as any[];
    assertEquals(rows.length, 30, "musí vzniknúť presne 30 dní");
    assert(rows.every((x) => x.draft_id === DRAFT_ID), "každý deň musí byť viazaný na návrh");
    assertEquals(new Set(rows.map((x) => x.day_date)).size, 30, "dni nesmú byť duplicitné");
    assert(!calls.some((c) => c.method === "PATCH"), "pri úspechu sa návrh nesmie zamietať");

    // ---------- kalendár: zlyhanie zápisu NESMIE skončiť tichým úspechom ----------
    calls.length = 0;
    state.calendarInsertFail = true;
    r = await call(FN_PORT, "POST", "/calendar", { body: {} });
    state.calendarInsertFail = false;
    assertEquals(r.status, 500, "zlyhanie zápisu dní musí vrátiť chybu");
    assert(calls.some((c) => c.method === "PATCH"), "návrh bez dní sa musí označiť ako zamietnutý");
    assert(calls.some((c) => c.path === "/rest/v1/ig_audit_log" && (c.body as any)?.action === "calendar_failed"));

    // ---------- čítanie kalendára ----------
    r = await call(FN_PORT, "GET", "/calendar");
    assertEquals(r.status, 200);
    assertEquals(r.json.dni.length, 1);

    // ---------- limit Claude API: 429 bez sieťového volania ----------
    r = await call(FN_AI_PORT, "POST", "/generate", { body: { kind: "caption", topic: "servis PC" } });
    assertEquals(r.status, 429, "pri limite 0 musí byť 429: " + r.text);
    r = await call(FN_AI_PORT, "POST", "/calendar", { body: {} });
    assertEquals(r.status, 429, "kalendár s AI musí rešpektovať limit");

    // ---------- schválenie: PATCH len stĺpcov rozhodnutia ----------
    calls.length = 0;
    r = await call(FN_PORT, "POST", `/drafts/${DRAFT_ID}/decide`, { body: { decision: "approve" } });
    assertEquals(r.status, 200, r.text);
    const patch = calls.findLast((c) => c.method === "PATCH");
    assertEquals(Object.keys(patch!.body as object).sort(), ["decided_at", "decided_by", "status"]);
    r = await call(FN_PORT, "POST", "/drafts/nie-je-uuid/decide", { body: { decision: "approve" } });
    assertEquals(r.status, 400);
    r = await call(FN_PORT, "POST", `/drafts/${DRAFT_ID}/decide`, { body: { decision: "publish" } });
    assertEquals(r.status, 400);

    // ---------- dashboard bez Instagramu ----------
    r = await call(FN_PORT, "GET", "/dashboard");
    assertEquals(r.status, 503);

    r = await call(FN_PORT, "GET", "/neexistuje");
    assertEquals(r.status, 404);

    console.log("✓ všetky integračné testy prešli");
  } finally {
    fn.kill(); fnAi.kill();
    await fn.status.catch(() => {});
    await fnAi.status.catch(() => {});
    await fake.shutdown();
  }
}});
