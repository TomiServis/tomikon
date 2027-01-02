// Instagram AI – administrácia. Žiadne tajné kľúče v tomto súbore.
// Verejný Supabase kľúč (publishable) je rovnaký ako v existujúcej administrácii a je určený do prehliadača.
// Všetky Instagram a Anthropic volania idú cez Edge Function ig-admin, ktorá overuje administrátora na serveri.
(function () {
  "use strict";

  const SUPABASE_URL = "https://sjhlzllylobreeehziae.supabase.co";
  const SUPABASE_KEY = "sb_publishable_3GLcmT1aTqaGija1nFtziA_iGUYqt7_";
  const FN_BASE = SUPABASE_URL + "/functions/v1/ig-admin";

  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });

  const $ = (id) => document.getElementById(id);
  const EMBED = new URLSearchParams(location.search).get("embed") === "1";
  if (EMBED) document.body.classList.add("embed");

  // Výška pre rodičovskú stránku (iba pôvod rovnakej stránky, viď moje-pc.html).
  function reportHeight() {
    if (!EMBED || !window.parent || window.parent === window) return;
    window.parent.postMessage({ type: "ig-ai-height", height: document.documentElement.scrollHeight }, location.origin);
  }
  if (EMBED && "ResizeObserver" in window) new ResizeObserver(reportHeight).observe(document.body);
  const TITLES = {
    overview: "Prehľad", generator: "Generátor", gallery: "Galéria a schvaľovanie",
    calendar: "Kalendár 30 dní", comments: "Komentáre", insights: "Odporúčania",
  };
  const STATUS_TEXT = { PENDING: "Čaká na schválenie", APPROVED: "Schválené (nepublikované)", REJECTED: "Zamietnuté" };

  // ---------- pomocné funkcie (bez innerHTML s dátami zo servera) ----------
  function el(tag, props, children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "hidden") n.hidden = v;
      else n.setAttribute(k, v);
    }
    for (const c of children || []) n.append(c);
    return n;
  }

  let toastTimer = null;
  function toast(text, isErr) {
    const t = $("toast");
    t.textContent = text;
    t.className = "toast " + (isErr ? "err" : "ok");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
  }

  function setBusy(btn, busy) {
    if (!btn) return;
    btn.disabled = busy;
    btn.dataset.label = btn.dataset.label || btn.textContent;
    btn.textContent = busy ? "Čakajte…" : btn.dataset.label;
  }

  // ---------- volanie Edge Function (s JWT prihláseného používateľa) ----------
  async function api(route, opts) {
    opts = opts || {};
    const { data } = await db.auth.getSession();
    const token = data && data.session ? data.session.access_token : null;
    if (!token) throw new Error("Nie ste prihlásený.");
    let res;
    try {
      res = await fetch(FN_BASE + route, {
        method: opts.method || "GET",
        headers: {
          "Authorization": "Bearer " + token,
          "apikey": SUPABASE_KEY,
          "Content-Type": "application/json",
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch (_e) {
      throw new Error("Backend Instagram AI nie je dostupný (sieť/CORS). Skontrolujte nasadenie Edge Function ig-admin a povolený pôvod https://tomistore.sk.");
    }
    let payload = {};
    try { payload = await res.json(); } catch (_e) { /* prázdna odpoveď */ }
    if (res.status === 401) { if (!EMBED) await db.auth.signOut(); showLogin("Relácia vypršala, prihláste sa znova."); }
    if (!res.ok) throw new Error(payload.chyba || ("Chyba servera (" + res.status + ")"));
    return payload;
  }

  // ---------- prihlásenie ----------
  let signedIn = false;

  function showLogin(msg) {
    signedIn = false;
    if (EMBED) {
      // Vložený režim sa neprihlasuje znova – iba oznámi stav v pásiku.
      $("login").hidden = true;
      document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
      const b = $("banner");
      b.hidden = false; b.className = "banner warn"; b.textContent = msg || "Prihláste sa v administrácii TOMIKON.";
      return;
    }
    $("login").hidden = false;
    document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
    $("logout").hidden = true;
    $("title").textContent = "Prihlásenie";
    if (msg) { $("loginMsg").textContent = msg; }
  }

  async function showApp() {
    let who;
    try {
      who = await api("/whoami");
    } catch (e) {
      showLogin("Nepodarilo sa overiť prístup: " + e.message);
      return;
    }
    if (!who.admin) {
      // Vo vloženom režime NEodhlasujeme: session je zdieľaná s rodičovskou administráciou.
      if (!EMBED) await db.auth.signOut();
      showLogin("Tento účet nemá prístup k Instagram AI Manageru.");
      return;
    }
    signedIn = true;
    $("login").hidden = true;
    $("logout").hidden = false;
    show("overview");
  }

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginMsg").textContent = "Prihlasujem…";
    const { error } = await db.auth.signInWithPassword({ email: $("email").value, password: $("password").value });
    if (error) { $("loginMsg").textContent = "Prihlásenie zlyhalo. Skontrolujte údaje."; return; }
    $("loginMsg").textContent = "";
    $("password").value = "";
    await showApp();
  });

  $("logout").addEventListener("click", async () => {
    await db.auth.signOut();
    showLogin("Odhlásenie prebehlo.");
  });

  // ---------- navigácia ----------
  function show(view) {
    if (!signedIn) { showLogin(); return; }
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== view));
    document.querySelectorAll("button.nav").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
    $("title").textContent = TITLES[view] || "Instagram AI";
    $("side").classList.remove("open");
    if (view === "overview") loadOverview();
    if (view === "gallery") loadGallery();
    if (view === "calendar") loadCalendar();
    if (view === "comments") loadReplies();
    if (view === "insights") loadInsights();
  }
  document.querySelectorAll("button.nav").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
  $("menuBtn").addEventListener("click", () => $("side").classList.toggle("open"));

  // ---------- stav ----------
  async function loadStatus() {
    const s = await api("/status");
    const b = $("banner");
    b.hidden = false;
    b.className = "banner " + (s.ai.key_set ? "ok" : "warn");
    b.textContent = s.ai.key_set
      ? "✓ Claude API je aktívne (model " + s.ai.model + ")."
      : "⚠ Claude API nie je nastavené. Návrhy sa vytvárajú šablónami, nie AI.";
  }

  // ---------- prehľad ----------
  async function loadOverview() {
    const kpis = $("kpis");
    kpis.replaceChildren(el("div", { class: "muted", text: "Načítavam…" }));
    try {
      const d = await api("/dashboard");
      const fmt = (v) => (v == null ? "—" : Number(v).toLocaleString("sk-SK").replace(/,/g, " "));
      $("acc").textContent = "@" + (d.účet || "tomikon_s");
      kpis.replaceChildren(...[
        ["Dosah za 28 dní", d.reach_28d], ["Návštevy profilu", d.profile_views],
        ["Interagujúce účty", d.accounts_engaged], ["Sledujúci", d["sledujúci"]],
      ].map(([l, v]) => el("div", { class: "card kpi" }, [
        el("div", { class: "v", text: fmt(v) }), el("div", { class: "l", text: l }) ])));
    } catch (e) {
      kpis.replaceChildren(el("div", { class: "card err", text: e.message }));
    }
  }
  $("refreshDash").addEventListener("click", (e) => { setBusy(e.target, true); loadOverview().finally(() => setBusy(e.target, false)); });

  // ---------- návrhy: karta + rozhodnutie ----------
  function draftCard(d) {
    const children = [
      el("div", { class: "row-between" }, [
        el("strong", { text: d.title }),
        el("span", { class: "badge b-" + d.status, text: STATUS_TEXT[d.status] || d.status }),
      ]),
      el("div", { class: "text", text: draftText(d) || "(bez textu)" }),
    ];
    const tags = d.content && d.content.hashtagy;
    if (Array.isArray(tags) && tags.length) children.push(el("div", { class: "tags", text: tags.join(" ") }));
    if (d.kind === "comment_reply") children.push(el("div", { class: "muted", text: "Odpovede sa neodosielajú – len návrh." }));
    if (d.status === "PENDING") {
      const approve = el("button", { class: "btn ok", text: "Schváliť (nepublikovať)" });
      const reject = el("button", { class: "btn bad", text: "Zamietnuť" });
      approve.addEventListener("click", () => decide(d.id, "approve", approve));
      reject.addEventListener("click", () => decide(d.id, "reject", reject));
      children.push(el("div", { class: "row" }, [approve, reject]));
    }
    return el("article", { class: "card draft" + (d.kind === "comment_reply" ? " flag" : "") }, children);
  }

  function draftText(d) {
    const c = d.content || {};
    if (d.kind === "caption" || d.kind === "daily_post") return c.popis || "";
    if (d.kind === "reel_idea") return (c["nápady"] || []).map((x) => "• " + x).join("\n");
    if (d.kind === "calendar") return "Obsahový kalendár (" + (c["počet_dní"] || 30) + " dní). Dni zobrazíte v sekcii Kalendár.";
    if (d.kind === "comment_reply") return (c.odpovede || []).map((r) => "@" + (r.username || "?") + ": " + r.odpoved_návrh).join("\n");
    return "";
  }

  async function decide(id, decision, btn) {
    setBusy(btn, true);
    try {
      await api("/drafts/" + encodeURIComponent(id) + "/decide", { method: "POST", body: { decision } });
      toast(decision === "approve" ? "Návrh schválený. Nie je publikovaný." : "Návrh zamietnutý. Nič sa nemazalo.");
      loadGallery();
    } catch (e) {
      toast(e.message, true);
      setBusy(btn, false);
    }
  }

  async function loadGallery() {
    const box = $("galleryGrid");
    box.replaceChildren(el("div", { class: "muted", text: "Načítavam…" }));
    try {
      const st = $("filterStatus").value;
      const items = await api("/drafts" + (st ? "?status=" + st : ""));
      box.replaceChildren(...(items.length ? items.map(draftCard) : [el("div", { class: "muted", text: "Žiadne návrhy." })]));
    } catch (e) {
      box.replaceChildren(el("div", { class: "card err", text: e.message }));
    }
  }
  $("reloadGallery").addEventListener("click", loadGallery);
  $("filterStatus").addEventListener("change", loadGallery);

  // ---------- generátor ----------
  $("genForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("genBtn");
    setBusy(btn, true);
    try {
      const d = await api("/generate", { method: "POST", body: { kind: $("genKind").value, topic: $("genTopic").value } });
      $("genResult").replaceChildren(draftCard(d));
      toast("Návrh vytvorený. Nájdete ho v galérii.");
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(btn, false);
    }
  });

  // ---------- kalendár ----------
  $("calBtn").addEventListener("click", async (e) => {
    setBusy(e.target, true);
    try {
      await api("/calendar", { method: "POST", body: {} });
      toast("Kalendár vytvorený. Schváliť ho môžete v galérii.");
      loadCalendar();
    } catch (err) { toast(err.message, true); }
    finally { setBusy(e.target, false); }
  });

  async function loadCalendar() {
    const grid = $("calGrid");
    grid.replaceChildren(el("div", { class: "muted", text: "Načítavam…" }));
    try {
      const cal = await api("/calendar");
      if (!cal.návrh) { grid.replaceChildren(el("div", { class: "muted", text: "Zatiaľ žiadny kalendár." })); return; }
      grid.replaceChildren(...cal.dni.map((r) => el("div", { class: "day" }, [
        el("div", { class: "d", text: r.day_date }),
        el("div", { class: "t", text: r.kind }),
        el("div", { text: r.topic }),
      ])));
    } catch (err) {
      grid.replaceChildren(el("div", { class: "card err", text: err.message }));
    }
  }

  // ---------- komentáre ----------
  $("repBtn").addEventListener("click", async (e) => {
    setBusy(e.target, true);
    try {
      await api("/replies", { method: "POST", body: {} });
      toast("Návrhy odpovedí sú pripravené. Nič sa neodoslalo.");
      loadReplies();
    } catch (err) { toast(err.message, true); }
    finally { setBusy(e.target, false); }
  });

  async function loadReplies() {
    const box = $("replyBox");
    box.replaceChildren();
    try {
      const items = (await api("/drafts")).filter((d) => d.kind === "comment_reply");
      if (!items.length) { box.append(el("div", { class: "muted", text: "Zatiaľ žiadne návrhy odpovedí." })); return; }
      box.append(draftCard(items[0]));
    } catch (err) { box.append(el("div", { class: "card err", text: err.message })); }
  }

  // ---------- odporúčania ----------
  async function loadInsights() {
    const list = $("recoList");
    const tips = [
      "Opakujte formáty (Reels, videá), ktoré majú najvyššiu priemernú interakciu.",
      "Pri súťažiach uveďte jasný termín žrebovania a zverejnite výhercu.",
      "Pri otázkach na cenu odpovedajte cez správu – cenu nevymýšľajte na verejnosti.",
      "Pravidelné tipy (údržba PC, prepastovanie) fungujú dobre pre dôveru zákazníkov.",
    ];
    list.replaceChildren(...tips.map((t) => el("li", { text: t })));
  }

  // ---------- štart ----------
  (async function init() {
    const { data } = await db.auth.getSession();
    if (data && data.session) {
      await showApp();
      try { await loadStatus(); } catch (e) { toast(e.message, true); }
    } else {
      showLogin();
    }
  })();
})();
