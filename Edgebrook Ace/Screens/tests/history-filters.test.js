const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "../netlify/functions/repairs_list.js"), "utf8");
const rows = [
  { id: "blade", created_at: "2026-12-22", repair_date: "2026-12-22", employee_id: "2", customer_name: "New Customer", phone: "(555) 222-3333", repair_items: [{ service_type: "blade", material: "" }] },
  { id: "mixed", created_at: "2026-12-21", repair_date: "2026-12-21", employee_id: "2", customer_name: "Mixed Customer", phone: "(555) 222-4444", repair_items: [{ service_type: "screen", material: "Black Fiber" }, { service_type: "screen", material: "SS Glass" }, { service_type: "blade", material: "" }] },
  { id: "screen", created_at: "2026-12-20", repair_date: "2026-12-20", employee_id: "1", customer_name: "Screen Customer", phone: "(555) 111-3333", repair_items: [{ service_type: "screen", material: "Pet Screen" }] },
  { id: "empty", created_at: "2026-12-19", repair_date: "2026-12-19", employee_id: "1", customer_name: "No Items", phone: "", repair_items: [] },
  { id: "glass", created_at: "2026-01-01", repair_date: "2026-01-01", employee_id: "1", customer_name: "Glass Customer", phone: "(555) 123-4567", repair_items: [{ service_type: "screen", material: "DS Glass" }] },
  { id: "plexi", created_at: "2025-12-01", repair_date: "2025-12-01", employee_id: "1", customer_name: "Plexi Customer", phone: "(555) 987-6543", repair_items: [{ service_type: "screen", material: "Plexiglass" }] }
];

async function request(params = {}, options = {}) {
  const calls = [];
  const query = {};
  for (const method of ["select", "eq", "in", "not", "ilike", "gte", "lte", "order", "range"]) {
    query[method] = (...args) => { calls.push([method, ...args]); return query; };
  }
  query.then = (resolve, reject) => {
    let data = (options.rows || rows).filter(row => calls.every(([method, key, value]) => {
      if (typeof key === "string" && key.startsWith("matching_items.")) return true;
      if (method === "eq") return row[key] === value;
      if (method === "gte") return row[key] >= value;
      if (method === "lte") return row[key] <= value;
      if (method === "ilike" && key === "customer_name") {
        return row.customer_name.toLowerCase().includes(value.slice(1, -1).toLowerCase());
      }
      if (method === "ilike" && key === "phone") {
        return row.phone.replace(/\D/g, "").includes(value.replace(/%/g, ""));
      }
      return true;
    }));
    const itemFilters = calls.filter(call => typeof call[1] === "string" && call[1].startsWith("matching_items."));
    if (itemFilters.length) {
      data = data.filter(row => row.repair_items.some(item => itemFilters.every(([method, key, value]) => {
        const field = key.split(".")[1];
        if (method === "eq") return item[field] === value;
        if (method === "in") return value.includes(item[field]);
        if (method === "not") return !["SS Glass", "DS Glass", "Plexiglass"].includes(item[field]);
        return true;
      })));
    }
    const ordering = calls.filter(call => call[0] === "order");
    data.sort((a, b) => {
      for (const [, key, options] of ordering) {
        if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (options.ascending ? 1 : -1);
      }
      return 0;
    });
    const count = data.length;
    const [, start, end] = calls.filter(call => call[0] === "range").at(-1) || ["range", 0, 49];
    const rangeError = options.rangeError && start > 0;
    return Promise.resolve({
      data: data.slice(start, end + 1),
      count: rangeError ? null : count,
      error: rangeError ? { code: "PGRST103" } : options.dbError || null
    }).then(resolve, reject);
  };

  const secret = "history-test-secret";
  const payload = JSON.stringify({ exp: Date.now() + 60000 });
  const token = `${Buffer.from(payload).toString("base64url")}.${crypto.createHmac("sha256", secret).update(payload).digest("hex")}`;
  const sandbox = {
    exports: {}, Buffer, console,
    process: { env: { ADMIN_TOKEN_SECRET: secret } },
    require: name => {
      if (name === "crypto") return crypto;
      assert.equal(name, "@supabase/supabase-js");
      return { createClient: () => ({
        from(table) { assert.equal(table, "repairs"); return query; }
      }) };
    }
  };
  vm.runInNewContext(source, sandbox);
  const response = await sandbox.exports.handler({
    httpMethod: options.method || "GET",
    headers: { authorization: options.unauthorized ? "" : `Bearer ${token}` },
    queryStringParameters: params
  });
  return { response, calls, body: response.body.startsWith("{") ? JSON.parse(response.body) : null };
}

test("all history includes glass, plexiglass and mixed tickets with explicit labels", async () => {
  const { response, body } = await request();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(body.repairs.find(row => row.id === "glass").service_types, ["glass"]);
  assert.deepEqual(body.repairs.find(row => row.id === "plexi").service_types, ["glass"]);
  assert.deepEqual(body.repairs.find(row => row.id === "mixed").service_types, ["screen", "glass", "blade"]);
  assert.ok(body.repairs.some(row => row.id === "empty"));
  assert.equal(response.headers["Content-Type"], "application/json");
});

