const { createClient } = require("@supabase/supabase-js");
const crypto = require("crypto");

function verifyToken(authHeader) {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length);

  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return false;

  const payloadJson = Buffer.from(payloadB64, "base64url").toString("utf8");
  const expectedSig = crypto
    .createHmac("sha256", process.env.ADMIN_TOKEN_SECRET)
    .update(payloadJson)
    .digest("hex");

  if (sig !== expectedSig) return false;

  const payload = JSON.parse(payloadJson);
  return Date.now() < payload.exp;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
  if (!verifyToken(event.headers.authorization)) return { statusCode: 401, body: "Unauthorized" };

  const {
    taxRate, cornerPrice, glassPresets, screenPresets, bladeServices,
    deletedBladeServiceIds = []
  } = JSON.parse(event.body || "{}");

  if (bladeServices !== undefined && (!Array.isArray(bladeServices) || bladeServices.some(b =>
    !b || typeof b.id !== "string" || !b.id.trim() || b.id.length > 100 ||
    typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 100 ||
    (b.price !== null && (typeof b.price !== "number" || !Number.isFinite(b.price) || b.price < 0))
  ))) {
    return { statusCode: 400, body: "Invalid blade service pricing" };
  }
  if (!Array.isArray(deletedBladeServiceIds) ||
    deletedBladeServiceIds.some(id => typeof id !== "string" || !id.trim() || id.length > 100) ||
    (deletedBladeServiceIds.length && !Array.isArray(bladeServices)) ||
    new Set(deletedBladeServiceIds).size !== deletedBladeServiceIds.length ||
    (bladeServices && (
      new Set(bladeServices.map(b => b.id)).size !== bladeServices.length ||
      bladeServices.some(b => deletedBladeServiceIds.includes(b.id))
    ))
  ) {
    return { statusCode: 400, body: "Invalid or conflicting tool IDs" };
  }

  const nonnegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const positive = value => nonnegative(value) && value > 0;
  const materials = ["Silver Fiber", "Black Fiber", "Silver Aluminum", "Black Aluminum", "Pet Screen"];
  if ((taxRate !== undefined && (!nonnegative(taxRate) || taxRate > 1)) ||
    (cornerPrice !== undefined && !nonnegative(cornerPrice)) ||
    (glassPresets !== undefined && (!Array.isArray(glassPresets) || glassPresets.some(g =>
      !g || typeof g.sku !== "string" || !g.sku.trim() || !positive(g.w) || !positive(g.h) ||
      !nonnegative(g.price) || !nonnegative(g.labor)
    ) || new Set(glassPresets.map(g => g.sku.trim())).size !== glassPresets.length)) ||
    (screenPresets !== undefined && (!Array.isArray(screenPresets) || screenPresets.some(p =>
      !p || !positive(p.w) || !positive(p.h) || !nonnegative(p.laborDefault) ||
      materials.some(m => !nonnegative(p.materials?.[m]?.price))
    ) || new Set(screenPresets.map(p => `${p.w}:${p.h}`)).size !== screenPresets.length))
  ) return { statusCode: 400, body: "Complete all pricing fields and remove duplicate sizes/SKUs before saving" };

  // Autosave sends only the edited section. Other sections must stay untouched.
  const changes = {};
  const settings = [];
  if (taxRate !== undefined) settings.push({ key: "taxRate", value: taxRate });
  if (cornerPrice !== undefined) settings.push({ key: "cornerPrice", value: cornerPrice });
  if (settings.length) changes.settings = settings;
  if (glassPresets !== undefined) changes.glass_items = glassPresets.map(g => ({ ...g, sku: g.sku.trim() }));
  if (screenPresets !== undefined) changes.screen_presets = screenPresets.map(p => ({
    w: p.w, h: p.h, labor_default: p.laborDefault,
    prices: Object.fromEntries(materials.map(m => [m, p.materials[m].price]))
  }));
  if (bladeServices !== undefined) changes.blade_services = bladeServices.map((b, index) => ({
    id: b.id, name: b.name.trim(), price: b.price, sort_order: index + 1
  }));
  if (deletedBladeServiceIds.length) changes.deleted_blade_ids = deletedBladeServiceIds;
  if (!Object.keys(changes).length) return { statusCode: 400, body: "No pricing changes supplied" };

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { error } = await supabase.rpc("save_admin_changes", { changes });
  if (error) return {
    statusCode: 500,
    body: JSON.stringify({ error: "Pricing could not be saved. Check the connection and run the admin autosave migration in Supabase.", details: error })
  };

  return { statusCode: 200, body: JSON.stringify({ ok: true }) };
};
