import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
const databaseUrl=process.env.TEST_DATABASE_URL;
it("persists payment-event idempotency, inventory audit, and concurrent stock claims in PostgreSQL",{skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)"},async()=>{
  const [{Pool},{PrismaPg},{PrismaClient}]=await Promise.all([import("pg"),import("@prisma/adapter-pg"),import("../../lib/generated/prisma/client")]);
  const pool=new Pool({connectionString:databaseUrl,max:4}); const prisma=new PrismaClient({adapter:new PrismaPg(pool)}); const suffix=randomUUID().slice(0,8); let userId="",categoryId="",productId="",variantId="",orderId="",paymentId="";
  try {
    const user=await prisma.user.create({data:{email:`phase5-${suffix}@example.com`,name:"Phase 5",role:"ADMIN"}});userId=user.id;
    const category=await prisma.category.create({data:{name:`Test ${suffix}`,slug:`test-${suffix}`,status:"ACTIVE"}});categoryId=category.id;
    const product=await prisma.product.create({data:{name:`Product ${suffix}`,slug:`product-${suffix}`,description:"Integration product description",shortDescription:"Integration product",brand:"Nexora",price:"100.00",status:"ACTIVE",categoryId}});productId=product.id;
    const variant=await prisma.productVariant.create({data:{productId,sku:`TEST-${suffix}`,name:"Default",price:"100.00",stock:1,status:"ACTIVE",isDefault:true}});variantId=variant.id;
    const claims=await Promise.all([1,2].map(()=>prisma.productVariant.updateMany({where:{id:variantId,stock:{gte:1}},data:{stock:{decrement:1}}})));
    assert.deepEqual(claims.map((claim)=>claim.count).sort(),[0,1]);
    await prisma.$transaction(async(tx)=>{const current=await tx.productVariant.findUniqueOrThrow({where:{id:variantId}});await tx.productVariant.update({where:{id:variantId},data:{stock:{increment:3}}});await tx.inventoryTransaction.create({data:{variantId,actorId:userId,adjustment:3,stockBefore:current.stock,stockAfter:current.stock+3,reason:"RESTOCK"}});});
    const order=await prisma.order.create({data:{orderNumber:`NX-${suffix}`,checkoutKey:randomUUID(),userId,shippingAddress:{fullName:"Phase Five",address:"10 Nile Street",city:"Cairo",postalCode:"11511",country:"Egypt",phone:"+201001234567"},paymentMethod:"ONLINE",shippingMethod:"STANDARD",currency:"EGP",subtotal:"100.00",discountPrice:"0.00",shippingPrice:"0.00",taxPrice:"0.00",totalPrice:"100.00",status:"PENDING",items:{create:{productId,categoryId,categoryName:category.name,variantId,sku:variant.sku,productName:product.name,variantName:variant.name,slug:product.slug,image:"/test.jpg",unitPrice:"100.00",quantity:1,lineTotal:"100.00"}}}});orderId=order.id;
    const payment=await prisma.payment.create({data:{orderId,provider:"PAYMOB",method:"ONLINE",status:"PENDING",amount:"100.00",currency:"EGP",providerPaymentId:`provider-${suffix}`,idempotencyKey:randomUUID()}});paymentId=payment.id;
    await prisma.paymentEvent.create({data:{paymentId,provider:"PAYMOB",providerEventId:`event-${suffix}`,eventType:"TRANSACTION"}});
    await assert.rejects(prisma.paymentEvent.create({data:{paymentId,provider:"PAYMOB",providerEventId:`event-${suffix}`,eventType:"TRANSACTION"}}));
    assert.equal((await prisma.inventoryTransaction.count({where:{variantId}})),1); assert.equal((await prisma.order.findUnique({where:{id:orderId},include:{items:true,payments:true}}))?.payments.length,1);
  } finally {
    if(paymentId){await prisma.paymentEvent.deleteMany({where:{paymentId}});await prisma.payment.delete({where:{id:paymentId}}).catch(()=>{});}if(orderId)await prisma.order.delete({where:{id:orderId}}).catch(()=>{});if(variantId)await prisma.inventoryTransaction.deleteMany({where:{variantId}});if(productId)await prisma.product.delete({where:{id:productId}}).catch(()=>{});if(categoryId)await prisma.category.delete({where:{id:categoryId}}).catch(()=>{});if(userId)await prisma.user.delete({where:{id:userId}}).catch(()=>{});await prisma.$disconnect();await pool.end();
  }
});
