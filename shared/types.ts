// API types shared by the server (Person A) and the client (Person B).
// Types only: import them with `import type`. Tell each other before changing this file.
// All times are ISO 8601 strings in UTC, for example "2026-12-31T10:00:00.000Z".

export type Role = 'intake' | 'coordinator' | 'team' | 'resident';
export type Need = 'evacuation' | 'medical' | 'food' | 'water' | 'shelter' | 'other';
export type TransportMode = 'foot' | 'van' | 'boat' | 'unknown';
export type AccessStatus = 'blocked' | 'clear' | 'unknown';
export type ReportKind = 'new_request' | 'household_update' | 'access_report' | 'unclear';

export type CaseStatus =
  | 'new'
  | 'reviewed'
  | 'assigned'
  | 'accepted'
  | 'on_site'
  | 'outcome_reported'
  | 'closed';
export type AssignmentStatus =
  | 'assigned'
  | 'accepted'
  | 'declined'
  | 'on_site'
  | 'done'
  | 'cancelled';
export type WarningStatus = 'confirmed' | 'needs_recheck' | 'cleared';
export type AiStatus = 'pending' | 'processing' | 'done' | 'failed' | 'skipped';
export type ReviewStatus = 'pending' | 'confirmed' | 'rejected';

/** Hints for the coordinator. They never block or change anything by themselves. */
export type ReviewFlag = 'older_than_current' | 'matches_earlier_place' | 'time_unknown';

// ---------------------------------------------------------------- errors

export interface ApiError {
  error: { code: string; message: string };
}

// ---------------------------------------------------------------- health and rooms

/** GET /api/health */
export interface HealthResponse {
  ok: boolean;
  database: boolean;
  /** true when the provider is configured. It does not prove that the key works. */
  speech: boolean;
  llm: boolean;
}

/** POST /api/rooms. The only time these tokens are shown. */
export interface CreateRoomResponse {
  roomId: string;
  expiresAt: string;
  tokens: {
    intake: string;
    coordinator: string;
    teams: { teamId: string; name: string; token: string }[];
  };
}

/** Reply for simple actions. */
export interface OkResponse {
  ok: true;
}

// ---------------------------------------------------------------- reports

/** What the sender picked in the form. Unconfirmed: only helps the coordinator. */
export interface ReportForm {
  label: string | null;
  need: Need | null;
  complex: string | null;
  accessPointId: string | null;
  place: string | null;
}

/**
 * POST /api/reports as JSON. For audio, send the same fields as multipart form
 * fields plus one WAV file in the field "audio".
 */
export interface CreateReportRequest {
  /** 16-100 characters (letters, digits, - and _). Make one per message and reuse it on retry. */
  eventId: string;
  /** Up to 2,000 characters. Required unless audio is sent. */
  text?: string;
  /** When the sender saw this. Leave out if unknown, for example for a forward. */
  observedAt?: string;
  /** Phone time when the message was sent. */
  clientSentAt?: string;
  /** Optional form values. */
  label?: string;
  need?: Need;
  complex?: string;
  accessPointId?: string;
  place?: string;
  /** Teams only: the household this message is about. Leave out for an entrance report. */
  assignmentId?: string;
  /** Coordinator only: the household this message is about. */
  caseId?: string;
}

export interface CreateReportResponse {
  reportId: string;
  caseId: string | null;
  receivedAt: string;
  /** Only for intake reports: private token for this family's status page. */
  residentToken?: string;
}

/** What the AI suggests. Never applied without a coordinator. */
export interface Proposal {
  kind: ReportKind;
  need: Need | null;
  complex: string | null;
  place: string | null;
  condition: string | null;
  accessPointId: string | null;
  transportMode: TransportMode | null;
  accessStatus: AccessStatus | null;
  timePhrase: string | null;
  uncertain: boolean;
  supportingPhrases: string[];
}

