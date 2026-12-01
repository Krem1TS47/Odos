import { z } from 'zod';

export const StoredAnswerCategorySchema = z.enum([
  'eligibility',
  'demographic',
  'motivation',
  'logistics',
  'other'
]);

export const AnswerScopeSchema = z.object({
  kind: z.enum(['employer', 'application']),
  key: z.string().trim().min(1)
});
export type AnswerScope = z.infer<typeof AnswerScopeSchema>;

export const StoredAnswerSchema = z.object({
  id: z.string().default(() => crypto.randomUUID()),
  questionPatterns: z.array(z.string()).min(1),
  category: StoredAnswerCategorySchema,
  answer: z.string(),
  autoFill: z.boolean().default(false),
  scope: AnswerScopeSchema.optional()
});

export type StoredAnswerCategory = z.infer<typeof StoredAnswerCategorySchema>;
export type StoredAnswer = z.infer<typeof StoredAnswerSchema>;
