import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openStore, schemaState, schemaVersion } from "./db.ts";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

test("the schema version is the statement count, and a comment is not a change", () => {
  const v = schemaVersion(schema);
  assert.ok(v.version > 100, `schema.sql has ${v.version} statements`);
  assert.equal(schemaVersion(`${schema}\n-- a note\n`).hash, v.hash, "an added comment changes nothing");
  assert.equal(schemaVersion(`${schema}\nCREATE TABLE IF NOT EXISTS x (a TEXT);`).version, v.version + 1, "a new statement is a new version");
});

test("migrate records the version, never moves it back, and says when the file was edited in place", async () => {
  const store = await openStore({ file: join(mkdtempSync(join(tmpdir(), "schema-")), "db.sqlite"), fresh: true });
  try {
    assert.equal((await schemaState(store, schema)).database.version, null, "a new database has none");
    await migrate(store, schema);
    const first = await schemaState(store, schema);
    assert.deepEqual([first.database.version, first.database.hash], [first.code.version, first.code.hash]);
    assert.equal(first.ahead || first.editedInPlace, false);

    /* a newer release brought it up, then an older one starts: the record stays where the newer one left it */
    await store.run("UPDATE schema_meta SET value = ? WHERE key = 'schema.version'", [String(first.code.version + 5)]);
    await migrate(store, schema);
    const rolledBack = await schemaState(store, schema);
    assert.equal(rolledBack.ahead, true);
    assert.equal(rolledBack.database.version, first.code.version + 5, "not moved backwards");

    /* the same number of statements but different text: edited instead of added to */
    await store.run("UPDATE schema_meta SET value = ? WHERE key = 'schema.version'", [String(first.code.version)]);
    await store.run("UPDATE schema_meta SET value = 'not-this-file' WHERE key = 'schema.hash'");
    assert.equal((await schemaState(store, schema)).editedInPlace, true);
    await migrate(store, schema);
    assert.equal((await schemaState(store, schema)).editedInPlace, false, "the next migrate records the file as it now is");
  } finally {
    await store.close();
  }
});
