import { bootPhase8 } from "../../tests/helpers/phase8-db";
async function main() {
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
async function time(label: string, fn: () => Promise<unknown>, n = 30) {
  await fn(); const t: number[] = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
  console.log(`${label.padEnd(58)} median ${med(t).toFixed(1).padStart(7)} ms   p95 ${[...t].sort((a, b) => a - b)[Math.floor(n * 0.95)].toFixed(1).padStart(7)} ms`);
}
const c = await bootPhase8(); const db = c.prisma as never;
const q = await import("../../lib/support/queries");
const cust = (await c.prisma.supportConversation.findFirst({ select: { customerId: true } }))!.customerId;
console.log("PERF dataset:", await c.prisma.supportConversation.count(), "conversations");
await time("admin inbox: default (all, page 20)", () => q.listAdminConversations(db, { view: "all", q: "", unread: false }));
await time("admin inbox: awaiting_support", () => q.listAdminConversations(db, { view: "awaiting_support", q: "", unread: false }));
await time("admin inbox: unread only", () => q.listAdminConversations(db, { view: "all", q: "", unread: true }));
await time("admin inbox: search subject 'Subject number 5000'", () => q.listAdminConversations(db, { view: "all", q: "Subject number 5000", unread: false }));
await time("admin inbox: search customer name substring 'Hassan 77'", () => q.listAdminConversations(db, { view: "all", q: "Hassan 77", unread: false }), 15);
await time("admin inbox: search customer email substring 'perf1234'", () => q.listAdminConversations(db, { view: "all", q: "perf1234", unread: false }), 15);
await time("admin queue summary", () => q.getAdminQueueSummary(db));
await time("admin unread badge count", () => q.countAdminUnreadConversations(db));
await time("customer list (one customer)", () => q.listCustomerConversations(db, cust, {}));
await time("customer unread badge", () => q.countCustomerUnreadConversations(db, cust));
await c.prisma.$disconnect(); 
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
