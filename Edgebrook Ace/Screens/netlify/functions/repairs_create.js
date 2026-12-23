// netlify/functions/repairs_create.js
const { createClient } = require("@supabase/supabase-js");

exports.handler = async (event) => {
    try {

        function num(v, fallback = 0) {
            const n = Number(v);
            return Number.isFinite(n) ? n : fallback;
        }

        if (event.httpMethod !== "POST") {
            return { statusCode: 405, body: "Method Not Allowed" };
        }

        const supabase = createClient(
            process.env.SUPABASE_URL,
            process.env.SUPABASE_SERVICE_ROLE_KEY
        );

        const body = JSON.parse(event.body || "{}");
        const repair = body.repair || {};
        const items = Array.isArray(body.items) ? body.items : [];

        if (!items.length || items.some(it =>
            !it || !Number.isSafeInteger(it.quantity) || it.quantity < 1 ||
            !["screen", "blade"].includes(it.service_type || "screen") ||
            typeof it.unit_price !== "number" || !Number.isFinite(it.unit_price) || it.unit_price < 0 ||
            !Number.isFinite(Number(it.unit_labor ?? 0)) || Number(it.unit_labor ?? 0) < 0 ||
            !Number.isFinite(Number(it.corner_cost ?? 0)) || Number(it.corner_cost ?? 0) < 0
        )) {
            return { statusCode: 400, body: JSON.stringify({ error: "Invalid service items or prices" }) };
        }

        const bladeItems = items.filter(it => it.service_type === "blade");
        let bladeServices = [];
        if (bladeItems.length) {
            const { data, error } = await supabase.from("blade_services").select("id,name,price");
            if (error) return { statusCode: 500, body: JSON.stringify({ error: "Blade pricing unavailable; check the database migration" }) };
            bladeServices = data;
            for (const item of bladeItems) {
                const service = bladeServices.find(b => b.id === item.blade_service_id);
                if (!service) return { statusCode: 400, body: JSON.stringify({ error: "Unknown sharpening service" }) };
                if (service.price !== null && Number(service.price) !== item.unit_price) {
                    return { statusCode: 409, body: JSON.stringify({ error: "Sharpening pricing changed. Reload the form before submitting." }) };
                }
            }
        }

        const roundMoney = value => Math.round((value + Number.EPSILON) * 100) / 100;
        const itemRows = items.map(it => {
            const blade = it.service_type === "blade";
            const service = blade ? bladeServices.find(b => b.id === it.blade_service_id) : null;
            const unitPrice = roundMoney(it.unit_price);
            const unitLabor = blade ? 0 : roundMoney(num(it.unit_labor));
            const cornerCost = blade ? 0 : roundMoney(num(it.corner_cost));
            return {
                service_type: blade ? "blade" : "screen",
                blade_service_id: service?.id || null,
                tool_name: service?.name || null,
                // Zero/empty screen fields keep existing NOT NULL columns compatible.
                width: blade ? 0 : num(it.width),
                height: blade ? 0 : num(it.height),
                quantity: it.quantity,
                material: blade ? "" : it.material || "",
                sku: blade ? null : it.sku || null,
                unit_price: unitPrice,
                unit_labor: unitLabor,
                corner_qty: blade ? 0 : num(it.corner_qty),
                corner_cost: cornerCost,
                line_total: roundMoney((unitPrice + unitLabor) * it.quantity + cornerCost)
            };
        });
        const { data: tax, error: taxError } = await supabase.from("settings").select("value").eq("key", "taxRate").single();
        if (taxError) return { statusCode: 500, body: JSON.stringify({ error: "Tax settings unavailable" }) };
        const taxRate = Number(tax.value);
        if (!Number.isFinite(taxRate) || taxRate < 0) {
            return { statusCode: 500, body: JSON.stringify({ error: "Invalid tax setting" }) };
        }
        const subtotal = roundMoney(itemRows.reduce((sum, it) => sum + it.line_total, 0));
        const laborTotal = roundMoney(itemRows.reduce((sum, it) => sum + it.unit_labor * it.quantity, 0));
        const taxableSubtotal = roundMoney(itemRows.reduce(
            (sum, it) => sum + (it.service_type === "blade" ? 0 : it.line_total), 0
        ));
        const taxTotal = roundMoney(taxableSubtotal * taxRate);
        // Don't silently print different totals if the live tax rate changed.
        if (roundMoney(num(repair.tax_total)) !== taxTotal) {
            return { statusCode: 409, body: JSON.stringify({ error: "Totals changed. Reload the form before submitting." }) };
        }

        // Build DB row (match your DB column names here)
        const repairRow = {
            employee_id: repair.employee_id || null,
            employee_name: repair.employee_name || null,
            repair_date: repair.repair_date || null,
            customer_name: repair.customer_name || null,
            phone: repair.phone || null,
            notes: repair.notes || "",
            total_repairs: itemRows.reduce((sum, it) => sum + it.quantity, 0),
            repair_total: roundMoney(subtotal - laborTotal),
            labor_total: laborTotal,
            tax_total: taxTotal,
            grand_total: roundMoney(subtotal + taxTotal)
        };

        const { data: insertedRepair, error: rErr } = await supabase.rpc("create_service_ticket", {
            ticket: repairRow,
            line_items: itemRows
        });

        if (rErr) {
            return { statusCode: 500, body: JSON.stringify({ error: "Service ticket save failed; check the database migration", details: rErr }) };
        }

        const repairId = insertedRepair.id;

        return {
            statusCode: 200,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ok: true, id: repairId })
        };
    } catch (e) {
        return { statusCode: 500, body: JSON.stringify({ error: String(e) }) };
    }
};
