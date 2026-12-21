/** Firestore collection names (one place, no stringly-typed typos) and the document shapes. */

export const C = {
  users: 'users',
  uniqueEmail: 'unique_user_email',
  uniqueMobile: 'unique_user_mobile',
  uniqueUsername: 'unique_username',
  sessions: 'sessions',
  challenges: 'login_challenges',
  audit: 'audit_log',
  counters: 'counters',
  consents: 'consents',
  settings: 'settings',
  clientGroups: 'client_groups',
  companies: 'companies',
  documentCategories: 'document_categories',
  documents: 'documents',
  tasks: 'tasks',
  accessGrants: 'access_grants',
  timeEntries: 'time_entries',
  dpdpRequests: 'dpdp_requests',
  breachRegister: 'breach_register',
  workTypes: 'work_types',
  clientSets: 'client_sets',
  designations: 'designations',
  schedules: 'schedules',
  scheduleTakes: 'schedule_takes',
  taskNames: 'task_names',
  deletedCompanies: 'deleted_companies',
  faqs: 'faqs',
  leads: 'leads',
  changeRequests: 'change_requests',
} as const;

export type Role = 'director' | 'manager' | 'employee' | 'client';

/** Leads page access: employees get view or edit from a director or manager; directors and managers always manage. */
export type LeadAccess = 'view' | 'edit';
export const LEAD_STATUSES = ['new', 'contacted', 'proposal', 'negotiation', 'won', 'lost'] as const;
export type LeadStatus = typeof LEAD_STATUSES[number];
/** A prospective client: who they are, what service they want, who follows them up and when. */
export interface LeadDoc {
  id: string; name: string; contact_person: string | null; mobile: string | null; email: string | null; city: string | null;
  service: string; source: string | null; status: LeadStatus; value: number | null; assigned_to: string | null;
  /** Dates as YYYY-MM-DD: when the lead came in, the next follow-up, and the expected (or actual, once won or lost) close. */
  start_date: string; next_followup: string | null; close_date: string | null;
  notes: string | null; followups: LeadFollowup[];
  created_by: string; created_at: string; updated_by: string; updated_at: string;
}
export interface LeadFollowup { at: string; by: string; note: string; next_followup: string | null }

export interface ClientGroupDoc { id: string; name: string; created_at: string; created_by: string | null }

/** Kinds of work the firm does for a client (GST, Audit, ...), which the director ticks per client. */
export interface WorkTypeDoc { id: string; name: string; sort: number }
/** Names of recurring work (GSTR-1, TDS return, ...) picked from a list when scheduling or adding one's own task. */
export interface TaskNameDoc { id: string; name: string }
/** A help answer for staff who are stuck, posted by a director. Plain text; `topic` groups them (may be empty). */
export interface FaqDoc {
  id: string; topic: string; question: string; answer: string; created_by: string; created_at: string; updated_by: string; updated_at: string;
  /** Documents and videos the director attached; `key` is where the bytes are in the store. */
  files?: FaqFile[];
}
export interface FaqFile { id: string; name: string; type: string; size: number; key: string; added_at: string }
/** Staff titles (Senior Accountant, Article Assistant, ...), set by the director. A label only: rights come from the role. */
export interface DesignationDoc { id: string; name: string; created_at: string }

/** A named set of clients the director gives to staff. Not the client's own owner group (ClientGroupDoc). */
export interface ClientSetDoc { id: string; name: string; company_ids: string[]; member_ids: string[]; created_at: string; created_by: string }

/**
 * A Masters or client-group change someone other than a super admin asked for. It is applied, as the person who asked,
 * only when a super admin approves it. `body` is the request's JSON, kept as text.
 */
export interface ChangeRequestDoc {
  id: string; action: string; label: string; params: Record<string, string>; body: string;
  requested_by: string; requested_by_name: string; created_at: string;
  status: 'pending' | 'approving' | 'approved' | 'rejected';
  decided_by?: string | null; decided_by_name?: string | null; decided_at?: string | null; note?: string | null;
}

/** A client's constitution. Same list as src/constitution.ts. */
export const CONSTITUTIONS = [
  'Individual', 'Proprietorship', 'Partnership firm', 'LLP', 'Private limited company', 'Public limited company', 'One person company',
  'Section 8 company', 'HUF', 'Trust', 'Society', 'AOP / BOI', 'Government body', 'Other',
] as const;

export interface CompanyDoc {
  id: string;
  group_id: string;
  legal_name: string;
  pan: string | null;
  gstin: string | null;
  tally_name: string | null;
  manager_id: string | null;
  created_at: string;
  created_by: string | null;
  /** Work type ids from the client master. */
  work_types?: string[];
  /** Every GST registration, one per state (the state is the GSTIN's first two digits). `gstin` is the first of them. */
  gstins?: string[];
  /** Added by an employee: waits for its manager or a director. Files, tasks and the client's login stay closed until then. */
  approval?: 'pending' | null;
  approved_by?: string; approved_at?: string;
  /** Proprietorship, LLP, Private limited company, ... (CONSTITUTIONS); null when not given. */
  constitution?: (typeof CONSTITUTIONS)[number] | null;
}

