export const runtime = "nodejs";
import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebaseAdmin";
import { authErrorResponse, requireTuitionV2Admin } from "@/lib/tuition-v2/admin-auth";
import { addPoolToCatalog, loadPoolCatalog, normalizedPoolName } from "@/lib/tuition-v2/pool-catalog";

export async function GET(req: Request) {
  try {
    await requireTuitionV2Admin(req);
    return NextResponse.json({ pools: await loadPoolCatalog(adminDb) });
  } catch (error) {
    const auth = authErrorResponse(error);
    return NextResponse.json({ error: auth?.error ?? "Could not load pools" }, { status: auth?.status ?? 500 });
  }
}
export async function POST(req: Request) {
  try {
    await requireTuitionV2Admin(req);
    const body = await req.json();
    let name: string;
    try { name = normalizedPoolName(body?.name); }
    catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); }
    try { return NextResponse.json({ pools: await addPoolToCatalog(adminDb, name) }); }
    catch (error) {
      if (error instanceof Error && error.message === "This pool is already in the list") {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  } catch (error) {
    const auth = authErrorResponse(error);
    return NextResponse.json({ error: auth?.error ?? "Could not save pool" }, { status: auth?.status ?? 500 });
  }
}
