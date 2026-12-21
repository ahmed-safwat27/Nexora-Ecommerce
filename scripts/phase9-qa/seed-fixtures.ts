// QA-only fixture seeding (lives outside the repo). Uses the real Server Actions via the Phase 8 helper.
import bcrypt from "bcryptjs";
import { bootPhase8 } from "../../tests/helpers/phase8-db";

async function main() {
  const c = await bootPhase8();
  const hash = await bcrypt.hash(process.env.SEED_PASSWORD!, 10);
  const john = (await c.prisma.user.findUniqueOrThrow({ where: { email: "john@example.com" } })).id;
  const admin = (await c.prisma.user.findUniqueOrThrow({ where: { email: "admin@example.com" } })).id;
  const bella = await c.prisma.user.upsert({ where: { email: "qa-bella@example.com" }, update: {}, create: { email: "qa-bella@example.com", name: "ZZMARKER Bella", password: hash, role: "USER" } });
  const ex = await c.prisma.user.upsert({ where: { email: "qa-demoted@example.com" }, update: { role: "USER" }, create: { email: "qa-demoted@example.com", name: "ZZMARKER Demoted", password: hash, role: "USER" } });
  const orderB = await c.makeOrder(bella.id);
  await c.prisma.order.update({ where: { id: orderB.id }, data: { shippingAddress: { fullName: "ZZSECRETNAME", address: "ZZSECRETSTREET 9", city: "Cairo", postalCode: "11511", country: "EG", phone: "+201099999999" } } });
  const orderJ = await c.makeOrder(john);
  const convB = c.unwrap(await c.create(bella.id, { subject: "ZZSUPPORTSUBJECT bella", content: "ZZSUPPORTBODY bella private text", relatedOrderId: orderB.id }));
  const convJ = c.unwrap(await c.create(john, { subject: "John own request", content: "john private text", relatedOrderId: orderJ.id }));
  await c.adminReply(admin, (convB as { conversationId: string }).conversationId, "ZZADMINREPLY to bella");
  await c.prisma.address?.create?.({ data: { userId: bella.id, fullName: "ZZADDRNAME", phone: "+201088888888", addressLine1: "ZZADDRSTREET", city: "Cairo", country: "EG" } } as never).catch(() => {});
  console.log(JSON.stringify({ john, admin, bella: bella.id, demoted: ex.id, orderB: orderB.id, orderJ: orderJ.id, convB, convJ }));
  await c.prisma.$disconnect();
}
main().then(() => process.exit(0)).catch((e) => { console.error("SEED FAIL", e); process.exit(1); });
