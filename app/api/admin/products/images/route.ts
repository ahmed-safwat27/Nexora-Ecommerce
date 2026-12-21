import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

/** Maximum file size for product image uploads (5 MB). */
const MAX_FILE_SIZE = 5 * 1024 * 1024;

/** Maximum number of files per upload request. */
const MAX_FILES = 8;

/** Allowed image MIME types for product uploads. */
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/** File signatures (magic numbers) for supported image formats. */
const FILE_SIGNATURES = new Map<string, number[][]>([
  ["image/jpeg", [[0xff, 0xd8, 0xff]]],
  ["image/png", [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]],
  ["image/webp", [[0x52, 0x49, 0x46, 0x46, -1, -1, -1, -1, 0x57, 0x45, 0x42, 0x50]]],
  ["image/gif", [[0x47, 0x49, 0x46, 0x38, 0x37, 0x61], [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]]],
]);

/** Validate a file against size, MIME type, and file signature. */
function validateFile(file: File): { valid: boolean; error?: string } {
  if (file.size === 0) {
    return { valid: false, error: "File is empty." };
  }

  if (file.size > MAX_FILE_SIZE) {
    const maxMb = MAX_FILE_SIZE / (1024 * 1024);
    return { valid: false, error: `File size exceeds ${maxMb} MB limit.` };
  }

  // Client-provided MIME type is a hint; we verify actual content below.
  const declaredType = file.type?.toLowerCase();
  if (!declaredType || !ALLOWED_MIME_TYPES.has(declaredType)) {
    return { valid: false, error: "Unsupported file type. Allowed: JPEG, PNG, WebP, GIF." };
  }

  return { valid: true };
}

/** Verify file signature (magic bytes) matches declared MIME type. */
async function verifyFileSignature(file: File, declaredType: string): Promise<boolean> {
  const signatures = FILE_SIGNATURES.get(declaredType);
  if (!signatures || signatures.length === 0) {
    // No signature defined for this type (should not happen with our allowed types).
    return false;
  }

  // Read the first bytes of the file.
  const maxSignatureLength = Math.max(...signatures.map((s) => s.length));
  const headerBytes = await file.slice(0, maxSignatureLength).arrayBuffer();
  const header = new Uint8Array(headerBytes);

  // Check if any signature matches.
  for (const signature of signatures) {
    let matches = true;
    for (let i = 0; i < signature.length; i++) {
      if (signature[i] === -1) {
        // Wildcard: skip this byte (e.g., RIFF size field).
        continue;
      }
      if (header[i] !== signature[i]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }

  return false;
}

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

  const files = formData.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (!files.length) {
    return NextResponse.json({ error: "Please select at least one image file." }, { status: 400 });
  }

  if (files.length > MAX_FILES) {
    return NextResponse.json({ error: `Too many files. Maximum ${MAX_FILES} files per request.` }, { status: 400 });
  }

  // Validate each file before uploading.
  for (const file of files) {
    const validation = validateFile(file);
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    // Verify file signature matches declared MIME type.
    const declaredType = file.type?.toLowerCase();
    if (declaredType) {
      const signatureValid = await verifyFileSignature(file, declaredType);
      if (!signatureValid) {
        return NextResponse.json({ error: "File content does not match declared type." }, { status: 400 });
      }
    }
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
