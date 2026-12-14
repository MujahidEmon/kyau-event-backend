import { z } from 'zod';

export const departmentIdParamsSchema = z.object({ departmentId: z.string().uuid() });
