const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../admin/admin.js"), "utf8");
const binding = source.slice(source.indexOf("function bindAutosave("), source.indexOf("function validRows("));
const navigation = source.slice(source.indexOf("  let switching = false;"), source.indexOf("  // Wire tab buttons"));

test("missing autosave status or retry elements do not throw", () => {
  let callbacks;
  const globalStatus = { textContent: "", dataset: {} };
  const sandbox = {
    activeAutosaves: [],
    document: { getElementById: () => globalStatus },
    createAutosave(options) {
      callbacks = options;
      return { schedule() {}, flush: async () => true };
    }
  };
  vm.runInNewContext(`${binding}\nthis.bind = bindAutosave;`, sandbox);
  sandbox.bind({ addEventListener() {} }, { read() {}, write() {}, status: null, retry: null });
  assert.doesNotThrow(() => callbacks.onStatus("saved", "All changes saved"));
  assert.equal(globalStatus.textContent, "All changes saved");
  assert.equal(globalStatus.dataset.state, "saved");
  sandbox.document.getElementById = () => null;
  assert.doesNotThrow(() => callbacks.onStatus("saving", "Saving…"));
});

function controller(saves = []) {
  const rendered = [];
  const messages = [];
  const sandbox = {
    activeAutosaves: saves,
    node: { querySelectorAll: () => [] },
    setStatus: message => messages.push(message),
    renderPricingTab: () => rendered.push("pricing"),
    renderEmployeesTab: () => rendered.push("employees"),
    renderHistoryTab: () => rendered.push("history"),
    console: { error() {} }
  };
  vm.runInNewContext(`${navigation}\nthis.switchTab = setActive;`, sandbox);
  return { sandbox, rendered, messages };
}

test("unchanged pricing does not flush saves or block Employees and History", async () => {
  const { sandbox, rendered } = controller([{
    pending: false,
    flush() { throw new Error("An unchanged section should not be flushed"); }
  }]);
  await sandbox.switchTab("employees");
  await sandbox.switchTab("history");
  assert.deepEqual(rendered, ["employees", "history"]);
});

test("navigation recovers after an unexpected save error", async () => {
  const { sandbox, rendered, messages } = controller([{
    pending: true, flush: async () => { throw new Error("Save error"); }
  }]);
  await sandbox.switchTab("history");
  assert.equal(rendered.length, 0);
  assert.match(messages.at(-1), /unsaved changes/);
  sandbox.activeAutosaves = [];
  await sandbox.switchTab("history");
  assert.deepEqual(rendered, ["history"]);
});

test("incomplete changes remain protected without permanently locking navigation", async () => {
  const { sandbox, rendered } = controller([{ pending: true, flush: async () => false }]);
  await sandbox.switchTab("employees");
  assert.equal(rendered.length, 0);
  sandbox.activeAutosaves = [{ pending: true, flush: async () => true }];
  await sandbox.switchTab("employees");
  assert.deepEqual(rendered, ["employees"]);
});
