// Shapes of database rows. Column names stay as they are in SQL.
import type {
  AiStatus,
  AssignmentStatus,
  CaseStatus,
  Need,
  ReviewStatus,
  Role,
  TransportMode,
  WarningStatus,
} from '../../shared/types.ts';

export interface AccessPointRow {
  id: string;
  complex: string;
  name: string;
  aliases: string;
}

export interface TeamRow {
  id: string;
  name: string;
  capabilities: string;
}

export interface CaseRow {
  id: string;
  room_id: string;
  label: string;
  need: Need | null;
  complex: string | null;
  access_point_id: string | null;
  status: CaseStatus;
  unreachable: number;
  needs_more_help: number;
  current_version: number;
  created_at: string;
}

export interface ReportRow {
  id: string;
  room_id: string;
  event_id: string;
  case_id: string | null;
  team_id: string | null;
  source_role: Role;
  original_text: string | null;
  audio_path: string | null;
  transcript: string | null;
  form: string | null;
  observed_at: string | null;
  client_sent_at: string | null;
  received_at: string;
  ai_status: AiStatus;
  ai_attempts: number;
  ai_next_at: string | null;
  ai_error: string | null;
  proposal: string | null;
  review_status: ReviewStatus;
}

export interface CaseVersionRow {
  case_id: string;
  version: number;
  place: string | null;
  condition: string | null;
  need: Need | null;
  access_point_id: string | null;
  source_report_id: string | null;
  observed_at: string | null;
  confirmed_at: string;
}

export interface AssignmentRow {
  id: string;
  case_id: string;
  team_id: string;
  status: AssignmentStatus;
  outcome: string | null;
  created_at: string;
}

export interface WarningRow {
  id: string;
  access_point_id: string;
  transport_mode: TransportMode;
  description: string;
  status: WarningStatus;
  version: number;
  source_report_id: string | null;
  observed_at: string | null;
  updated_at: string;
}
