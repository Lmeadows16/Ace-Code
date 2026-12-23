const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "../netlify/functions/pricing_save.js"), "utf8");

async function save(bladeServices, options = {}) {
  const writes = [];
  const deletions = [];
  const secret = "pricing-test-secret";
  const payload = JSON.stringify({ exp: Date.now() + 60000 });
  const token = `${Buffer.from(payload).toString("base64url")}.${crypto.createHmac("sha256", secret).update(payload).digest("hex")}`;
  const sandbox = {
    exports: {}, Buffer,
    process: { env: { ADMIN_TOKEN_SECRET: secret } },
    require: name => {
      if (name === "crypto") return crypto;
      assert.equal(name, "@supabase/supabase-js");
      return { createClient: () => ({
        async rpc(name, { changes }) {
          assert.equal(name, "save_admin_changes");
          if (options.upsertError || options.deleteError) return { error: options.upsertError || options.deleteError };
          for (const table of ["settings", "glass_items", "screen_presets", "blade_services", "employees"]) {
            if (changes[table]?.length) writes.push({ table, data: changes[table] });
          }
          if (changes.deleted_blade_ids) {
            deletions.push({ table: "blade_services", column: "id", ids: changes.deleted_blade_ids });
          }
          return { error: null };
        }
      }) };
    }
  };
  vm.runInNewContext(options.source || source, sandbox);
  const response = await sandbox.exports.handler({
    httpMethod: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(options.payload || {
      taxRate: 0.1025, cornerPrice: 7,
      glassPresets: [], screenPresets: [], bladeServices,
      deletedBladeServiceIds: options.deletedBladeServiceIds
    })
  });
  return {
    response,
    writes: JSON.parse(JSON.stringify(writes)),
    deletions: JSON.parse(JSON.stringify(deletions))
  };
}

test("tool names and prices update by stable ID without rewriting saved tickets", async () => {
  const { response, writes } = await save([
    { id: "mower-blade", name: '  Mower Blade (21" & over)  ', price: 8 },
    { id: "axe", name: "Axe / Hatchet", price: null }
  ]);
  assert.equal(response.statusCode, 200);
  const catalog = writes.find(write => write.table === "blade_services").data;
  assert.deepEqual(catalog[0], {
    id: "mower-blade", name: 'Mower Blade (21" & over)', price: 8, sort_order: 1
  });
  assert.equal(catalog[1].name, "Axe / Hatchet");
  assert.equal(catalog[1].price, null);
  assert.equal(writes.some(write => ["repairs", "repair_items"].includes(write.table)), false);
});

test("tool-only autosaves leave unrelated pricing sections untouched", async () => {
  const { response, writes } = await save(undefined, {
    payload: { bladeServices: [{ id: "axe", name: "Hatchet", price: 6 }] }
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(writes.map(write => write.table), ["blade_services"]);
});

test("settings-only autosaves do not replace catalog sections", async () => {
  const { response, writes } = await save(undefined, { payload: { taxRate: 0.1025, cornerPrice: 8 } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(writes.map(write => write.table), ["settings"]);
});

test("incomplete glass, screen and settings payloads cannot trigger database writes", async () => {
  for (const payload of [
    { glassPresets: [{ sku: "", w: 24, h: 30, price: 5, labor: 20 }] },
    { glassPresets: [{ sku: "x", w: 0, h: 30, price: 5, labor: 20 }] },
    { screenPresets: [{ w: 24, h: 30, laborDefault: 20, materials: {} }] },
    { taxRate: -1 }, { cornerPrice: null }, {}
  ]) {
    const { response, writes, deletions } = await save(undefined, { payload });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(writes, []);
    assert.deepEqual(deletions, []);
  }
});

test("employee autosaves are transactional and reject incomplete or duplicate IDs", async () => {
  const employeeSource = fs.readFileSync(path.join(__dirname, "../netlify/functions/employees_save.js"), "utf8");
  const { response, writes } = await save(undefined, {
    source: employeeSource,
    payload: { employees: [{ employee_id: "52", name: "Test Employee" }] }
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(writes, [{ table: "employees", data: [{ employee_id: "52", name: "Test Employee" }] }]);
  for (const employees of [
    [{ employee_id: "52", name: "" }],
    [{ employee_id: "", name: "Test" }],
    [{ employee_id: "52", name: "A" }, { employee_id: "52", name: "B" }]
  ]) {
    const result = await save(undefined, { source: employeeSource, payload: { employees } });
    assert.equal(result.response.statusCode, 400);
    assert.deepEqual(result.writes, []);
  }
});

test("blank or excessively long tool names are rejected before any writes", async () => {
  for (const name of ["", "   ", "a".repeat(101)]) {
    const { response, writes } = await save([{ id: "mower-blade", name, price: 7 }]);
    assert.equal(response.statusCode, 400);
    assert.deepEqual(writes, []);
  }
});

test("new tools save with their generated ID and no automatic deletions", async () => {
  const { response, writes, deletions } = await save([
    { id: "550e8400-e29b-41d4-a716-446655440000", name: "Hatchet", price: 6 }
  ]);
  assert.equal(response.statusCode, 200);
  assert.equal(writes.find(write => write.table === "blade_services").data[0].id,
    "550e8400-e29b-41d4-a716-446655440000");
  assert.deepEqual(deletions, []);
});

test("removing tools deletes only the explicit catalog IDs, not saved tickets", async () => {
  const { response, writes, deletions } = await save([
    { id: "mower-blade", name: "Mower Blade", price: 7 }
  ], { deletedBladeServiceIds: ["axe"] });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(deletions, [{ table: "blade_services", column: "id", ids: ["axe"] }]);
  assert.equal(writes.some(write => ["repairs", "repair_items"].includes(write.table)), false);
});

test("all tools can be explicitly removed, leaving an empty catalog", async () => {
  const { response, writes, deletions } = await save([], {
    deletedBladeServiceIds: ["axe", "mower-blade"]
  });
  assert.equal(response.statusCode, 200);
  assert.equal(writes.some(write => write.table === "blade_services"), false);
  assert.deepEqual(deletions[0].ids, ["axe", "mower-blade"]);
});

test("an empty list without explicit removals does not delete tools", async () => {
  const { response, deletions } = await save([]);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(deletions, []);
});

test("failed tool additions do not delete existing tools", async () => {
  const { response, deletions } = await save([
    { id: "new-tool", name: "New tool", price: 5 }
  ], {
    deletedBladeServiceIds: ["axe"],
    upsertError: { message: "Save failed" }
  });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(deletions, []);
});

test("failed removal is not reported as a successful save", async () => {
  const { response } = await save([], {
    deletedBladeServiceIds: ["axe"],
    deleteError: { message: "Delete failed" }
  });
  assert.equal(response.statusCode, 500);
});

test("invalid, duplicate or conflicting tool IDs are rejected before writes", async () => {
  const axe = { id: "axe", name: "Axe", price: 5 };
  for (const [tools, removed] of [
    [[axe], ["axe"]],
    [[axe, axe], []],
    [[], ["axe", "axe"]],
    [[], [""]],
    [[], null],
    [undefined, ["axe"]]
  ]) {
    const { response, writes, deletions } = await save(tools, { deletedBladeServiceIds: removed });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(writes, []);
    assert.deepEqual(deletions, []);
  }
});
