// Tiny worker run in local workerd: POST a vector set, get the answers back.
import { respondWebCrypto } from "./webcrypto";

export default {
  async fetch(req: Request): Promise<Response> {
    try {
      return Response.json(await respondWebCrypto(await req.json()));
    } catch (e) {
      return new Response(String((e as Error).message), { status: 400 });
    }
  },
};
