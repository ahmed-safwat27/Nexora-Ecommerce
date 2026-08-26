-- Enforce one active cart per authenticated user and one cart per guest session.
-- PostgreSQL unique indexes allow multiple NULL userId values, so guest carts remain valid.
CREATE UNIQUE INDEX "cart_user_id_key" ON "Cart"("userId");
CREATE UNIQUE INDEX "cart_session_cart_id_key" ON "Cart"("sessionCartId");