/** POST /api/reports/:id/review. Always send the final values the coordinator sees. */
export type ReviewRequest =
  | { decision: 'reject' }
  | {
      decision: 'confirm';
      kind: 'new_request' | 'household_update';
      /** Needed only when the report is not linked to a case yet. */
      caseId?: string;
      /** The case's currentVersion on screen. Required when the case exists. */
      baseVersion?: number;
      /** For every field below: null or missing means "not mentioned, keep the current value". */
      place?: string | null;
      condition?: string | null;
      need?: Need | null;
      complex?: string | null;
      accessPointId?: string | null;
      /** Missing means: use the report's own observedAt. */
      observedAt?: string | null;
      /** Name for a new case, or a corrected name. */
      label?: string;
      /** Must be true to confirm an update on a closed case. It opens the case again. */
      reopen?: boolean;
    }
  | {
      decision: 'confirm';
      kind: 'access_report';
      accessPointId: string;
      transportMode: TransportMode;
      /** "clear" records the report only. Clear the warning itself with PATCH /api/warnings/:id. */
      accessStatus: 'blocked' | 'clear';
      /** Shown to every affected team. Do not write family details here. */
      description: string;
      observedAt?: string | null;
    };

export interface ReviewResponse {
  reportId: string;
  reviewStatus: ReviewStatus;
  caseId: string | null;
  caseVersion: number | null;
  warningId: string | null;
  warningVersion: number | null;
}

// ---------------------------------------------------------------- coordinator and team actions

/** POST /api/access-points */
export interface CreateAccessPointRequest {
  complex: string;
  name: string;
  aliases?: string[];
}

export interface AccessPoint {
  id: string;
  complex: string;
  name: string;
  aliases: string[];
}

/** POST /api/assignments */
export interface CreateAssignmentRequest {
  caseId: string;
  teamId: string;
}

/** PATCH /api/assignments/:id (own team) */
export interface UpdateAssignmentRequest {
  status: 'accepted' | 'declined' | 'on_site' | 'done';
  /** With "accepted": the brief version on screen. Returns 409 if a newer one exists. */
  caseVersion?: number;
  /** Required with "done". */
  outcome?: string;
}

export interface AssignmentResponse {
  id: string;
  caseId: string;
  teamId: string;
  status: AssignmentStatus;
  outcome: string | null;
}

/**
 * PATCH /api/cases/:id. Changing need, complex or entrance on a reviewed case makes a
 * new case version, so the family's own team is told.
 */
export interface UpdateCaseRequest {
  need?: Need | null;
  complex?: string | null;
  /** null removes the entrance. */
  accessPointId?: string | null;
  unreachable?: boolean;
  needsMoreHelp?: boolean;
  status?: 'closed';
  /** Optional. If sent and the case has changed since, returns 409. */
  baseVersion?: number;
}

export interface CaseResponse {
  id: string;
  status: CaseStatus;
  currentVersion: number;
}

/** POST /api/warnings. An active warning for the same entrance and mode gets a new version. */
export interface CreateWarningRequest {
  accessPointId: string;
  transportMode: TransportMode;
  /** Shown to every affected team. Do not write family details here. */
  description: string;
  observedAt?: string | null;
}

/** PATCH /api/warnings/:id */
export interface UpdateWarningRequest {
  status: 'needs_recheck' | 'cleared';
  /** The warning version on screen. Returns 409 if it was reported again meanwhile. */
  baseVersion: number;
}

export interface WarningResponse {
  id: string;
  status: WarningStatus;
  version: number;
}

/** POST /api/acks (own team) */
export interface CreateAckRequest {
  assignmentId: string;
  itemType: 'case' | 'warning';
  itemId: string;
  /** The exact version the team saw on screen. */
  version: number;
}

// ---------------------------------------------------------------- GET /api/sync

interface SyncBase {
  revision: number;
  /** Show this on every screen. */
  notice: string;
}

export type SyncResponse = IntakeSync | CoordinatorSync | TeamSync | ResidentSync;

export interface IntakeSync extends SyncBase {
  role: 'intake';
  complexes: { name: string; entrances: { id: string; name: string }[] }[];
}

export interface CoordinatorReport {
  id: string;
  caseId: string | null;
  teamId: string | null;
  sourceRole: Role;
  text: string | null;
  /** Load it with fetch and the Authorization header, then URL.createObjectURL. */
  hasAudio: boolean;
  transcript: string | null;
  form: ReportForm | null;
  observedAt: string | null;
  clientSentAt: string | null;
  receivedAt: string;
  aiStatus: AiStatus;
  /** Ready to show, for example "AI unavailable, fill manually". */
  aiMessage: string | null;
  proposal: Proposal | null;
  reviewStatus: ReviewStatus;
  /** Only filled while the review is pending. */
  flags: ReviewFlag[];
  /** Active warning for the suggested entrance and mode, if there is one. */
  relatedWarningId: string | null;
}

