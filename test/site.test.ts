import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const site = new URL("../site/", import.meta.url);

test("phones get a small hero crop that covers the header at every width it serves", () => {
  const html = readFileSync(new URL("index.html", site), "utf8");
  const css = readFileSync(new URL("style.css", site), "utf8");
  const [, breakpoint, file, width, height] = html.match(
    /<source media="\(max-width: (\d+)px\)" srcset="([^"]+)" width="(\d+)" height="(\d+)">/,
  )!;
  const phone = css.slice(css.indexOf(`@media (max-width: ${breakpoint}px)`));
  const shortest = Number(phone.match(/header \{ height: clamp\((\d+)px/)![1]);

  assert.ok(Number(width) / Number(height) >= Number(breakpoint) / shortest);
  assert.ok(statSync(new URL(file, site)).size < 80_000);
});
