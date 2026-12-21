
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ADMIN_EMAIL = "ahmedsafwat27as@gmail.com";
const ADMIN_NAME = "Ahmed Safwat";
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;

function isValidSecret(suppliedSecret: string | null): boolean {
  const expectedSecret = process.env.ADMIN_BOOTSTRAP_SECRET;

  if (
    !expectedSecret ||
    expectedSecret.length < 32 ||
    !suppliedSecret
  ) {
    return false;
  }

  const expected = Buffer.from(expectedSecret, "utf8");
  const supplied = Buffer.from(suppliedSecret, "utf8");

  return (
    expected.length === supplied.length &&
    timingSafeEqual(expected, supplied)
  );
}

export async function POST(request: Request) {
  // Require the temporary deployment secret.
  if (!isValidSecret(request.headers.get("x-admin-bootstrap-secret"))) {
    return NextResponse.json(
      { error: "Unauthorized." },
      { status: 401 },
    );
  }

  // Validate the request body without logging credentials.
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  if (
    typeof body !== "object" ||
    body === null ||
    !("password" in body) ||
    typeof body.password !== "string" ||
    body.password.length < MIN_PASSWORD_LENGTH ||
    body.password.length > MAX_PASSWORD_LENGTH
  ) {
    return NextResponse.json(
      {
        error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
      },
      { status: 400 },
    );
  }

  try {
    const passwordHash = await bcrypt.hash(body.password, 12);

    const admin = await prisma.$transaction(
      async (tx) => {
        // Never create another administrator through this endpoint.
        const existingAdmin = await tx.user.findFirst({
          where: { role: "ADMIN" },
          select: { id: true },
        });

        if (existingAdmin) {
          throw new Error("ADMIN_ALREADY_EXISTS");
        }

        // Never promote or overwrite an existing customer.
        const existingUser = await tx.user.findUnique({
          where: { email: ADMIN_EMAIL },
          select: { id: true },
        });

        if (existingUser) {
          throw new Error("EMAIL_ALREADY_EXISTS");
        }

        return tx.user.create({
          data: {
            name: ADMIN_NAME,
            email: ADMIN_EMAIL,
            password: passwordHash,
            role: "ADMIN",
            emailVerified: new Date(),
          },
          select: {
            email: true,
            role: true,
          },
        });
      },
      {
        isolationLevel: "Serializable",
      },
    );

    return NextResponse.json(
      {
        success: true,
        message: "Administrator account created.",
        admin,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "ADMIN_ALREADY_EXISTS") {
        return NextResponse.json(
          { error: "An administrator already exists. No account was changed." },
          { status: 409 },
        );
      }

      if (error.message === "EMAIL_ALREADY_EXISTS") {
        return NextResponse.json(
          { error: "This email already exists. No account was changed." },
          { status: 409 },
        );
      }
    }

    // Do not expose database errors or credentials.
    return NextResponse.json(
      { error: "Admin bootstrap failed." },
      { status: 500 },
    );
  }
}