test("glass filtering happens before limiting and preserves all mixed-ticket labels", async () => {
  const { body, calls } = await request({ service: "glass", limit: "1" });
  assert.deepEqual(body.repairs.map(row => row.id), ["mixed"]);
  assert.deepEqual(body.repairs[0].service_types, ["screen", "glass", "blade"]);
  const selection = calls.find(call => call[0] === "select")[1];
  assert.ok(selection.includes("repair_items(service_type,material)"));
  assert.ok(selection.includes("matching_items:repair_items!inner"));
  assert.ok(calls.findIndex(call => call[0] === "in") < calls.findIndex(call => call[0] === "range"));
  assert.equal(calls.find(call => call[0] === "select")[2].count, "exact");
  assert.equal(body.pagination.total, 3);
});

test("screen filter excludes glass-only and blade-only tickets", async () => {
  const { body } = await request({ service: "screen" });
  assert.deepEqual(body.repairs.map(row => row.id), ["mixed", "screen"]);
});

test("sharpening filter includes mixed tickets", async () => {
  const { body } = await request({ service: "blade" });
  assert.deepEqual(body.repairs.map(row => row.id), ["blade", "mixed"]);
});

test("customer, formatted phone, employee and inclusive intake dates find older glass tickets", async () => {
  const { response, body } = await request({
    service: "glass", customer: "glass customer", phone: "5551234567",
    employee: "1", from: "2026-01-01", to: "2026-01-01", limit: "1"
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(body.repairs.map(row => row.id), ["glass"]);
});

test("invalid filters are rejected without querying Supabase", async () => {
  for (const params of [
    { service: "unknown" }, { from: "2026-02-30" }, { to: "yesterday" },
    { from: "2026-12-22", to: "2026-01-01" }, { limit: "-1" },
    { limit: "NaN" }, { limit: "1.5" }, { phone: "no digits" },
    { customer: "a".repeat(101) }, { page: "0" }, { page: "-1" },
    { page: "1.5" }, { page: "NaN" }, { page: String(Number.MAX_SAFE_INTEGER) }
  ]) {
    const { response, calls } = await request(params);
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  }
});

test("page size is capped at 200, not the total accessible history", async () => {
  const { calls } = await request({ limit: "1000" });
  assert.deepEqual(calls.find(call => call[0] === "range"), ["range", 0, 199]);
});

const manyRows = Array.from({ length: 451 }, (_, index) => ({
  id: `ticket-${String(index).padStart(4, "0")}`,
  created_at: "2026-12-22",
  repair_date: "2026-12-22",
  customer_name: "Test Customer",
  employee_id: "1",
  phone: "(555) 123-4567",
  repair_items: [{ service_type: index % 2 ? "blade" : "screen", material: index % 2 ? "" : "SS Glass" }]
}));

test("pagination reaches every ticket beyond 200 without overlap, including tied timestamps", async () => {
  const ids = [];
  for (const page of [1, 2, 3]) {
    const { response, body, calls } = await request({ limit: "200", page: String(page) }, { rows: manyRows });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(body.pagination, { page, pageSize: 200, total: 451, totalPages: 3 });
    assert.equal(body.repairs.length, page === 3 ? 51 : 200);
    assert.deepEqual(calls.find(call => call[0] === "range"),
      ["range", (page - 1) * 200, page * 200 - 1]);
    ids.push(...body.repairs.map(row => row.id));
    assert.deepEqual(calls.filter(call => call[0] === "order").map(call => call[1]), ["created_at", "id"]);
  }
  assert.equal(ids.length, 451);
  assert.equal(new Set(ids).size, 451);
  assert.equal(ids[0], "ticket-0450");
  assert.equal(ids.at(-1), "ticket-0000");
});

test("service filters and counts apply across all pages", async () => {
  const { body } = await request({ service: "glass", limit: "200", page: "2" }, { rows: manyRows });
  assert.deepEqual(body.pagination, { page: 2, pageSize: 200, total: 226, totalPages: 2 });
  assert.equal(body.repairs.length, 26);
  assert.ok(body.repairs.every(row => row.service_types.length === 1 && row.service_types[0] === "glass"));
});

test("out-of-range requests clamp to the last available page", async () => {
  const { body } = await request({ page: "100", limit: "200" }, { rows: manyRows });
  assert.equal(body.pagination.page, 3);
  assert.equal(body.repairs.length, 51);
});

test("PostgREST out-of-range errors recover to the first page", async () => {
  const { response, body } = await request({ page: "100" }, { rangeError: true });
  assert.equal(response.statusCode, 200);
  assert.equal(body.pagination.page, 1);
  assert.equal(body.repairs.length, rows.length);
});

test("empty filtered history has a valid first page with no next page", async () => {
  const { body } = await request({ customer: "Nonexistent Customer", page: "2" });
  assert.deepEqual(body.pagination, { page: 1, pageSize: 50, total: 0, totalPages: 1 });
  assert.deepEqual(body.repairs, []);
});

test("history requires admin authorization and GET", async () => {
  assert.equal((await request({}, { unauthorized: true })).response.statusCode, 401);
  assert.equal((await request({}, { method: "POST" })).response.statusCode, 405);
});

test("query failures are reported rather than returning an empty history", async () => {
  const { response } = await request({}, { dbError: { message: "Query failed" } });
  assert.equal(response.statusCode, 500);
});
