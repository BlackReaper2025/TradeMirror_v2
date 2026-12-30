import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function connector(request) {
  const source = readFileSync(new URL("../src/lib/googleSheets.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const api = {
    homeDir: async () => "/fixture",
    join: async (...parts) => parts.join("/"),
    invoke: async (cmd, { path }) => {
      assert.equal(cmd, "read_credentials_file");
      assert.equal(path, "/fixture/.trademirror/sheets-api-key.txt");
      return " test-only-value\n";
    },
  };
  const exports = {};
  new Function("exports", "require", "fetch", code)(exports, () => api, request);
  return exports.fetchSheetRows;
}

const metadata = { sheets: [{properties: {title: "EURUSD_Daily", gridProperties: {rowCount: 3}}}] };

test("Sheets uses the Mac key only in the header and reads the most recent row", async () => {
  let calls = 0;
  const load = connector(async (url, init) => {
    assert.equal(new URL(url).origin, "https://sheets.googleapis.com");
    assert(!url.includes("test-only-value") && !url.includes("key="));
    assert.equal(init.headers["X-Goog-Api-Key"], "test-only-value");
    assert.equal(init.redirect, "error");
    if (++calls === 1) return Response.json(metadata);
    assert(decodeURIComponent(url).endsWith("EURUSD_Daily!A1:CZ3"));
    return Response.json({values: [["Date", "Close"], ["2026-01-03", "1.113"], ["2026-01-04", "1.125"]]});
  });
  const rows = await load(1);
  assert.equal(calls, 2);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].close, 1.125);
});

test("Sheets failure messages exclude provider response content", async () => {
  for (const failureAt of [1, 2]) {
    let calls = 0;
    const load = connector(async () => ++calls === failureAt
      ? Response.json({error: "test-only-value"}, {status: 403})
      : Response.json(metadata));
    await assert.rejects(load(), err => err.message.includes("403") && !err.message.includes("test-only-value"));
  }
});
