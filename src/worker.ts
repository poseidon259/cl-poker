import { isToken, parseConfig } from "./config";

export { PokerTable } from "./table";

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Mã bàn 12 ký tự, đủ dài để không đoán được. */
function newTableId(): string {
  let id = "";
  while (id.length < 12) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b < 248) id += ALPHABET[b % ALPHABET.length]; // 248 = 8 * 31
  }
  return id;
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/tables" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
      const config = parseConfig(body);
      if (!config) return Response.json({ error: "Cấu hình bàn không hợp lệ" }, { status: 400 });
      const id = newTableId();
      await env.TABLE.getByName(id).create(config, isToken(body?.token) ? body.token : null);
      return Response.json({ id }, { status: 201 });
    }

    const m = pathname.match(/^\/api\/tables\/([a-z0-9]{12})(\/ws)?$/);
    if (m && request.method === "GET") {
      const table = env.TABLE.getByName(m[1]);
      if (m[2]) return table.fetch(request);
      return Response.json({ exists: await table.exists() });
    }
    return Response.json({ error: "Không tìm thấy" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