export interface UserDoc {
  id: string;
  role: Role;
  name: string;
  email: string | null;
  mobile: string | null;
  /** Left over from before Firebase Authentication; removed by scripts/move-passwords-to-firebase.ts --remove-hashes. */
  password_hash?: string | null;
  status: 'active' | 'disabled';
  client_group_id: string | null;
  /** Client logins: more client groups this login may also open (an owner of companies in several groups). */
  extra_group_ids?: string[];
  /** A client login made with a client that waits for approval: kept off until the client is approved. */
  awaiting_approval?: boolean | null;
  failed_logins: number;
  locked_until: string | null;
  monitoring_notice_ack_at: string | null;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  /** Employees and limited managers: clients the director ticked for them in the client master. */
  client_ids?: string[];
  /** Managers: false once the director limits them to chosen clients (absent = every client). */
  all_clients?: boolean;
  designation_id?: string | null;
  /** Super admin: keeps the Masters and approves what others change there and in client groups. Set only by scripts/set-super-admin.ts. */
  super_admin?: boolean | null;
  /** Employees: what they may do on the Leads page, as a director or manager shared it (absent = no access). */
  leads?: LeadAccess | null;
  /** What the person signs in with; unique. Email and mobile are contact details that several logins may share. */
  username?: string;
  /** The Firebase Authentication account's email: the real email for accounts made before usernames, else an internal address. */
  auth_email?: string;
  /** When the password was last changed (by the person, or reset by the firm). The password is in Firebase Authentication. */
  password_changed_at?: string;
  /** File rights the director set for this person; absent = the role's defaults (see rights.ts). */
  rights?: Partial<Record<import('./rights.ts').Right, boolean>> | null;
}

export interface SessionDoc {
  id: string; // = sha256(token)
  user_id: string;
  created_at: string;
  last_seen: string;
  expires_at: string;
  ip: string | null;
  user_agent: string | null;
}

export interface ChallengeDoc {
  id: string;
  user_id: string | null; // null for unknown identifiers (prevents account enumeration)
  code_hash: string;
  expires_at: string;
  attempts: number;
  used_at: string | null;
  ip: string | null;
  created_at: string;
}

export interface AuditDoc {
  seq: number;
  ts: string;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  object_type: string | null;
  object_id: string | null;
  company_id: string | null;
  ip: string | null;
  details: string | null; // JSON string, matching the SQLite shape
  prev_hash: string;
  hash: string;
}

export interface ConsentDoc {
  id: string;
  user_id: string;
  notice_version: string;
  purposes: string[];
  given_at: string;
  withdrawn_at: string | null;
  ip: string | null;
}

export type TaskStatus = 'requested' | 'assigned' | 'in_progress' | 'submitted' | 'rework' | 'approved' | 'cancelled';
/** How often a task's work comes back; 'once' for one-off work. */
export const FREQUENCIES = ['once', 'monthly', 'quarterly', 'yearly'] as const;

export interface TaskDoc {
  id: string;
  company_id: string;
  type: string;
  title: string;
  period: string | null;
  /** How often this work comes back (monthly, quarterly, yearly), which decides how its period is written. */
  frequency?: (typeof FREQUENCIES)[number] | null;
  instructions: string | null;
  assignee_id: string | null;
  reviewer_id: string | null;
  created_by: string;
  due_date: string | null;
  statutory_due: string | null;
  /** Which of the client's GST registrations (state) the task is for, when it is for one. */
  gstin?: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: TaskStatus;
  estimate_hours: number | null;
  rework_count: number;
  submission_note: string | null;
  client_note: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  approved_at: string | null;
}

export interface TaskEventDoc {
  id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string;
  comment: string | null;
  created_at: string;
}

export interface AccessGrantDoc {
  id: string;
  task_id: string;
  employee_id: string;
  company_id: string;
  category_ids: string[];
  reason: string;
  status: 'requested' | 'granted' | 'rejected' | 'revoked';
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface DpdpRequestDoc {
  id: string;
  user_id: string;
  type: 'access' | 'correction' | 'erasure' | 'grievance' | 'nomination' | 'withdraw_consent';
  details: string;
  status: 'open' | 'in_progress' | 'closed' | 'rejected';
  response: string | null;
  due_at: string;
  handled_by: string | null;
  created_at: string;
  closed_at: string | null;
}

export interface BreachDoc {
  id: string;
  detected_at: string;
  description: string;
  data_affected: string;
  principals_affected: number | null;
  board_intimated_at: string | null;
  principals_notified_at: string | null;
  status: 'open' | 'contained' | 'closed';
  created_by: string;
  created_at: string;
}

export interface TimeEntryDoc {
  id: string;
  user_id: string;
  task_id: string | null;
  category: string | null;
  started_at: string;
  ended_at: string | null;
  last_heartbeat: string | null;
  idle_seconds: number;
  source: 'timer' | 'manual';
  note: string | null;
  status: 'ok' | 'pending_approval' | 'rejected';
  approved_by: string | null;
  created_at: string;
}
