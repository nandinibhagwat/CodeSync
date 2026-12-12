import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";

import { loadWithLf, removeCarriageReturns } from "../src/lib/lineEndings.js";

const docWith = (text) => {
  const doc = new Y.Doc();
  doc.getText("code").insert(0, text);
  return doc;
};

test("a room saved with Windows line endings keeps its lines", () => {
  const code = docWith("a\r\n\r\nb\nc\r\n").getText("code");

  removeCarriageReturns(code);

  assert.equal(code.toString(), "a\n\nb\nc\n");
});

test("two people opening the same old room end up with the same code", () => {
  const first = docWith("one\r\ntwo\r\nthree");
  const second = new Y.Doc();
  Y.applyUpdate(second, Y.encodeStateAsUpdate(first));

  removeCarriageReturns(first.getText("code"));
  removeCarriageReturns(second.getText("code"));
  Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
  Y.applyUpdate(second, Y.encodeStateAsUpdate(first));

  assert.equal(first.getText("code").toString(), "one\ntwo\nthree");
  assert.equal(second.getText("code").toString(), "one\ntwo\nthree");
});

test("text without Windows line endings is left alone", () => {
  const doc = docWith("a\nb\rc");
  let updates = 0;
  doc.on("update", () => (updates += 1));

  removeCarriageReturns(doc.getText("code"));

  assert.equal(doc.getText("code").toString(), "a\nb\rc");
  assert.equal(updates, 0);
});

test("the editor is switched to LF after its value is set", () => {
  // Like Monaco on Windows, setValue falls back to CRLF when the text has no line break.
  const model = {
    setValue(value) {
      this.value = value;
      this.eol = "\r\n";
    },
    setEOL(sequence) {
      this.eol = sequence === 0 ? "\n" : "\r\n";
    },
  };

  loadWithLf(docWith("single line").getText("code"), model);

  assert.deepEqual([model.value, model.eol], ["single line", "\n"]);
});
