import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

function cloudinaryConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const uploadPreset = process.env.CLOUDINARY_UPLOAD_PRESET?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();

  if (!cloudName) {
    throw new Error("CLOUDINARY_CLOUD_NAME is not configured.");
  }

  if (!uploadPreset && !(apiKey && apiSecret)) {
    throw new Error("Set CLOUDINARY_UPLOAD_PRESET or provide CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.");
  }

  return { cloudName, uploadPreset, apiKey, apiSecret };
}

async function uploadSingleFile(file: File, config: ReturnType<typeof cloudinaryConfig>) {
  const body = new FormData();
  const uploadBody = new Blob([await file.arrayBuffer()], { type: file.type || "application/octet-stream" });
  body.append("file", uploadBody, file.name);

  if (config.uploadPreset) {
    body.append("upload_preset", config.uploadPreset);
  } else {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = new URLSearchParams({
      api_key: config.apiKey!,
      timestamp: String(timestamp),
      folder: "nexora/products",
    });
    const payload = params.toString();
    const signature = await import("node:crypto").then(({ createHash }) =>
      createHash("sha256")
        .update(`${payload}${config.apiSecret}`)
        .digest("hex"),
    );
    body.append("api_key", config.apiKey!);
    body.append("timestamp", String(timestamp));
    body.append("signature", signature);
    body.append("folder", "nexora/products");
  }

  const response = await fetch(`https://api.cloudinary.com/v1_1/${config.cloudName}/image/upload`, {
    method: "POST",
    body,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error?.message === "string" ? payload.error.message : "Cloudinary image upload failed.";
    throw new Error(message);
  }

  const secureUrl = typeof payload?.secure_url === "string" ? payload.secure_url : null;
  if (!secureUrl) {
    throw new Error("Cloudinary upload succeeded but returned no secure URL.");
  }

  return secureUrl;
}

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  if (!isAdminRole(user?.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Request did not contain a valid multipart form body." }, { status: 400 });
  }

  const files = formData.getAll("files").filter((entry): entry is File => entry instanceof File && entry.size > 0);
  if (!files.length) {
    return NextResponse.json({ error: "Please select at least one image file." }, { status: 400 });
  }

  try {
    const config = cloudinaryConfig();
    const urls = await Promise.all(files.map((file) => uploadSingleFile(file, config)));
    return NextResponse.json({ urls });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Image upload failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
