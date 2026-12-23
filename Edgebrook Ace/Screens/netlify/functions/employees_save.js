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
    if (event.httpMethod !== "POST")
        return {
            statusCode: 405,
            body: "Method not allowed"
        };

    if (!verifyToken(event.headers.authorization))
        return {
            statusCode: 401,
            body: "Unauthorized"
        };

    const { employees } = JSON.parse(event.body || "{}");
    if (!Array.isArray(employees) || employees.some(e =>
        !e || typeof e.employee_id !== "string" || !e.employee_id.trim() ||
        typeof e.name !== "string" || !e.name.trim()
    ) || new Set(employees.map(e => e.employee_id.trim())).size !== employees.length)
        return {
            statusCode: 400,
            body: "Bad payload"
        };

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

    const { error } = await supabase.rpc("save_admin_changes", {
        changes: {
            employees: employees.map(e => ({
                employee_id: e.employee_id.trim(), name: e.name.trim()
            }))
        }
    });

    if (error)
        return {
            statusCode: 500,
            body: JSON.stringify({ error: "Employees could not be saved. Check the connection and run the admin autosave migration in Supabase.", details: error })
        };

    return {
        statusCode: 200,
        body: JSON.stringify({ ok: true })
    };
};
