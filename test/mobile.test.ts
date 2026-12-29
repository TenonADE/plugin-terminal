import assert from "node:assert/strict";
import { test } from "node:test";
import { chunks, ControlKey, keys, pasted } from "../ui/mobile-input.ts";

test("辅助键和 Ctrl 组合使用终端键码", () => {
  assert.deepEqual(Object.values(keys), ["\x1b", "\t", "", "\x1b[D", "\x1b[A", "\x1b[B", "\x1b[C"]);
  const ctrl = new ControlKey();
  for (const [key, expected] of [
    ["c", "\x03"], ["D", "\x04"], ["z", "\x1a"], ["[", "\x1b"], [" ", "\0"], ["?", "\x7f"],
    [keys["←"], "\x1b[1;5D"], ["\x1bOC", "\x1b[1;5C"], [keys.Tab, "\t"], ["中文", "中文"],
  ]) {
    ctrl.pressed = true;
    assert.equal(ctrl.apply(key), expected);
    assert.equal(ctrl.apply(key), key);
  }
});

test("多行粘贴只包一次，分帧不会切开中文或代理对", () => {
  assert.equal(pasted("a\nb\r\nc\rd", false), "a\rb\rc\rd");
  const text = "文".repeat(99_993) + "🙂\n第二行";
  const parts = [...chunks(pasted(text, true))];
  assert.equal(parts.length, 2);
  assert.ok(parts.every(part => part.length <= 100_000 && part.isWellFormed()));
  assert.equal(parts.join(""), "\x1b[200~" + text.replace("\n", "\r") + "\x1b[201~");
});
