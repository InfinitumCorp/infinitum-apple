// Tests for translateDom in the vendored i18n runtime, against a minimal fake DOM.
// Run from the repo root with: node --test Extensions/Architect/tests/translate-dom.test.mjs
// No browser and no jsdom: the fake implements only what translateDom touches
// (element/text nodes, attributes, parentElement, a TreeWalker, and document.title).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createI18n, translateDom } from "../Resources/src/i18n/i18n.js";

const ELEMENT = 1;
const TEXT = 3;

class FakeNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.childNodes = [];
  }
  append(...nodes) {
    for (const n of nodes) {
      n.parentElement = this;
      this.childNodes.push(n);
    }
    return this;
  }
}

class FakeText extends FakeNode {
  constructor(doc, value) {
    super(TEXT, doc);
    this.nodeValue = value;
  }
}

class FakeElement extends FakeNode {
  constructor(doc, tagName, attrs = {}) {
    super(ELEMENT, doc);
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map(Object.entries(attrs));
    this.isContentEditable = false;
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  hasAttribute(name) { return this.attributes.has(name); }
}

// Depth-first walk. acceptNode returns 1 (accept, descend), 2 (reject, skip the subtree).
class FakeDocument extends FakeNode {
  constructor(title = "") {
    super(9, null);
    this.ownerDocument = null;
    this.title = title;
  }
  createTreeWalker(root, _whatToShow, filter) {
    const order = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        const verdict = filter.acceptNode(child);
        if (verdict === 2) continue;
        if (verdict === 1) order.push(child);
        visit(child);
      }
    };
    visit(root);
    return { nextNode: () => order.shift() ?? null };
  }
}

function page() {
  const doc = new FakeDocument("Inbox");
  const body = new FakeElement(doc, "body");
  doc.append(body);
  return { doc, body };
}

const catalogs = {
  en: {},
  ru: {
    "Inbox": "Входящие",
    "Save": "Сохранить",
    "Search": "Поиск",
    "Compose": "Написать",
    "Hello": "Привет",
    "Ready": "Готово",
  },
};

test("translateDom translates text nodes in place and keeps their surrounding whitespace", () => {
  const { doc, body } = page();
  const label = new FakeText(doc, "  Inbox \n");
  body.append(new FakeElement(doc, "span").append(label));
  const i18n = createI18n({ locale: "ru", catalogs, autoApply: false });
  const dom = translateDom(i18n, body);
  assert.equal(label.nodeValue, "  Входящие \n");
  dom.stop();
});

test("translateDom leaves English text and unknown strings as they were", () => {
  const { doc, body } = page();
  const known = new FakeText(doc, "Inbox");
  const unknown = new FakeText(doc, "Something else");
  body.append(known, unknown);
  const i18n = createI18n({ locale: "en", catalogs, autoApply: false });
  translateDom(i18n, body).stop();
  assert.equal(known.nodeValue, "Inbox");
  assert.equal(unknown.nodeValue, "Something else");
});

test("translateDom skips translate=\"no\" subtrees and code-like tags", () => {
  const { doc, body } = page();
  const userContent = new FakeElement(doc, "div", { translate: "no" });
  const userText = new FakeText(doc, "Inbox");
  userContent.append(userText);
  const code = new FakeElement(doc, "code");
  const codeText = new FakeText(doc, "Save");
  code.append(codeText);
  const visible = new FakeText(doc, "Save");
  body.append(userContent, code, visible);
  const i18n = createI18n({ locale: "ru", catalogs, autoApply: false });
  translateDom(i18n, body).stop();
  assert.equal(userText.nodeValue, "Inbox", "user content is never translated");
  assert.equal(codeText.nodeValue, "Save", "code is never translated");
  assert.equal(visible.nodeValue, "Сохранить", "ordinary text next to them still is");
});

test("translateDom translates UI attributes but not inside translate=\"no\"", () => {
  const { doc, body } = page();
  const search = new FakeElement(doc, "input", { placeholder: "Search" });
  const hidden = new FakeElement(doc, "div", { translate: "no" });
  const userInput = new FakeElement(doc, "input", { placeholder: "Search" });
  hidden.append(userInput);
  body.append(search, hidden);
  const i18n = createI18n({ locale: "ru", catalogs, autoApply: false });
  translateDom(i18n, body).stop();
  assert.equal(search.getAttribute("placeholder"), "Поиск");
  assert.equal(userInput.getAttribute("placeholder"), "Search");
});

test("translateDom re-translates when the language changes, back to English too", () => {
  const { doc, body } = page();
  const label = new FakeText(doc, "Compose");
  body.append(label);
  const i18n = createI18n({ locale: "en", catalogs, autoApply: false });
  const dom = translateDom(i18n, body);
  assert.equal(label.nodeValue, "Compose");
  i18n.setLocale("ru");
  assert.equal(label.nodeValue, "Написать");
  i18n.setLocale("en");
  assert.equal(label.nodeValue, "Compose", "the English source is kept, so switching back restores it");
  dom.stop();
});

test("translateDom keeps text that was edited while a language was shown as the new source", () => {
  const { doc, body } = page();
  const label = new FakeText(doc, "Ready");
  body.append(label);
  const i18n = createI18n({ locale: "ru", catalogs, autoApply: false });
  const dom = translateDom(i18n, body);
  assert.equal(label.nodeValue, "Готово");
  // The page writes new English text into the node; it must be translated, not kept stale.
  label.nodeValue = "Hello";
  dom.refresh();
  assert.equal(label.nodeValue, "Привет");
  dom.stop();
});

test("translateDom translates the document title", () => {
  const { doc, body } = page();
  const i18n = createI18n({ locale: "ru", catalogs, autoApply: false });
  translateDom(i18n, body).stop();
  assert.equal(doc.title, "Входящие");
});

test("stop() unsubscribes, so a later language change no longer touches the page", () => {
  const { doc, body } = page();
  const label = new FakeText(doc, "Save");
  body.append(label);
  const i18n = createI18n({ locale: "en", catalogs, autoApply: false });
  const dom = translateDom(i18n, body);
  dom.stop();
  i18n.setLocale("ru");
  assert.equal(label.nodeValue, "Save");
});
