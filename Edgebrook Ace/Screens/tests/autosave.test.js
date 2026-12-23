const test = require("node:test");
const assert = require("node:assert/strict");
const { createAutosave } = require("../admin/autosave.js");

test("rapid edits coalesce into the latest value and unchanged values do not write", async () => {
  let value = 7;
  const writes = [];
  const save = createAutosave({
    read: () => ({ price: value }),
    write: async payload => { writes.push(payload); }
  });
  value = 8;
  save.schedule();
  value = 9;
  save.schedule();
  assert.equal(writes.length, 0);
  assert.equal(save.pending, true);
  assert.equal(await save.flush(), true);
  assert.deepEqual(writes, [{ price: 9 }]);
  assert.equal(save.pending, false);
  save.schedule();
  await save.flush();
  assert.equal(writes.length, 1);
});

test("edits during a save are serialized and no newer value is lost", async () => {
  let value = 1;
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  const writes = [];
  let active = 0;
  const save = createAutosave({
    read: () => ({ price: value }),
    write: async payload => {
      assert.equal(++active, 1);
      writes.push(payload);
      if (payload.price === 2) await paused;
      active--;
    }
  });
  value = 2;
  save.schedule();
  const first = save.flush();
  value = 3;
  save.schedule();
  const second = save.flush();
  assert.equal(first, second);
  release();
  await first;
  assert.deepEqual(writes, [{ price: 2 }, { price: 3 }]);
  assert.equal(save.pending, false);
});

test("incomplete rows stay unsaved until valid, without writing partial data", async () => {
  let name = "Mower Blade";
  const writes = [];
  const states = [];
  const save = createAutosave({
    read() {
      if (!name.trim()) throw new Error("enter a tool name");
      return { name };
    },
    write: async payload => { writes.push(payload); },
    onStatus: state => states.push(state)
  });
  name = "";
  save.schedule();
  assert.equal(await save.flush(), false);
  assert.equal(save.pending, true);
  assert.equal(writes.length, 0);
  assert.equal(states.at(-1), "incomplete");
  name = "Hatchet";
  save.schedule();
  assert.equal(await save.flush(), true);
  assert.deepEqual(writes, [{ name: "Hatchet" }]);
});

test("failed requests remain pending and can be retried", async () => {
  let value = 1;
  let fail = true;
  const save = createAutosave({
    read: () => ({ price: value }),
    write: async () => { if (fail) throw new Error("Offline"); }
  });
  value = 2;
  save.schedule();
  assert.equal(await save.flush(), false);
  assert.equal(save.pending, true);
  fail = false;
  assert.equal(await save.flush(), true);
  assert.equal(save.pending, false);
});

test("removing a newly created tool during its save queues the removal next", async () => {
  let tools = [];
  const removed = new Set();
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  const writes = [];
  const save = createAutosave({
    read: () => ({ tools: [...tools], removed: [...removed] }),
    write: async payload => {
      writes.push(payload);
      if (payload.tools.length) await paused;
    },
    onSaved: payload => payload.removed.forEach(id => removed.delete(id))
  });
  tools = ["new-tool"];
  save.schedule();
  const pending = save.flush();
  tools = [];
  removed.add("new-tool");
  save.schedule(true);
  release();
  await pending;
  assert.deepEqual(writes, [
    { tools: ["new-tool"], removed: [] },
    { tools: [], removed: ["new-tool"] }
  ]);
  assert.equal(save.pending, false);
});
