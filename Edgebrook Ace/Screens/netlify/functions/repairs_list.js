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
    if (event.httpMethod !== "GET") return { statusCode: 405, body: "Method Not Allowed" };
    let authorized = false;
    try {
        authorized = verifyToken(event.headers?.authorization);
    } catch {
        // Malformed or expired credentials are not valid admin sessions.
    }
    if (!authorized) return { statusCode: 401, body: "Unauthorized" };

    const params = event.queryStringParameters || {};
    const service = params.service || "all";
    const customer = (params.customer || "").trim();
    const phone = (params.phone || "").trim();
    const phoneDigits = phone.replace(/\D/g, "");
    const employee = (params.employee || "").trim();
    const from = params.from || "";
    const to = params.to || "";
    const requestedLimit = Number(params.limit ?? 50);
    const pageSize = Math.min(requestedLimit, 200);
    let page = Number(params.page ?? 1);
    const validDate = value => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!["all", "screen", "glass", "blade"].includes(service) ||
        customer.length > 100 || employee.length > 50 || phone.length > 40 ||
        (phone && (!phoneDigits || phoneDigits.length > 20)) ||
        (from && !validDate(from)) || (to && !validDate(to)) ||
        (from && to && from > to) ||
        !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 ||
        !Number.isSafeInteger(page) || page < 1 ||
        !Number.isSafeInteger(page * pageSize)) {
        return { statusCode: 400, body: JSON.stringify({ error: "Invalid history filters or date range" }) };
    }

    try {
        const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        const glassMaterials = ["SS Glass", "DS Glass", "Plexiglass"];
        const columns = "id,created_at,repair_date,employee_id,employee_name,customer_name,phone,notes,total_repairs,repair_total,labor_total,tax_total,grand_total";
        // Keep all items for accurate mixed-ticket labels. A second embedding filters
        // parents without hiding their other items or limiting before filtering.
        const matchingItems = service === "all" ? "" : ",matching_items:repair_items!inner(repair_id)";
        let query = supabase.from("repairs").select(
            `${columns},repair_items(service_type,material)${matchingItems}`,
            { count: "exact" }
        );
        if (service === "blade") {
            query = query.eq("matching_items.service_type", "blade");
        } else if (service === "glass") {
            query = query.eq("matching_items.service_type", "screen")
                .in("matching_items.material", glassMaterials);
        } else if (service === "screen") {
            query = query.eq("matching_items.service_type", "screen")
                .not("matching_items.material", "in", '("SS Glass","DS Glass","Plexiglass")');
        }
        if (customer) {
            const literal = customer.replace(/[\\%_*]/g, char => `\\${char}`);
            query = query.ilike("customer_name", `%${literal}%`);
        }
        if (phone) query = query.ilike("phone", `%${phoneDigits.split("").join("%")}%`);
        if (employee) query = query.eq("employee_id", employee);
        if (from) query = query.gte("repair_date", from);
        if (to) query = query.lte("repair_date", to);
        // A unique tie-breaker keeps equal timestamps in the same order on every page.
        query = query.order("created_at", { ascending: false }).order("id", { ascending: false });
        let result = await query.range((page - 1) * pageSize, page * pageSize - 1);
        // Some PostgREST versions return 416 for an out-of-range offset.
        if (result.error?.code === "PGRST103" && page > 1) {
            page = 1;
            result = await query.range(0, pageSize - 1);
        }
        if (!result.error && page > Math.max(1, Math.ceil(result.count / pageSize))) {
            page = Math.max(1, Math.ceil(result.count / pageSize));
            result = await query.range((page - 1) * pageSize, page * pageSize - 1);
        }
        const { data, error, count } = result;
        if (error) return { statusCode: 500, body: JSON.stringify({ error }) };

        const repairs = data.map(({ repair_items, matching_items, ...repair }) => {
            const types = new Set((repair_items || []).map(item =>
                item.service_type === "blade" ? "blade" :
                    glassMaterials.includes(item.material) ? "glass" : "screen"
            ));
            return { ...repair, service_types: ["screen", "glass", "blade"].filter(type => types.has(type)) };
        });
        return {
            statusCode: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify({
                repairs,
                pagination: {
                    page, pageSize, total: count,
                    totalPages: Math.max(1, Math.ceil(count / pageSize))
                }
            })
        };
    } catch (error) {
        console.error("History query failed:", error);
        return { statusCode: 500, body: JSON.stringify({ error: "Unable to load service history" }) };
    }
};
