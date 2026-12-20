// app/api/news/route.ts
export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebaseAdmin";
import { requireNewsAdmin } from "@/lib/news-admin";

// GET: 获取所有 news（需要 admin 权限）
export async function GET(req: Request) {
  try {
    await requireNewsAdmin(req);

    const snap = await adminDb
      .collection("news")
      .orderBy("createdAt", "desc")
      .get();

    const newsList = snap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        title: data?.title || "",
        content: data?.content || "",
        summary: data?.summary || "",
        image: data?.image || "",
        category: data?.category || "",
        author: data?.author || "",
        publishDate: data?.publishDate || "",
        isPublished: data?.isPublished || false,
        createdAt: data?.createdAt,
      };
    });

    return NextResponse.json({ ok: true, news: newsList });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const status =
      msg === "Missing token" || msg === "Invalid token"
        ? 401
        : msg === "Not authorized"
        ? 403
        : 500;
    console.error("[news:GET]", err);
    return NextResponse.json({ ok: false, error: msg }, { status });
  }
}


