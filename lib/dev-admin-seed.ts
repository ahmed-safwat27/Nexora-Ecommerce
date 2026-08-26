import bcrypt from "bcryptjs";

const ADMIN_EMAIL = "admin@example.com";

export function getDevSeedPassword(): string {
  const password = process.env.SEED_PASSWORD?.trim();

  if (!password) {
    throw new Error("SEED_PASSWORD is required. Set it in your environment before running the dev seed.");
  }

  if (password.length < 12) {
    throw new Error("SEED_PASSWORD must contain at least 12 characters.");
  }

  return password;
}

export async function ensureDevelopmentAdmin(prisma: {
  user: {
    upsert: (args: {
      where: { email: string };
      update: {
        name: string | null;
        password: string;
        role: string;
        image: string | null;
        emailVerified: Date | null;
      };
      create: {
        name: string | null;
        email: string;
        password: string;
        role: string;
        image: string | null;
        emailVerified: Date | null;
      };
    }) => Promise<unknown>;
  };
}, password: string) {
  const hashedPassword = await bcrypt.hash(password, 12);

  const admin = await prisma.user.upsert({
    where: { email: ADMIN_EMAIL },
    update: {
      name: "Admin User",
      password: hashedPassword,
      role: "ADMIN",
      image: null,
      emailVerified: new Date(),
    },
    create: {
      name: "Admin User",
      email: ADMIN_EMAIL,
      password: hashedPassword,
      role: "ADMIN",
      image: null,
      emailVerified: new Date(),
    },
  });

  return { admin, email: ADMIN_EMAIL, password };
}
