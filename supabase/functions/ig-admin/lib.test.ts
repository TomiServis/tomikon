import { assertEquals, assertThrows, assertFalse, assert } from "jsr:@std/assert@1";
import {
  calendarDates, corsHeaders, hashtagsFor, isSalesQuestion, isUuid, pickReelIdeas,
  redact, templateCaption, validateDecision, validateKind, validateTopic, ValidationError,
} from "./lib.ts";

Deno.test("téma: orezanie a limity", () => {
  assertEquals(validateTopic("  čistenie PC  "), "čistenie PC");
  assertThrows(() => validateTopic("ab"), ValidationError);
  assertThrows(() => validateTopic("x".repeat(201)), ValidationError);
  assertThrows(() => validateTopic(undefined), ValidationError);
});

Deno.test("typ a rozhodnutie: len povolené hodnoty", () => {
  assertEquals(validateKind("caption"), "caption");
  assertThrows(() => validateKind("publish"), ValidationError);
  assertThrows(() => validateKind("calendar"), ValidationError); // kalendár sa generuje cez vlastný endpoint
  assertEquals(validateDecision("approve"), "approve");
  assertThrows(() => validateDecision("publish"), ValidationError);
  assertThrows(() => validateDecision("delete"), ValidationError);
});

Deno.test("UUID validácia", () => {
  assert(isUuid("123e4567-e89b-12d3-a456-426614174000"));
  assertFalse(isUuid("../../etc/passwd"));
  assertFalse(isUuid("123"));
  assertFalse(isUuid(null));
});

Deno.test("predajné otázky sa označia", () => {
  assert(isSalesQuestion("Koľko stojí čistenie?"));
  assert(isSalesQuestion("nebudeš mať takú dosku na predaj?"));
  assertFalse(isSalesQuestion("Super video, ďakujem!"));
});

Deno.test("šablóna popisu obsahuje značku a výzvu", () => {
  const t = templateCaption("servis notebooku");
  assert(t.includes("Servis notebooku"));
  assert(t.includes("správu"));
});

Deno.test("hashtagy: základné, bez duplicít, max 10", () => {
  const tags = hashtagsFor("čistenie notebooku notebooku");
  assertEquals(tags[0], "#Tomikon");
  assertEquals(new Set(tags.map((t) => t.toLowerCase())).size, tags.length);
  assert(tags.length <= 10);
});

Deno.test("nápady na Reels: rovnaký počet, bez duplicít", () => {
  const ideas = pickReelIdeas(5, () => 0.42);
  assertEquals(ideas.length, 5);
  assertEquals(new Set(ideas).size, 5);
});

Deno.test("dátumy kalendára: 30 po sebe idúcich dní", () => {
  const d = calendarDates(new Date("2027-01-30T12:00:00Z"), 30);
  assertEquals(d.length, 30);
  assertEquals(d[0], "2027-01-30");
  assertEquals(d[29], "2027-02-28");
});

Deno.test("CORS: cudzí pôvod nedostane povolenie", () => {
  const allowed = ["https://tomistore.sk"];
  assertEquals(corsHeaders("https://tomistore.sk", allowed)["Access-Control-Allow-Origin"], "https://tomistore.sk");
  assertEquals(corsHeaders("https://evil.example", allowed)["Access-Control-Allow-Origin"], undefined);
  assertEquals(corsHeaders(null, allowed)["Access-Control-Allow-Origin"], undefined);
});

Deno.test("redakcia: tajomstvá sa nedostanú do textu chyby", () => {
  const secret = "EAAG-super-tajny-token-123456";
  const out = redact(`chyba pri volaní s ${secret} a znova ${secret}`, [secret]);
  assertFalse(out.includes(secret));
  assert(out.includes("[SKRYTÉ]"));
});
