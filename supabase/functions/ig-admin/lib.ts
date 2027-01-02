// Čisté pomocné funkcie (bez Deno API) – dajú sa testovať samostatne.

export const KINDS = ["caption", "daily_post", "reel_idea"] as const;
export type Kind = (typeof KINDS)[number];
export const DECISIONS = ["approve", "reject"] as const;
export type Decision = (typeof DECISIONS)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

export function validateTopic(v: unknown): string {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length < 3 || t.length > 200) throw new ValidationError("Téma musí mať 3 až 200 znakov.");
  return t;
}

export function validateKind(v: unknown): Kind {
  if (typeof v === "string" && (KINDS as readonly string[]).includes(v)) return v as Kind;
  throw new ValidationError("Neznámy typ návrhu.");
}

export function validateDecision(v: unknown): Decision {
  if (typeof v === "string" && (DECISIONS as readonly string[]).includes(v)) return v as Decision;
  throw new ValidationError("Neznáme rozhodnutie.");
}

export class ValidationError extends Error {}

// Kľúčové slová, pri ktorých sa komentár označí na ručnú kontrolu (predaj, cena, objednávka).
const SALES_RE = /cen|koľko|kolko|predaj|predám|kúpi|kupi|objedn|termín|termin|stoj/i;
export function isSalesQuestion(text: string): boolean {
  return SALES_RE.test(text);
}

// Šablóny pre prípad, že Claude API nie je dostupné. Texty sú o firme Tomikon.
export function templateCaption(topic: string): string {
  const cap = topic.charAt(0).toUpperCase() + topic.slice(1);
  return `🖥️ ${cap} — spravíme to poriadne!\n\nNapíš nám správu a pripravíme servis šitý na mieru tvojmu PC alebo notebooku. 📩`;
}

export function hashtagsFor(topic: string): string[] {
  const base = ["#Tomikon", "#PCservis", "#cisteniePC", "#gamingPC", "#slovakia"];
  const words = (topic.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 3).slice(0, 3)
    .map((w) => "#" + w.charAt(0).toUpperCase() + w.slice(1));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...base, ...words]) {
    if (!seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out.slice(0, 10);
}

export const REEL_POOL = [
  "Pred a po: čistenie PC od prachu za 30 sekúnd",
  "Prepastovanie procesora — čo to znamená a prečo to pomáha",
  "Teplota GPU pred a po čistení (ukáž číslo na obrazovke)",
  "Build timelapse: herné PC od nuly za 60 sekúnd",
  "Top 3 chyby, ktoré zabíjajú chladenie notebooku",
  "Prečo sa notebook prehrieva a ako tomu predísť",
];

export function pickReelIdeas(count: number, rnd: () => number = Math.random): string[] {
  const pool = [...REEL_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

export function calendarDates(start: Date, days: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

// CORS: povolíme iba nakonfigurované pôvody (napr. https://tomistore.sk).
export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

// Odstráni citlivé hodnoty z textu (napr. chybových hlásení), aby sa nikdy nedostali do odpovede.
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join("[SKRYTÉ]");
  return out;
}
