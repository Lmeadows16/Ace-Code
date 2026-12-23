const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function element(value = "") {
  return {
    value, textContent: "", dataset: {}, hidden: false, disabled: false, checked: false,
    children: [], events: {},
    addEventListener(type, listener) { this.events[type] = listener; },
    appendChild(child) { this.children.push(child); child.parent = this; },
    replaceChildren(...children) { this.children = children; },
    focus() {},
    checkValidity: () => true
  };
}

function group(type) {
  const node = element();
  node.dataset.serviceType = type;
  const fields = Object.fromEntries([
    "screenWidth", "screenHeight", "quantity", "material", "addCorners",
    "cornerQty", "bladeService", "quotedPrice"
  ].map(name => [name, element(name === "quantity" && type === "blade" ? "1" : "")]));
  const classes = Object.fromEntries([
    ".remove-btn", ".corner-label", ".quote-field", ".unit-price", ".corner-price", ".total-price"
  ].map(name => [name, element()]));
  node.querySelector = selector => {
    const field = selector.match(/\[name=["']([^"']+)["']\]/);
    if (field) return fields[field[1]];
    if (selector === "input") return fields.screenWidth;
    if (selector === ".corner-label" && type === "blade") return null;
    return classes[selector];
  };
  node.cloneNode = () => group(type);
  node.remove = () => {
    node.parent.children = node.parent.children.filter(child => child !== node);
  };
  return node;
}

async function openForm() {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  get("screen-template").content = { firstElementChild: group("screen") };
  get("blade-template").content = { firstElementChild: group("blade") };
  get("screens-container").querySelectorAll = () => get("screens-container").children;
  let init;
  const calls = [];
  const alerts = [];
  const sandbox = {
    document: {
      addEventListener: (type, listener) => { init = listener; },
      getElementById: get,
      querySelector: () => get("submit"),
      createElement: () => element()
    },
    fetch: async url => {
      calls.push(url);
      return { ok: true, json: async () => ({
        taxRate: 0.1025, cornerPrice: 7,
        bladeServices: [{ id: "mower-blade", name: "Mower Blade", price: 7 }],
        screenPresets: [{ w: 24, h: 30, laborDefault: 20, materials: {} }],
        glassPresets: [{ w: 24, h: 30, price: 10, labor: 30 }]
      }) };
    },
    alert: message => alerts.push(message),
    console, setTimeout, clearTimeout
  };
  vm.runInNewContext(script, sandbox);
  await init();
  return { get, calls, alerts };
}

test("intake starts with an empty service list and zero totals", async () => {
  assert.match(html, /<div id="screens-container"><\/div>/);
  assert.match(html, /<template id="screen-template">/);
  const { get } = await openForm();
  assert.equal(get("screens-container").children.length, 0);
  assert.equal(get("service-empty-state").hidden, false);
  assert.equal(get("summary-grand").textContent, "Grand Total: $0.00");
});

test("employees can start with sharpening without creating a screen", async () => {
  const { get } = await openForm();
  get("add-blade").events.click();
  const items = get("screens-container").children;
  assert.equal(items.length, 1);
  assert.equal(items[0].dataset.serviceType, "blade");
  assert.equal(get("service-empty-state").hidden, true);
});

test("removing the last service returns to an empty list", async () => {
  const { get } = await openForm();
  get("add-screen").events.click();
  get("screens-container").children[0].querySelector(".remove-btn").events.click();
  assert.equal(get("screens-container").children.length, 0);
  assert.equal(get("service-empty-state").hidden, false);
  assert.equal(get("summary-grand").textContent, "Grand Total: $0.00");
});

test("new screen entries never inherit previous measurements", async () => {
  const { get } = await openForm();
  get("add-screen").events.click();
  get("screens-container").children[0].querySelector('[name="screenWidth"]').value = "99";
  get("add-screen").events.click();
  assert.equal(get("screens-container").children[1].querySelector('[name="screenWidth"]').value, "");
});

test("a ticket without services is rejected before saving", async () => {
  const { get, calls, alerts } = await openForm();
  await get("repairForm").events.submit({ preventDefault() {}, target: get("repairForm") });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Add a screen/);
  assert.equal(calls.length, 1); // Initial pricing request only.
});
