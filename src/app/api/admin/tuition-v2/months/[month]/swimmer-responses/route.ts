export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebaseAdmin";
import { authErrorResponse, parseMonthParam, requireTuitionV2Admin } from "@/lib/tuition-v2/admin-auth";
import {
  loadSwimmerResponses,
  normalizeSwimmerResponse,
  saveSwimmerResponsesBatch,
} from "@/lib/tuition-v2/swimmer-response-service";
import { enrollmentForMonth } from "@/lib/tuition-v2/enrollment-schedule";
import { listSwimmerEnrollments } from "@/lib/tuition-v2/enrollment-service";
import { swimmerResponseError } from "@/lib/tuition-v2/response-options";
import { resolveSessionsForMonth, schedulePeriodCoverage } from "@/lib/tuition-v2/session-generator";
import { ensureMonthDoc, loadLevelPlans, loadSessions } from "@/lib/tuition-v2/month-service";
import { refreshMonthDerivedData } from "@/lib/tuition-v2/refresh-month";
import type { TuitionV2SwimmerResponse } from "@/lib/tuition-v2/types";

type RouteCtx = { params: Promise<{ month: string }> };

export async function GET(req: Request, ctx: RouteCtx) {
  try {
    await requireTuitionV2Admin(req);
    const { month: raw } = await ctx.params;
    const month = parseMonthParam(raw);
    if (!month) return NextResponse.json({ error: "Invalid month (YYYY-MM)" }, { status: 400 });

    const [enrollments, responses] = await Promise.all([
      listSwimmerEnrollments(adminDb),
      loadSwimmerResponses(adminDb, month),
    ]);
    const responseById = new Map(responses.map((r) => [r.swimmerId, r]));

    const merged = enrollments.map((e) => ({
      enrollment: enrollmentForMonth(e, month),
      response: responseById.get(e.swimmerId) ?? normalizeSwimmerResponse(e.swimmerId, undefined),
    }));

    return NextResponse.json({ month, swimmers: merged });
  } catch (e) {
    const auth = authErrorResponse(e);
    if (auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    console.error("tuition-v2 swimmer-responses GET:", e);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function PUT(req: Request, ctx: RouteCtx) {
  try {
    const email = await requireTuitionV2Admin(req);
    const { month: raw } = await ctx.params;
    const month = parseMonthParam(raw);
    if (!month) return NextResponse.json({ error: "Invalid month (YYYY-MM)" }, { status: 400 });

    const body = (await req.json()) as { responses?: TuitionV2SwimmerResponse[] };
    if (!Array.isArray(body.responses)) {
      return NextResponse.json({ error: "Missing responses array" }, { status: 400 });
    }

    const [enrollments, plans, stored, monthSnap] = await Promise.all([
      listSwimmerEnrollments(adminDb), loadLevelPlans(adminDb, month), loadSessions(adminDb, month),
      adminDb.collection("tuition_v2_months").doc(month).get(),
    ]);
    const sessions = resolveSessionsForMonth(month, plans, stored, monthSnap.data()?.noTrainingDates ?? []);
    const coverage = schedulePeriodCoverage(plans, month);
    const seen = new Set<string>();
    for (const response of body.responses) {
      const enrollment = response && enrollments.find(item => item.swimmerId === response.swimmerId);
      if (!enrollment || seen.has(response.swimmerId)) return NextResponse.json({ error: "Invalid or duplicate swimmer" }, { status: 400 });
      seen.add(response.swimmerId);
      const error = swimmerResponseError(enrollmentForMonth(enrollment, month), sessions, response, coverage);
      if (error) return NextResponse.json({ error }, { status: 400 });
    }
    await ensureMonthDoc(adminDb, month);
    await saveSwimmerResponsesBatch(adminDb, month, body.responses, email);
    const responses = await loadSwimmerResponses(adminDb, month);
    const refreshed = await refreshMonthDerivedData(adminDb, month, { actor: email });
    return NextResponse.json({
      ok: true,
      responses,
      invoiceCount: refreshed.invoiceCount,
      rosterSlotCount: refreshed.roster.slotCount,
    });
  } catch (e) {
    const auth = authErrorResponse(e);
    if (auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    console.error("tuition-v2 swimmer-responses PUT:", e);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
