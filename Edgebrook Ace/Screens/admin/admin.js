const app = document.getElementById("app");
let token = null;
let pricing = null;
let activeAutosaves = [];
window.addEventListener("beforeunload", event => {
  if (activeAutosaves.some(save => save.pending)) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function bindAutosave(container, { read, write, onSaved, status, retry }) {
  const save = createAutosave({
    read, write, onSaved,
    onStatus(state, message) {
      const target = status || document.getElementById("globalStatus");
      if (target) {
        target.textContent = message;
        target.dataset.state = state;
      }
      if (retry) retry.hidden = state !== "error";
    }
  });
  container.addEventListener("input", () => save.schedule());
  container.addEventListener("change", () => save.schedule(true));
  if (retry) retry.onclick = () => save.flush();
  activeAutosaves.push(save);
  return save;
}

function validRows(container, label) {
  for (const input of container.querySelectorAll("input")) {
    if (!input.checkValidity() || (input.required && !input.value.trim())) {
      throw new Error(`complete all ${label} fields, or remove the incomplete row.`);
    }
  }
}

function el(html) {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

function numberVal(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// async function api(path, opts = {}) {
//   const res = await fetch(path, opts);
//   const text = await res.text();
//   if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${text}`);
//   return text ? JSON.parse(text) : {};
// }

async function api(path, opts = {}) {
  if (typeof path !== "string") {
    console.error("api() called with NON-string path:", path);
    throw new Error("api() path must be a string (see console for caller).");
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${res.statusText}: ${text}`);
  return text ? JSON.parse(text) : {};
}


function money(n) {
  return `$${numberVal(n, 0).toFixed(2)}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function itemServiceLabel(item) {
  if (item.service_type === "blade") return "Sharpening";
  return ["SS Glass", "DS Glass", "Plexiglass"].includes(item.material) ? "Glass" : "Screen";
}

async function apiAuth(path, opts = {}) {
  return api(path, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      "Authorization": `Bearer ${token}`
    }
  });
}

function renderLogin() {
  app.innerHTML = "";
  const node = el(`
    <main class="login-shell">
      <div class="admin-brand"><img src="/ace-logo.png" alt="Edgebrook Ace Hardware"></div>
      <form class="login-form">
      <h1>Service admin</h1>
      <p>Enter the manager password.</p>
      <label for="pw">Password</label>
      <input id="pw" type="password" autocomplete="current-password" required />
      <button id="btn" type="submit" class="primary">Sign in</button>
      <p id="msg" class="login-error" role="alert"></p>
      </form>
      <a class="login-back" href="/">Back to service form</a>
    </main>
  `);
  app.appendChild(node);

  node.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    const button = node.querySelector("#btn");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Signing in…";
    node.querySelector("#msg").textContent = "";
    try {
      const password = node.querySelector("#pw").value;
      const out = await api("/.netlify/functions/admin_login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password })
      });
      token = out.token;
      await loadPricingAndRender();
    } catch (e) {
      node.querySelector("#msg").textContent = "Login failed.";
      console.error(e);
    } finally {
      button.disabled = false;
      button.textContent = "Sign in";
    }
  };
}

let employees = [];

async function loadPricingAndRender() {
  pricing = await api("/.netlify/functions/pricing_get", { cache: "no-store" });

  //Employees endpoint
  const emp = await api("/.netlify/functions/employees_get", { cache: "no-store" });
  employees = emp.employees || [];

  renderEditor();
}

function renderEditor() {
  app.innerHTML = "";

  const node = el(`
    <div class="admin-shell">
      <header class="admin-header">
        <div class="admin-brand"><img src="/ace-logo.png" alt="Edgebrook Ace Hardware"><p>Blade sharpening &amp; screen repairs</p></div>
        <div class="header-actions"><h1>Service admin</h1><a class="button-link" href="/">Service form</a></div>
      </header>
      <nav class="admin-nav" aria-label="Admin sections">
        <button data-tab="pricing" aria-controls="tabContent">Pricing</button>
        <button data-tab="employees" aria-controls="tabContent">Employees</button>
        <button data-tab="history" aria-controls="tabContent">History</button>
        <span id="globalStatus" class="status" role="status"></span>
      </nav>
      <main id="tabContent"></main>
      <footer class="admin-footer">Edgebrook Ace Hardware · 5423 W. Devon Ave · (773) 775-7205</footer>
    </div>
  `);

  app.appendChild(node);

  const tabContent = node.querySelector("#tabContent");
  const status = node.querySelector("#globalStatus");

  function setStatus(msg) {
    status.textContent = msg || "";
  }

  async function refreshEmployees() {
    const emp = await api("/.netlify/functions/employees_get", { cache: "no-store" });
    employees = emp.employees || [];
  }

  function renderPricingTab() {
    tabContent.innerHTML = "";

    const pricingNode = el(`
      <div>
        <h2>Service pricing</h2>
        <p class="section-intro">Changes save automatically after a short pause or when you leave a field. Sharpening is not taxed.</p>
        <div class="settings-bar">
          <label>Screen / glass tax rate
            <input id="tax" type="number" min="0" max="1" step="0.0001" required />
          </label>
          <label>Corner price ($)
            <input id="corner" type="number" min="0" step="0.01" required />
          </label>
          <button id="retrySettings" hidden>Retry</button>
        </div>

        <section class="pricing-section" aria-labelledby="glass-heading">
        <div class="section-header"><h3 id="glass-heading">Glass</h3><button id="addGlass">+ Add glass size</button></div>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Glass prices">
          <table id="glassTable">
            <thead>
              <tr>
                <th>SKU</th><th>Width (in)</th><th>Height (in)</th><th>Price ($)</th><th>Labor ($)</th><th>Remove</th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="autosave-status"><span id="glassStatus" class="status" role="status">Autosave on</span><button id="retryGlass" hidden>Retry</button></div>
        </section>

        <section class="pricing-section" aria-labelledby="screen-heading">
        <div class="section-header"><h3 id="screen-heading">Screen sizes &amp; materials</h3><button id="addScreen">+ Add screen size</button></div>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Screen prices">
          <table id="screenTable">
            <thead>
              <tr>
                <th>Width (in)</th><th>Height (in)</th><th>Labor ($)</th>
                <th>Silver Fiber</th><th>Black Fiber</th><th>Silver Aluminum</th><th>Black Aluminum</th><th>Pet Screen</th>
                <th>Remove</th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="autosave-status"><span id="screenStatus" class="status" role="status">Autosave on</span><button id="retryScreen" hidden>Retry</button></div>
        </section>

        <section class="pricing-section" aria-labelledby="blade-heading">
        <div class="section-header"><h3 id="blade-heading">Blade &amp; tool sharpening</h3><button id="addBlade">+ Add tool</button></div>
        <p class="section-intro">Add, edit, or remove tools — changes save automatically. Leave a price blank to require a quote at intake. Removing a tool does not change saved tickets.</p>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Sharpening prices">
          <table id="bladeTable">
            <thead><tr><th>Tool / size</th><th>Price ($)</th><th>Remove</th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="autosave-status"><span id="bladeStatus" class="status" role="status">Autosave on</span><button id="retryBlade" hidden>Retry</button></div>
        </section>
        <p class="pricing-note">Edits save automatically; wait for “All changes saved” before refreshing. Tax applies only to screen/glass services. Enter tax as a decimal: 0.1025 = 10.25%.</p>
      </div>
    `);

    tabContent.appendChild(pricingNode);

    // fill settings
    pricingNode.querySelector("#tax").value = pricing.taxRate;
    pricingNode.querySelector("#corner").value = pricing.cornerPrice;

    const saves = {};
    const glassBody = pricingNode.querySelector("#glassTable tbody");
    function addGlassRow(row = { sku: "", w: 0, h: 0, price: 0, labor: 0 }) {
      const tr = el(`<tr>
        <td><input data-k="sku" required style="width:120px" /></td>
        <td><input data-k="w" type="number" min="1" required style="width:70px" /></td>
        <td><input data-k="h" type="number" min="1" required style="width:70px" /></td>
        <td><input data-k="price" type="number" min="0" required step="0.01" style="width:90px" /></td>
        <td><input data-k="labor" type="number" min="0" required step="0.01" style="width:90px" /></td>
        <td><button data-del aria-label="Remove glass size">Remove</button></td>
      </tr>`);

      tr.querySelector('[data-k="sku"]').value = row.sku ?? "";
      tr.querySelector('[data-k="w"]').value = row.w ?? 0;
      tr.querySelector('[data-k="h"]').value = row.h ?? 0;
      tr.querySelector('[data-k="price"]').value = row.price ?? 0;
      tr.querySelector('[data-k="labor"]').value = row.labor ?? 0;
      tr.querySelector('[data-del]').onclick = () => { tr.remove(); saves.glass.schedule(true); };
      glassBody.appendChild(tr);
      return tr;
    }
    (pricing.glassPresets || []).forEach(addGlassRow);
    pricingNode.querySelector("#addGlass").onclick = () => {
      addGlassRow().querySelector("input").focus();
      saves.glass.schedule();
    };

    const screenBody = pricingNode.querySelector("#screenTable tbody");
    const mats = ["Silver Fiber", "Black Fiber", "Silver Aluminum", "Black Aluminum", "Pet Screen"];

    function addScreenRow(p = null) {
      const base = p || { w: 0, h: 0, laborDefault: 0, materials: {} };
      const mp = (m) => numberVal(base.materials?.[m]?.price, 0);

      const tr = el(`<tr>
        <td><input data-k="w" type="number" min="1" required style="width:70px" /></td>
        <td><input data-k="h" type="number" min="1" required style="width:70px" /></td>
        <td><input data-k="laborDefault" type="number" min="0" required step="0.01" style="width:90px" /></td>
        ${mats.map(m => `<td><input data-m="${m}" type="number" min="0" required step="0.01" style="width:110px" /></td>`).join("")}
        <td><button data-del aria-label="Remove screen size">Remove</button></td>
      </tr>`);

      tr.querySelector('[data-k="w"]').value = base.w ?? 0;
      tr.querySelector('[data-k="h"]').value = base.h ?? 0;
      tr.querySelector('[data-k="laborDefault"]').value = base.laborDefault ?? 0;
      mats.forEach(m => tr.querySelector(`[data-m="${m}"]`).value = mp(m));
      tr.querySelector('[data-del]').onclick = () => { tr.remove(); saves.screen.schedule(true); };
      screenBody.appendChild(tr);
      return tr;
    }

    (pricing.screenPresets || []).forEach(addScreenRow);
    pricingNode.querySelector("#addScreen").onclick = () => {
      addScreenRow().querySelector("input").focus();
      saves.screen.schedule();
    };

    const bladeBody = pricingNode.querySelector("#bladeTable tbody");
    const deletedBladeIds = new Set();
    function addBladeRow(service = { id: crypto.randomUUID(), name: "", price: null }) {
      const tr = el(`<tr>
        <td><input data-k="name" type="text" required maxlength="100" aria-label="Tool name" style="width:320px" /></td>
        <td><input data-k="price" type="number" min="0" step="0.01" placeholder="Quote required" style="width:140px" /></td>
        <td><button data-del aria-label="Remove tool">Remove</button></td>
      </tr>`);
      tr.dataset.id = service.id;
      tr.querySelector('[data-k="name"]').value = service.name;
      tr.querySelector('[data-k="price"]').setAttribute("aria-label", `${service.name || "Tool"} price`);
      tr.querySelector('[data-k="price"]').value = service.price ?? "";
      tr.querySelector('[data-del]').onclick = () => {
        // Also track a new tool removed during its in-flight creation request.
        deletedBladeIds.add(service.id);
        tr.remove();
        saves.blade.schedule(true);
      };
      bladeBody.appendChild(tr);
      return tr;
    }
    (pricing.bladeServices || []).forEach(addBladeRow);
    pricingNode.querySelector("#addBlade").onclick = () => {
      addBladeRow().querySelector('[data-k="name"]').focus();
      saves.blade.schedule();
    };

    const writePricing = payload => apiAuth("/.netlify/functions/pricing_save", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const options = (statusId, retryId) => ({
      write: writePricing,
      status: pricingNode.querySelector(`#${statusId}`),
      retry: pricingNode.querySelector(`#${retryId}`)
    });
    bindAutosave(pricingNode.querySelector(".settings-bar"), {
      ...options("pricingStatus", "retrySettings"),
      read() {
        validRows(pricingNode.querySelector(".settings-bar"), "tax and corner");
        return {
          taxRate: Number(pricingNode.querySelector("#tax").value),
          cornerPrice: Number(pricingNode.querySelector("#corner").value)
        };
      },
      onSaved: payload => Object.assign(pricing, payload)
    });
    saves.glass = bindAutosave(glassBody, {
      ...options("glassStatus", "retryGlass"),
      read() {
        validRows(glassBody, "glass");
        const glassPresets = [...glassBody.querySelectorAll("tr")].map(tr => ({
          sku: tr.querySelector('[data-k="sku"]').value.trim(),
          w: Number(tr.querySelector('[data-k="w"]').value),
          h: Number(tr.querySelector('[data-k="h"]').value),
          price: Number(tr.querySelector('[data-k="price"]').value),
          labor: Number(tr.querySelector('[data-k="labor"]').value)
        }));
        if (new Set(glassPresets.map(g => g.sku)).size !== glassPresets.length) throw new Error("use a different SKU for each glass row.");
        return { glassPresets };
      },
      onSaved: payload => { pricing.glassPresets = payload.glassPresets; }
    });
    saves.screen = bindAutosave(screenBody, {
      ...options("screenStatus", "retryScreen"),
      read() {
        validRows(screenBody, "screen");
        const screenPresets = [...screenBody.querySelectorAll("tr")].map(tr => ({
          w: Number(tr.querySelector('[data-k="w"]').value),
          h: Number(tr.querySelector('[data-k="h"]').value),
          laborDefault: Number(tr.querySelector('[data-k="laborDefault"]').value),
          materials: Object.fromEntries(mats.map(m => [
            m, { price: Number(tr.querySelector(`[data-m="${m}"]`).value) }
          ]))
        }));
        if (new Set(screenPresets.map(p => `${p.w}:${p.h}`)).size !== screenPresets.length) throw new Error("use a different size for each screen row.");
        return { screenPresets };
      },
      onSaved: payload => { pricing.screenPresets = payload.screenPresets; }
    });
    saves.blade = bindAutosave(bladeBody, {
      ...options("bladeStatus", "retryBlade"),
      read() {
        validRows(bladeBody, "tool");
        return {
          bladeServices: [...bladeBody.querySelectorAll("tr")].map(tr => ({
            id: tr.dataset.id,
            name: tr.querySelector('[data-k="name"]').value.trim(),
            price: tr.querySelector('[data-k="price"]').value === "" ? null : Number(tr.querySelector('[data-k="price"]').value)
          })),
          deletedBladeServiceIds: [...deletedBladeIds]
        };
      },
      onSaved(payload) {
        pricing.bladeServices = payload.bladeServices;
        payload.deletedBladeServiceIds.forEach(id => deletedBladeIds.delete(id));
      }
    });
  }

  function renderEmployeesTab() {
    tabContent.innerHTML = "";

    const empNode = el(`
      <div>
        <h2>Employees</h2>
        <p class="section-intro">Employee changes save automatically. Complete both fields when adding an employee.</p>
        <div class="toolbar">
          <button id="addEmp">+ Add employee</button>
          <span id="empStatus" class="status" role="status">Autosave on</span>
          <button id="retryEmp" hidden>Retry</button>
        </div>

        <div class="table-scroll" tabindex="0" role="region" aria-label="Employee directory">
          <table>
            <thead>
              <tr>
                <th>Employee ID</th><th>Name</th><th>Remove</th>
              </tr>
            </thead>
            <tbody id="empBody"></tbody>
          </table>
        </div>
      </div>
    `);

    tabContent.appendChild(empNode);

    const empBody = empNode.querySelector("#empBody");
    const empStatus = empNode.querySelector("#empStatus");
    let employeeSave;

    function addEmpRow(row = { employee_id: "", name: "" }) {
      const tr = el(`<tr>
        <td><input data-k="id" required aria-label="Employee ID" style="width:140px" /></td>
        <td><input data-k="name" required aria-label="Employee name" style="width:260px" /></td>
        <td><button data-del aria-label="Remove employee">Remove</button></td>
      </tr>`);

      tr.querySelector('[data-k="id"]').value = row.employee_id ?? "";
      tr.querySelector('[data-k="name"]').value = row.name ?? "";
      tr.querySelector('[data-del]').onclick = () => { tr.remove(); employeeSave.schedule(true); };
      empBody.appendChild(tr);
      return tr;
    }

    (employees || []).forEach(addEmpRow);
    empNode.querySelector("#addEmp").onclick = () => {
      addEmpRow().querySelector("input").focus();
      employeeSave.schedule();
    };
    employeeSave = bindAutosave(empBody, {
      status: empStatus,
      retry: empNode.querySelector("#retryEmp"),
      read() {
        validRows(empBody, "employee");
        const rows = [...empBody.querySelectorAll("tr")].map(tr => ({
          employee_id: tr.querySelector('[data-k="id"]').value.trim(),
          name: tr.querySelector('[data-k="name"]').value.trim()
        }));
        if (new Set(rows.map(row => row.employee_id)).size !== rows.length) throw new Error("each employee needs a unique ID.");
        return { employees: rows };
      },
      write: payload => apiAuth("/.netlify/functions/employees_save", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }),
      onSaved: payload => { employees = payload.employees; }
    });
  }

  function renderHistoryTab() {
    tabContent.innerHTML = "";

    function openReprintWindow(repair, items) {
      const rows = items.map((it, idx) => `
    <tr>
      <th>${itemServiceLabel(it)} ${idx + 1}</th>
      <td>
        ${it.service_type === "blade"
          ? `Sharpening: ${escapeHtml(it.tool_name || "Blade / tool")}<br>`
          : `Size: ${escapeHtml(it.width)}" × ${escapeHtml(it.height)}"<br>
             Material: ${escapeHtml(it.material)}${it.sku ? ` (SKU: ${escapeHtml(it.sku)})` : ""}<br>`}
        Quantity: ${it.quantity}<br>
        Unit Price: ${money(it.unit_price)}<br>
        ${it.service_type === "blade" ? "" : `Unit Labor: ${money(it.unit_labor)}<br>
        Corners Qty: ${it.corner_qty || 0}<br>
        Corners Cost: ${money(it.corner_cost)}<br>`}
        Line Total: ${money(it.line_total)}
      </td>
    </tr>
  `).join("");

      const html = `
  <!DOCTYPE html>
  <html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Repair Invoice</title>
    <style>
      body { font-family: Arial, sans-serif; background: #f9f9f9; margin: 0; padding: 2rem; }
      .output-container { margin: 0 auto; max-width: 700px; background: #fff; padding: 1rem; border: 2px solid #333; border-radius: 6px; }
      h2 { text-align:center; margin: 0 0 8px 0; }
      table { width: 100%; border-collapse: collapse; }
      th, td { text-align: left; padding: .75rem; border-bottom: 1px solid #ccc; vertical-align: top; }
      th { background: #f2f2f2; width: 30%; }
      .disclaimer { font-size:20px; font-weight:700; line-height:1.5; margin-top:16px; }
      @media print { body { background: white; padding: 0; } .output-container { border: none; border-radius: 0; } }
    </style>
  </head>
  <body>
    <div class="output-container">
      <h2>Blade &amp; Screen Service — Reprint</h2>
      <p style="text-align:center;font-style:italic;margin-top:0;">5423 W. Devon Ave | (773) 775-7205</p>

      <table>
        <tr><th>Created</th><td>${new Date(repair.created_at).toLocaleString()}</td></tr>
        <tr><th>Repair Date</th><td>${escapeHtml(repair.repair_date)}</td></tr>
        <tr><th>Employee</th><td>${escapeHtml(repair.employee_name || "-")} (ID: ${escapeHtml(repair.employee_id || "-")})</td></tr>
        <tr><th>Customer</th><td>${escapeHtml(repair.customer_name)}</td></tr>
        <tr><th>Phone</th><td>${escapeHtml(repair.phone)}</td></tr>
        <tr><th>Notes</th><td>${escapeHtml(repair.notes)}</td></tr>

        ${rows}

        <tr><th>Total Repairs</th><td>${repair.total_repairs || 0}</td></tr>
        <tr><th>Service Subtotal</th><td>${money(repair.repair_total)}</td></tr>
        <tr><th>Labor Charge</th><td>${money(repair.labor_total)}</td></tr>
        <tr><th>Tax</th><td>${money(repair.tax_total)}</td></tr>
        <tr><th>Grand Total</th><td>${money(repair.grand_total)}</td></tr>
      </table>

      ${items.some(it => it.service_type !== "blade") ? `<p class="disclaimer">
        Please allow for 7-10 days for all screens and windows, we will call if finished early.<br/>
        We are not responsible for screens or windows 30 days after repair.
      </p>` : ""}
      ${items.some(it => it.service_type === "blade") ? `<p class="disclaimer">Blade / tool sharpening: we will call when your items are ready.</p>` : ""}
    </div>

    <script>
      // Optional: auto-open print dialog
      window.onload = () => window.print();
    </script>
  </body>
  </html>
  `;

      const win = window.open("", "_blank");
      if (!win) {
        alert("Popup blocked. Allow popups to reprint invoices.");
        return;
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
    }

    const histNode = el(`
      <div>
        <h2>Service history</h2>
        <p class="section-intro">View screen, glass, and sharpening tickets. Filters search all saved orders, not just the latest results.</p>

        <form id="historyFilters" class="history-filters">
          <label>Service
            <select name="service">
              <option value="all">All services</option>
              <option value="screen">Screen repairs</option>
              <option value="glass">Glass / plexiglass</option>
              <option value="blade">Blade / tool sharpening</option>
            </select>
          </label>
          <label>Customer
            <input type="search" name="customer" maxlength="100" placeholder="Customer name" />
          </label>
          <label>Phone
            <input type="search" name="phone" maxlength="40" inputmode="tel" placeholder="Full or partial number" />
          </label>
          <label>Employee ID
            <input type="text" name="employee" maxlength="50" placeholder="Any employee" />
          </label>
          <label>Intake date from
            <input type="date" name="from" />
          </label>
          <label>Intake date to
            <input type="date" name="to" />
          </label>
          <label>Per page
            <select id="limit" name="limit">
              <option value="25">25</option>
              <option value="50" selected>50</option>
              <option value="100">100</option>
              <option value="200">200</option>
            </select>
          </label>
          <div class="filter-actions">
            <button id="refresh" type="submit" class="primary">Apply filters / refresh</button>
            <button type="reset">Clear filters</button>
          </div>
        </form>
        <p id="histStatus" class="status" role="status"></p>

        <div class="table-scroll" tabindex="0" role="region" aria-label="Service history">
          <table>
            <thead>
              <tr>
                <th>Created</th>
                <th>Employee</th>
                <th>Customer</th>
                <th>Phone</th>
                <th>Services</th>
                <th>Items</th>
                <th>Grand Total</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="histBody"></tbody>
          </table>
        </div>
        <nav class="history-pagination" aria-label="Service history pages">
          <span id="pageInfo" class="status" role="status">Page 1</span>
          <div class="pagination-buttons">
            <button id="firstPage" type="button" disabled>First</button>
            <button id="previousPage" type="button" disabled>Previous</button>
            <button id="nextPage" type="button" disabled>Next</button>
            <button id="lastPage" type="button" disabled>Last</button>
          </div>
        </nav>
      </div>
    `);

    tabContent.appendChild(histNode);

    const histBody = histNode.querySelector("#histBody");
    const histStatus = histNode.querySelector("#histStatus");
    const filterForm = histNode.querySelector("#historyFilters");
    const refreshButton = histNode.querySelector("#refresh");
    const pageInfo = histNode.querySelector("#pageInfo");
    const firstPage = histNode.querySelector("#firstPage");
    const previousPage = histNode.querySelector("#previousPage");
    const nextPage = histNode.querySelector("#nextPage");
    const lastPage = histNode.querySelector("#lastPage");
    let currentPage = 1;
    let totalPages = 1;
    let appliedFilters = new URLSearchParams(new FormData(filterForm));
    let historyLoading = false;
    let historyLoaded = false;
    let historyRequest = 0;

    function updatePagination() {
      pageInfo.textContent = historyLoading ? "Loading page…" : historyLoaded ? `Page ${currentPage} of ${totalPages}` : "Page unavailable";
      firstPage.disabled = previousPage.disabled = historyLoading || !historyLoaded || currentPage <= 1;
      nextPage.disabled = lastPage.disabled = historyLoading || !historyLoaded || currentPage >= totalPages;
    }

    function showRepairDetailModal(repair, items) {
      const modal = el(`
    <dialog class="detail-dialog" aria-labelledby="detail-title">
      <div>
        <div class="dialog-header">
          <h3 id="detail-title">Service details</h3>
          <button id="close" autofocus>Close</button>
        </div>

        <div class="detail-grid">
          <div><b>Created:</b> ${new Date(repair.created_at).toLocaleString()}</div>
          <div><b>Repair Date:</b> ${escapeHtml(repair.repair_date)}</div>
          <div><b>Employee:</b> ${escapeHtml(repair.employee_name)} (${escapeHtml(repair.employee_id)})</div>
          <div><b>Customer:</b> ${escapeHtml(repair.customer_name)}</div>
          <div><b>Phone:</b> ${escapeHtml(repair.phone)}</div>
          <div><b>Total Repairs:</b> ${repair.total_repairs}</div>
          <div class="detail-notes"><b>Notes:</b> ${escapeHtml(repair.notes)}</div>
          <div><b>Service Subtotal:</b> ${money(repair.repair_total)}</div>
          <div><b>Labor:</b> ${money(repair.labor_total)}</div>
          <div><b>Tax:</b> ${money(repair.tax_total)}</div>
          <div><b>Grand Total:</b> ${money(repair.grand_total)}</div>
        </div>

        <h4>Line items</h4>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Service line items">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Service / Tool</th>
                <th>Size</th>
                <th>Qty</th>
                <th>Material</th>
                <th>SKU</th>
                <th>Unit Price</th>
                <th>Unit Labor</th>
                <th>Corners</th>
                <th>Corner Cost</th>
                <th>Line Total</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((it, idx) => `
                <tr>
                  <td>${idx + 1}</td>
                  <td>${it.service_type === "blade" ? `Sharpening — ${escapeHtml(it.tool_name || "Blade / tool")}` : itemServiceLabel(it)}</td>
                  <td>${it.service_type === "blade" ? "—" : `${escapeHtml(it.width)}" × ${escapeHtml(it.height)}"`}</td>
                  <td style="text-align:center">${it.quantity}</td>
                  <td>${escapeHtml(it.material)}</td>
                  <td>${escapeHtml(it.sku)}</td>
                  <td>${money(it.unit_price)}</td>
                  <td>${money(it.unit_labor)}</td>
                  <td style="text-align:center">${it.service_type === "blade" ? "—" : it.corner_qty}</td>
                  <td>${money(it.corner_cost)}</td>
                  <td>${money(it.line_total)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </dialog>
  `);

      modal.querySelector("#close").onclick = () => modal.close();
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.close(); });
      modal.addEventListener("close", () => modal.remove());

      document.body.appendChild(modal);
      modal.showModal();
    }


    async function loadHistory(page = 1, applyFilters = false) {
      if (applyFilters) {
        const from = filterForm.elements.namedItem("from");
        const to = filterForm.elements.namedItem("to");
        to.setCustomValidity(from.value && to.value && from.value > to.value ? "End date must be on or after the start date." : "");
        if (!filterForm.reportValidity()) return;
        appliedFilters = new URLSearchParams(new FormData(filterForm));
      }
      const request = ++historyRequest;
      const params = new URLSearchParams(appliedFilters);
      params.set("page", String(page));
      histStatus.textContent = "Loading...";
      histBody.innerHTML = "";
      refreshButton.disabled = true;
      historyLoading = true;
      historyLoaded = false;
      updatePagination();
      const historyTable = histNode.querySelector(".table-scroll");
      historyTable.setAttribute("aria-busy", "true");

      try {
        const data = await apiAuth(`/.netlify/functions/repairs_list?${params}`, {
          cache: "no-store"
        });
        if (request !== historyRequest || !histNode.isConnected) return;

        const repairs = data.repairs || [];
        if (!data.pagination) throw new Error("Pagination unavailable. Deploy the updated history function.");
        currentPage = data.pagination.page;
        totalPages = data.pagination.totalPages;
        historyLoaded = true;
        if (repairs.length === 0) {
          histStatus.textContent = "No matching tickets.";
          histBody.appendChild(el('<tr><td colspan="8" class="empty-cell">No tickets match these filters. Try a different service, name, or date range.</td></tr>'));
          return;
        }

        repairs.forEach(r => {
          const tr = el(`<tr style="cursor:pointer">
          <td style="white-space:nowrap">${new Date(r.created_at).toLocaleString()}</td>
          <td>${escapeHtml(r.employee_name)} (${escapeHtml(r.employee_id)})</td>
          <td>${escapeHtml(r.customer_name)}</td>
          <td style="white-space:nowrap">${escapeHtml(r.phone)}</td>
          <td>${escapeHtml((r.service_types || []).map(type => ({
            screen: "Screen", glass: "Glass", blade: "Sharpening"
          })[type]).filter(Boolean).join(" · ") || "—")}</td>
          <td style="text-align:center">${r.total_repairs}</td>
          <td style="white-space:nowrap">${money(r.grand_total)}</td>
          <td><div class="history-actions"><button data-detail>Details</button><button data-reprint>Reprint</button></div></td>
          </tr>`);

          // Click row -> open modal details
          tr.onclick = async () => {
            try {
              histStatus.textContent = "Loading details...";
              const detail = await apiAuth(`/.netlify/functions/repairs_detail?id=${encodeURIComponent(r.id)}`, {
                cache: "no-store"
              });
              showRepairDetailModal(detail.repair, detail.items);
              histStatus.textContent = "";
            } catch (e) {
              console.error(e);
              histStatus.textContent = "Detail load failed (check console)";
            }
          };

          tr.querySelector('[data-detail]').onclick = event => {
            event.stopPropagation();
            tr.onclick();
          };

          // Click reprint button -> print and stop row click
          tr.querySelector('[data-reprint]').onclick = async (ev) => {
            ev.stopPropagation();
            try {
              histStatus.textContent = "Preparing invoice...";
              const detail = await apiAuth(`/.netlify/functions/repairs_detail?id=${encodeURIComponent(r.id)}`, {
                cache: "no-store"
              });
              openReprintWindow(detail.repair, detail.items);
              histStatus.textContent = "";
            } catch (e) {
              console.error(e);
              histStatus.textContent = "Reprint Failed (check console)";
            }
          };

          histBody.appendChild(tr);

        });

        const start = (currentPage - 1) * data.pagination.pageSize + 1;
        const end = start + repairs.length - 1;
        histStatus.textContent = `Showing ${start}–${end} of ${data.pagination.total} matching tickets.`;
      } catch (e) {
        if (request !== historyRequest || !histNode.isConnected) return;
        console.error(e);
        histStatus.textContent = "Load failed (check console)";
      } finally {
        if (request === historyRequest) {
          refreshButton.disabled = false;
          historyLoading = false;
          updatePagination();
          historyTable.setAttribute("aria-busy", "false");
        }
      }
    }

    filterForm.onsubmit = event => {
      event.preventDefault();
      loadHistory(1, true);
    };
    filterForm.addEventListener("input", () => {
      filterForm.elements.namedItem("to").setCustomValidity("");
    });
    filterForm.querySelector("#limit").addEventListener("change", () => loadHistory(1, true));
    filterForm.addEventListener("reset", () => {
      filterForm.elements.namedItem("to").setCustomValidity("");
      queueMicrotask(() => loadHistory(1, true));
    });
    firstPage.onclick = () => loadHistory(1);
    previousPage.onclick = () => loadHistory(currentPage - 1);
    nextPage.onclick = () => loadHistory(currentPage + 1);
    lastPage.onclick = () => loadHistory(totalPages);
    loadHistory();
  }

  let switching = false;
  async function setActive(tabName) {
    if (switching) return;
    switching = true;
    try {
      const results = await Promise.all(activeAutosaves.filter(save => save.pending).map(save => save.flush()));
      if (results.some(saved => !saved)) {
        setStatus("Finish incomplete rows or retry failed saves before switching sections.");
        return;
      }
      activeAutosaves = [];
      node.querySelectorAll("button[data-tab]").forEach(b => {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-tab") === tabName));
      });

      setStatus("");
      if (tabName === "pricing") renderPricingTab();
      if (tabName === "employees") renderEmployeesTab();
      if (tabName === "history") renderHistoryTab();
    } catch (error) {
      console.error("Admin navigation failed:", error);
      setStatus("Unable to switch sections. Your unsaved changes have been kept; check the save status and try again.");
    } finally {
      switching = false;
    }
  }

  // Wire tab buttons
  node.querySelectorAll("button[data-tab]").forEach(b => {
    b.onclick = () => setActive(b.getAttribute("data-tab"));
  });

  // default tab
  setActive("pricing");
}


renderLogin();
