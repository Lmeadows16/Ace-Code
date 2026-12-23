const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "netlify/functions/repairs_create.js"), "utf8");
const services = [
  { id: "mower-blade", name: "Mower Blade", price: "7.00" },
  { id: "axe", name: "Axe", price: null }
];

function blade(overrides = {}) {
  return {
    service_type: "blade", blade_service_id: "mower-blade",
    tool_name: "Untrusted name", quantity: 2, unit_price: 7,
    unit_labor: 0, corner_cost: 0, ...overrides
  };
}

function screen() {
  return {
    service_type: "screen", width: 24, height: 30, material: "Black Fiber",
    quantity: 1, unit_price: 10, unit_labor: 20, corner_qty: 1, corner_cost: 7
  };
}

async function submit(items, taxTotal, options = {}) {
  let saved = null;
  const supabase = {
    from(table) {
      assert.ok(["blade_services", "settings"].includes(table));
      if (table === "blade_services") {
        return { select: async () => ({ data: services, error: options.pricingError || null }) };
      }
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: { value: 0.1025 }, error: null })
          })
        })
      };
    },
    async rpc(name, payload) {
      assert.equal(name, "create_service_ticket");
      saved = payload;
      return { data: { id: "ticket-1" }, error: options.saveError || null };
    }
  };
  const sandbox = {
    exports: {},
    require: name => {
      assert.equal(name, "@supabase/supabase-js");
      return { createClient: () => supabase };
    },
    process: { env: {} }
  };
  vm.runInNewContext(source, sandbox);
  const response = await sandbox.exports.handler({
    httpMethod: "POST",
    body: JSON.stringify({
      repair: { customer_name: "Test Customer", tax_total: taxTotal },
      items
    })
  });
  return { response, saved: saved && JSON.parse(JSON.stringify(saved)) };
}

test("blade-only tickets use one service fee without tax or extra labor", async () => {
  const { response, saved } = await submit([blade()], 0);
  assert.equal(response.statusCode, 200);
  assert.equal(saved.ticket.total_repairs, 2);
  assert.equal(saved.ticket.repair_total, 14);
  assert.equal(saved.ticket.labor_total, 0);
  assert.equal(saved.ticket.tax_total, 0);
  assert.equal(saved.ticket.grand_total, 14);
  assert.equal(saved.line_items[0].tool_name, "Mower Blade");
  assert.equal(saved.line_items[0].width, 0);
  assert.equal(saved.line_items[0].line_total, 14);
});

test("mixed tickets tax only screens while preserving labor and corners", async () => {
  const { response, saved } = await submit([screen(), blade()], 3.79);
  assert.equal(response.statusCode, 200);
  assert.equal(saved.ticket.total_repairs, 3);
  assert.equal(saved.ticket.repair_total, 31);
  assert.equal(saved.ticket.labor_total, 20);
  assert.equal(saved.ticket.tax_total, 3.79);
  assert.equal(saved.ticket.grand_total, 54.79);
  assert.equal(saved.line_items[0].line_total, 37);
  assert.equal(saved.line_items[0].material, "Black Fiber");
});

test("legacy screen payloads without a service type still save as screens", async () => {
  const item = screen();
  delete item.service_type;
  const { response, saved } = await submit([item], 3.79);
  assert.equal(response.statusCode, 200);
  assert.equal(saved.line_items[0].service_type, "screen");
  assert.equal(saved.line_items[0].blade_service_id, null);
});

test("axes accept a manually agreed price", async () => {
  const { response, saved } = await submit([
    blade({ blade_service_id: "axe", unit_price: 9, quantity: 1 })
  ], 0);
  assert.equal(response.statusCode, 200);
  assert.equal(saved.line_items[0].tool_name, "Axe");
  assert.equal(saved.ticket.tax_total, 0);
  assert.equal(saved.ticket.grand_total, 9);
});

test("fixed sharpening prices cannot be overridden", async () => {
  const { response, saved } = await submit([blade({ unit_price: 1 })], 0);
  assert.equal(response.statusCode, 409);
  assert.equal(saved, null);
});

test("unknown tools, negative quotes, fractional quantities and empty tickets are rejected", async () => {
  for (const items of [
    [blade({ blade_service_id: "unknown" })],
    [blade({ blade_service_id: "axe", unit_price: -1 })],
    [blade({ quantity: 1.5 })],
    []
  ]) {
    const { response, saved } = await submit(items, 0);
    assert.equal(response.statusCode, 400);
    assert.equal(saved, null);
  }
});

test("outdated screen tax totals are rejected before saving", async () => {
  const { response, saved } = await submit([screen()], 0);
  assert.equal(response.statusCode, 409);
  assert.equal(saved, null);
});

test("old clients adding tax to sharpening are rejected before saving", async () => {
  const { response, saved } = await submit([blade()], 1.44);
  assert.equal(response.statusCode, 409);
  assert.equal(saved, null);
});

test("database save failure is reported instead of success", async () => {
  const { response } = await submit([blade()], 0, { saveError: { message: "Transaction failed" } });
  assert.equal(response.statusCode, 500);
});

test("pricing failure prevents saving", async () => {
  const { response, saved } = await submit([blade()], 0, { pricingError: { message: "Missing table" } });
  assert.equal(response.statusCode, 500);
  assert.equal(saved, null);
});

test("frontend and changed Netlify functions have valid JavaScript syntax", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script);
  new vm.Script(script[1], { filename: "index.html inline script" });
  for (const file of [
    "admin/admin.js",
    "admin/autosave.js",
    "netlify/functions/repairs_create.js",
    "netlify/functions/pricing_get.js",
    "netlify/functions/pricing_save.js",
    "netlify/functions/repairs_list.js",
    "netlify/functions/employees_save.js"
  ]) {
    new vm.Script(fs.readFileSync(path.join(root, file), "utf8"), { filename: file });
  }
});
