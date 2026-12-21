-- QA-only fixtures (disposable database; not part of the repository)
insert into "Category"(id,name,slug,description,status,"updatedAt") values
 (gen_random_uuid(),'مستلزمات السفر','qa-travel-ar','تصنيف اختبار','ACTIVE',now()),
 (gen_random_uuid(),'Hidden Category','qa-hidden-cat','qa','ARCHIVED',now());
do $$
declare rec record; pid uuid; cid uuid;
begin
 for rec in select * from (values
   ('qa-arabic-bag','حقيبة ظهر كبيرة للسفر والاستخدام اليومي الطويل مع جيوب متعددة ومقاومة للماء وتصميم مريح للكتفين','qa-travel-ar','نكسورا','ACTIVE',true,'780.50',4),
   ('qa-long-name','Nexora Ultra-Expandable Weatherproof Commuter Organizer Backpack With Detachable Laptop Compartment And Reflective Trim Edition','bags','Nexora','ACTIVE',true,'12345.05',2),
   ('qa-unbroken','SKU-LIKE-Name-NXQAUNBROKENNAMEXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX','bags','Nexora','ACTIVE',true,'300.00',0),
   ('qa-draft','Draft Secret Lamp','bags','Nexora','DRAFT',true,'100.00',5),
   ('qa-noimage','No Image Widget','bags','Nexora','ACTIVE',false,'100.00',5),
   ('qa-in-hidden-cat','Hidden Category Gadget','qa-hidden-cat','Nexora','ACTIVE',true,'100.00',5)
 ) as t(slug,name,cat,brand,status,img,price,stock)
 loop
  select id into cid from "Category" where slug=rec.cat;
  pid := gen_random_uuid();
  insert into "Product"(id,name,slug,brand,description,"shortDescription",status,"categoryId",price,"updatedAt")
   values (pid,rec.name,rec.slug,rec.brand,'QA fixture','QA fixture',rec.status::"ProductStatus",cid,rec.price::numeric,now());
  if rec.img then insert into "ProductImage"(id,"productId",url,"altText",position) values (gen_random_uuid(),pid,'/images/products/nike-air-max-270.jpg',rec.name,0); end if;
  insert into "ProductVariant"(id,"productId",sku,name,color,price,stock,status,"isDefault","updatedAt")
   values (gen_random_uuid(),pid,upper(rec.slug),'Default','Black',rec.price::numeric,rec.stock,'ACTIVE',true,now());
 end loop;
end $$;
