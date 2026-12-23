import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("compiled CLI starts", () => {
  const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  assert.equal(execFileSync(process.execPath, [cli], {encoding: "utf8"}).trim(), "Laoban 2 — TypeScript bootstrap");
});
