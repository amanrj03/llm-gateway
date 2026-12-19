import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';

const requestLimit = z.number().int().positive().max(2147483647);
export const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).refine(name =>
    !/vg_[\w-]{43}|adm_[a-f0-9]{64}/i.test(name)),
  requestLimit,
});
export const updateSchema = z.strictObject({
  requestLimit: requestLimit.optional(),
  isActive: z.boolean().optional(),
}).refine(value => Object.keys(value).length > 0);
export const idSchema = z.uuid();
export const listSchema = z.strictObject({
  limit: z.string().regex(/^[1-9]\d?$/).transform(Number).pipe(z.number().max(50)).default(20),
  after: idSchema.optional(),
});

export function validate(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'INVALID_REQUEST');
  return result.data;
}