export interface CaseVersion {
  version: number;
  place: string | null;
  condition: string | null;
  need: Need | null;
  accessPointId: string | null;
  sourceReportId: string | null;
  observedAt: string | null;
  confirmedAt: string;
}

/** Set when a warning might affect this case but its entrance is not known. */
export type EntranceCheck = 'entrance_unknown_check_manually' | null;

export interface CoordinatorCase {
  id: string;
  label: string;
  need: Need | null;
  complex: string | null;
  accessPointId: string | null;
  status: CaseStatus;
  unreachable: boolean;
  needsMoreHelp: boolean;
  currentVersion: number;
  createdAt: string;
  /** Oldest first. The last one is current. */
  versions: CaseVersion[];
  entranceCheck: EntranceCheck;
}

export interface CoordinatorAssignment {
  id: string;
  caseId: string;
  teamId: string;
  status: AssignmentStatus;
  outcome: string | null;
  createdAt: string;
  /** Highest household version this team has acknowledged. 0 means none. */
  caseVersionSeen: number;
  /** true while this team still has to acknowledge the current household version. */
  caseAckPending: boolean;
}

export interface CoordinatorWarning {
  id: string;
  accessPointId: string;
  transportMode: TransportMode;
  description: string;
  /** Ready to show. */
  text: string;
  status: WarningStatus;
  version: number;
  sourceReportId: string | null;
  observedAt: string | null;
  updatedAt: string;
  /** Every active assignment this warning reaches, and who has seen this version. */
  recipients: { assignmentId: string; teamId: string; caseId: string; acknowledged: boolean }[];
}

export interface CoordinatorSync extends SyncBase {
  role: 'coordinator';
  ai: { speech: boolean; llm: boolean; callsUsed: number; callsLimit: number };
  /** Newest first. */
  reports: CoordinatorReport[];
  cases: CoordinatorCase[];
  teams: { id: string; name: string; capabilities: string[] }[];
  accessPoints: AccessPoint[];
  assignments: CoordinatorAssignment[];
  warnings: CoordinatorWarning[];
}

export interface BriefChange {
  field: 'place' | 'condition' | 'need' | 'entrance';
  from: string | null;
  to: string | null;
}

export interface TeamWarning {
  id: string;
  version: number;
  status: 'confirmed' | 'needs_recheck';
  transportMode: TransportMode;
  /** Ready to show. Always says that other modes are unknown. */
  text: string;
  observedAt: string | null;
  needsAck: boolean;
}

export interface TeamAssignment {
  id: string;
  status: 'assigned' | 'accepted' | 'on_site';
  case: {
    id: string;
    label: string;
    need: Need | null;
    complex: string | null;
    entrance: string | null;
    version: number;
    place: string | null;
    condition: string | null;
    observedAt: string | null;
    confirmedAt: string | null;
    unreachable: boolean;
    needsMoreHelp: boolean;
    needsAck: boolean;
    /** The version this team last acknowledged. 0 means none. */
    lastSeenVersion: number;
    /** Place in the version this team last acknowledged, if it differs from now. */
    previousPlace: string | null;
    /** Combined change since this team last acknowledged. Empty when nothing is pending. */
    changes: BriefChange[];
    entranceCheck: EntranceCheck;
  };
  warnings: TeamWarning[];
}

export interface TeamSync extends SyncBase {
  role: 'team';
  team: { id: string; name: string; capabilities: string[] };
  /** Entrances, so a crew can pick one in an obstacle report. */
  accessPoints: { id: string; complex: string; name: string }[];
  /** Active assignments only. */
  assignments: TeamAssignment[];
}

export interface ResidentSync extends SyncBase {
  role: 'resident';
  case: {
    label: string;
    status: CaseStatus;
    received: boolean;
    reviewed: boolean;
    teamAccepted: boolean;
    /** Names of teams that accepted. */
    teams: string[];
    receivedAt: string;
    /** Latest details confirmed by the coordinator. null before the first review. */
    confirmed: { place: string | null; condition: string | null; confirmedAt: string } | null;
  };
  /** This family's own messages, oldest first. */
  messages: {
    id: string;
    text: string | null;
    hasAudio: boolean;
    receivedAt: string;
    status: 'received' | 'reviewed';
  }[];
}
