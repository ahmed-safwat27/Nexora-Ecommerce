import { z } from 'zod'
import { 
    insertProductSchema,
    insertCartItemSchema,
    cartItemSchema, } 
from '@/lib/validators'

export type Product = z.infer<typeof insertProductSchema> & {
    id: string;
    rating: string;
    createdAt: Date;
};

export type Cart = z.infer<typeof insertCartItemSchema>;
export type CartItem = z.infer<typeof cartItemSchema>