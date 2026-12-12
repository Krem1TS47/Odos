import { z } from 'zod';
import type { ApplicationAudit } from './audit';

export const JobSchema = z.object({
  id: z.string().default(() => crypto.randomUUID()),
  company: z.string().min(1),
  title: z.string().min(1),
  location: z.string().optional(),
  url: z.string(),
  canonicalUrl: z.string().optional(),
  descriptionText: z.string().optional(),
  firstSeenAt: z.string().default(() => new Date().toISOString()),
  dedupeKey: z.string()
});

export const ApplicationStatusSchema = z.enum([
  'prefilled',
  'submitted',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  'abandoned'
]);

export const ApplicationEventSchema = z.object({
  id: z.string().default(() => crypto.randomUUID()),
  at: z.string().default(() => new Date().toISOString()),
  type: z.enum(['status_change', 'note', 'followup_due']),
  data: z.record(z.any()).default({})
});

export const ApplicationSchema = z.object({
  id: z.string().default(() => crypto.randomUUID()),
  jobId: z.string(),
  status: ApplicationStatusSchema.default('prefilled'),
  resumeId: z.string().optional(),
  documentSelections: z.object({
    resume: z.string().nullable().optional(),
    cover_letter: z.string().nullable().optional(),
    other: z.string().nullable().optional()
  }).optional(),
  /** Which set of country-specific details the applicant chose for this application. */
  profileSetId: z.string().optional(),
  prefilledAt: z.string().default(() => new Date().toISOString()),
  submittedAt: z.string().optional(),
  archivedAt: z.string().optional(),
  submittedAnswers: z.record(z.string()).optional().default({}),
  notes: z.string().optional().default(''),
  events: z.array(ApplicationEventSchema).default([])
});

export type Job = z.infer<typeof JobSchema>;
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
export type ApplicationEvent = z.infer<typeof ApplicationEventSchema>;
export type Application = z.infer<typeof ApplicationSchema>;

export type PreparedApplication =
  | { alreadyApplied: false; isDuplicate: boolean; job: Job; application: Application }
  | { alreadyApplied: true; isDuplicate: true; job?: Job; application?: Application; priorAudit?: ApplicationAudit };

/** Older trackers sometimes kept the submission time only in their history. */
export function submissionDate(app: Application, auditDate?: string): string | undefined {
  if (Number.isFinite(Date.parse(app.submittedAt || ''))) return app.submittedAt;
  const event = [...(app.events || [])].reverse().find(e =>
    e.type === 'status_change' && e.data?.to === 'submitted' && Number.isFinite(Date.parse(e.at))
  );
  if (event) return event.at;
  return Number.isFinite(Date.parse(auditDate || '')) ? auditDate : app.prefilledAt;
}
