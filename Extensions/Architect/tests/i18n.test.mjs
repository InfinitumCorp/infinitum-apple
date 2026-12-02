// Tests for the vendored i18n runtime used by the :\ARCHITECT\ extension.
// Run from the repo root with: node --test Extensions/Architect/tests/
// The pure parts are tested here (no DOM, no network): language tags, direction,
// placeholder formatting, language detection, fallback lookup and the language setter.
// DOM translation (translateDom) is tested separately in translate-dom.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  baseLanguage,
  directionOf,
  format,
  detectLocale,
  createI18n,
} from "../Resources/src/i18n/i18n.js";

test("baseLanguage keeps the primary subtag, lowercased", () => {
  assert.equal(baseLanguage("pt-BR"), "pt");
  assert.equal(baseLanguage("zh_Hans_CN"), "zh");
  assert.equal(baseLanguage("  EN "), "en");
  assert.equal(baseLanguage(undefined), "");
  assert.equal(baseLanguage(null), "");
});

test("directionOf is rtl only for right-to-left languages", () => {
  assert.equal(directionOf("ar"), "rtl");
  assert.equal(directionOf("ar-EG"), "rtl");
  assert.equal(directionOf("fa"), "rtl");
  assert.equal(directionOf("en"), "ltr");
  assert.equal(directionOf("ru"), "ltr");
});

test("format replaces known placeholders and leaves unknown ones alone", () => {
  assert.equal(format("Hi {name}, {n} left {x}", { name: "Ana", n: 3 }), "Hi Ana, 3 left {x}");
  assert.equal(format("No vars {a}"), "No vars {a}");
});

test("detectLocale takes the first browser language it supports", () => {
  const supported = ["en", "ru"];
  assert.equal(detectLocale({ supported, languages: ["pt-BR", "ru-RU", "en"] }), "ru");
  assert.equal(detectLocale({ supported, languages: ["fr"], fallback: "en" }), "en");
  assert.equal(detectLocale({ supported, languages: [], fallback: "ru" }), "ru");
});

test("createI18n falls back to English for missing keys and fills placeholders", () => {
  const i18n = createI18n({
    locale: "ru",
    catalogs: {
      en: { "nav.inbox": "Inbox", greet: "Hello {name}" },
      ru: { "nav.inbox": "Входящие" },
    },
  });
  assert.equal(i18n.locale, "ru");
  assert.equal(i18n.dir, "ltr");
  assert.equal(i18n.t("nav.inbox"), "Входящие");
  assert.equal(i18n.t("greet", { name: "Ana" }), "Hello Ana");
  assert.equal(i18n.t("no.such.key"), "no.such.key");
  assert.equal(i18n.has("nav.inbox"), true);
  assert.equal(i18n.has("no.such.key"), false);
});

test("setLocale ignores unsupported languages and notifies only on change", () => {
  const i18n = createI18n({
    locale: "en",
    catalogs: { en: { a: "A" }, ru: { a: "А" } },
  });
  const seen = [];
  const off = i18n.subscribe((code) => seen.push(code));

  i18n.setLocale("de");
  assert.equal(i18n.locale, "en");
  assert.deepEqual(seen, []);

  i18n.setLocale("ru");
  i18n.setLocale("ru");
  assert.equal(i18n.locale, "ru");
  assert.deepEqual(seen, ["ru"]);

  off();
  i18n.setLocale("en");
  assert.deepEqual(seen, ["ru"]);
});

test("lookup translates exact English text and {n} patterns, and is null in English", () => {
  const i18n = createI18n({
    locale: "ru",
    catalogs: {
      en: { Inbox: "Inbox" },
      ru: {
        Inbox: "Входящие",
        "{0} / {1} active agents": "{0} / {1} активных агентов",
      },
    },
  });
  assert.equal(i18n.lookup("Inbox"), "Входящие");
  assert.equal(i18n.lookup("3 / 5 active agents"), "3 / 5 активных агентов");
  assert.equal(i18n.lookup("Unknown text"), null);

  const en = createI18n({ locale: "en", catalogs: { en: { Inbox: "Inbox" } } });
  assert.equal(en.lookup("Inbox"), null);
});
