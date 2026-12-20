import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { adminDb } from "@/lib/firebaseAdmin";
import { requireNewsAdmin } from "@/lib/news-admin";
import { NEWS_IMAGE_MAX_BYTES } from "@/lib/news-image-upload";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    await requireNewsAdmin(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "Missing token" || message === "Invalid token") {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }
    if (message === "Not authorized") {
      return NextResponse.json({ error: "Admin access is required." }, { status: 403 });
    }
    console.error("News image authorization failed", error);
    return NextResponse.json({ error: "Could not verify admin access." }, { status: 500 });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("image");
  if (!(file instanceof File) || !file.size) {
    return NextResponse.json({ error: "Select an image to upload." }, { status: 400 });
  }
  if (file.size > NEWS_IMAGE_MAX_BYTES) {
    return NextResponse.json({ error: "The image must be 4 MB or smaller." }, { status: 413 });
  }

  let bytes: Buffer;
  try {
    const input = Buffer.from(await file.arrayBuffer());
    const image = sharp(input, { animated: true, limitInputPixels: 40_000_000 });
    const { format } = await image.metadata();
    if (!format || !["jpeg", "png", "gif", "webp"].includes(format)) {
      return NextResponse.json({ error: "Choose a JPG, PNG, GIF, or WebP image." }, { status: 415 });
    }
    bytes = await image.autoOrient().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    if (bytes.length > 750_000) {
      bytes = await image.resize({ width: 1000, height: 1000, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
    }
  } catch {
    return NextResponse.json({ error: "Could not read this image. Try exporting it again." }, { status: 400 });
  }
  if (bytes.length > 750_000) {
    return NextResponse.json({ error: "This image is too large after compression. Try a smaller image." }, { status: 413 });
  }

  const id = createHash("sha256").update(bytes).digest("hex");
  try {
    await adminDb.collection("newsImages").doc(id).set({ bytes });
    return NextResponse.json({ url: `/api/news/images/${id}` });
  } catch (error) {
    console.error("News image save failed", error);
    return NextResponse.json({ error: "Could not save the image. Please try again." }, { status: 500 });
  }
}
