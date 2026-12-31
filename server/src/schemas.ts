// Zod schemas for every request body. Text is trimmed, limits are checked here once.
import { z } from 'zod';

export const MAX_TEXT = 2000;

export const needSchema = z.enum(['evacuation', 'medical', 'food', 'water', 'shelter', 'other']);
export const transportModeSchema = z.enum(['foot', 'van', 'boat', 'unknown']);

const shortText = z.string().trim().min(1).max(120);
const longText = z.string().trim().min(1).max(300);
const id = z.string().min(1).max(60);
const version = z.number().int().min(0);
const time = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());

/** Forms often send "" for an empty field. Treat it as not sent. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** Edited fields: "" and null both mean "nothing here". */
const nullable = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    schema.nullish(),
  );

// Unknown fields are ignored here: a report from a person in trouble should not fail over a typo.
export const createReportSchema = z.object({
  // Hard to guess on purpose: an intake retry with the same id returns that family's token.
  eventId: z.string().regex(/^[\w-]{16,100}$/, 'use 16-100 letters, digits, - or _'),
  text: optional(z.string().trim().min(1).max(MAX_TEXT)),
  observedAt: optional(time),
  clientSentAt: optional(time),
  label: optional(shortText),
  need: optional(needSchema),
  complex: optional(shortText),
  accessPointId: optional(id),
  place: optional(shortText),
  assignmentId: optional(id),
  caseId: optional(id),
});
export type CreateReportInput = z.infer<typeof createReportSchema>;

const caseReviewSchema = z.strictObject({
  decision: z.literal('confirm'),
  kind: z.enum(['new_request', 'household_update']),
  caseId: id.optional(),
  baseVersion: version.optional(),
  place: nullable(shortText),
  condition: nullable(longText),
  need: nullable(needSchema),
  complex: nullable(shortText),
  accessPointId: nullable(id),
  observedAt: nullable(time),
  label: optional(shortText),
  reopen: z.boolean().optional(),
});
export type CaseReviewInput = z.infer<typeof caseReviewSchema>;

const accessReviewSchema = z.strictObject({
  decision: z.literal('confirm'),
  kind: z.literal('access_report'),
  accessPointId: id,
  transportMode: transportModeSchema,
  accessStatus: z.enum(['blocked', 'clear']),
  description: longText,
  observedAt: nullable(time),
});
export type AccessReviewInput = z.infer<typeof accessReviewSchema>;

export const reviewSchema = z.union(
  [z.strictObject({ decision: z.literal('reject') }), caseReviewSchema, accessReviewSchema],
  'send a valid decision, kind and fields (see docs/API.md)',
);

export const createAccessPointSchema = z.strictObject({
  complex: shortText,
  name: shortText,
  aliases: z.array(shortText).max(20).default([]),
});

export const createAssignmentSchema = z.strictObject({ caseId: id, teamId: id });

export const updateAssignmentSchema = z.strictObject({
  status: z.enum(['accepted', 'declined', 'on_site', 'done']),
  caseVersion: version.optional(),
  outcome: optional(longText),
});
export type UpdateAssignmentInput = z.infer<typeof updateAssignmentSchema>;

export const updateCaseSchema = z
  .strictObject({
    need: nullable(needSchema),
    complex: nullable(shortText),
    accessPointId: nullable(id),
    unreachable: z.boolean().optional(),
    needsMoreHelp: z.boolean().optional(),
    status: z.literal('closed').optional(),
    baseVersion: version.optional(),
  })
  .refine(
    ({ baseVersion: _ignored, ...changes }) => Object.values(changes).some((v) => v !== undefined),
    'send at least one change',
  );
export type UpdateCaseInput = z.infer<typeof updateCaseSchema>;

export const createWarningSchema = z.strictObject({
  accessPointId: id,
  transportMode: transportModeSchema,
  description: longText,
  observedAt: nullable(time),
});

export const updateWarningSchema = z.strictObject({
  status: z.enum(['needs_recheck', 'cleared']),
  baseVersion: version,
});

export const createAckSchema = z.strictObject({
  assignmentId: id,
  itemType: z.enum(['case', 'warning']),
  itemId: id,
  version: z.number().int().min(1),
});
export type CreateAckInput = z.infer<typeof createAckSchema>;
