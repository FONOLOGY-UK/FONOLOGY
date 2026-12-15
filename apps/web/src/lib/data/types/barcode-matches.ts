import { z } from 'zod';

/** A product in one shop that carries a barcode other shops also carry (Chunk 3, Dec 2026). */
export const barcodeMatchMemberSchema = z.object({
  productId: z.string().uuid(),
  shopId: z.string().uuid(),
  shopName: z.string(),
  name: z.string(),
  masterId: z.string().uuid().nullable(),
});

export const barcodeMatchGroupSchema = z.object({
  barcode: z.string(),
  members: z.array(barcodeMatchMemberSchema),
  /** True once every product in the group is already one website listing. */
  joined: z.boolean(),
});

export const barcodeMatchesSchema = z.object({ groups: z.array(barcodeMatchGroupSchema) });
export const barcodeJoinResultSchema = z.object({
  joined: z.number().int(),
  skipped: z.array(z.object({ barcode: z.string(), reason: z.string() })),
});

export type BarcodeMatchGroup = z.infer<typeof barcodeMatchGroupSchema>;
export type BarcodeMatchMember = z.infer<typeof barcodeMatchMemberSchema>;
export type BarcodeJoinResult = z.infer<typeof barcodeJoinResultSchema>;
