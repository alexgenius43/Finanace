import { airWaybill } from "@delta/db";
import { getCtx } from "@/lib/session";

/** Air waybill (PDF) proxy: the Sonic API key never reaches the browser. */
export async function GET(req: Request, { params }: { params: Promise<{ cn: string }> }) {
  const { cn } = await params;
  if (!/^\d{6,20}$/.test(cn)) return new Response("Bad tracking number", { status: 400 });
  try {
    const ctx = await getCtx("shipments:view");
    const type = new URL(req.url).searchParams.get("type") === "0" ? 0 : 1;
    const f = await airWaybill(ctx, cn, type);
    return new Response(f.body, { headers: { "content-type": f.contentType, "content-disposition": `inline; filename="${cn}.${type ? "pdf" : "jpg"}"`, "cache-control": "private, no-store" } });
  } catch (e) {
    return new Response((e as Error).message, { status: 502 });
  }
}
