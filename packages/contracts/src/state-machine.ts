import type { OrgRole, ReportStatus } from './enums.js';

export interface TransitionRule {
  from: ReportStatus;
  to: ReportStatus;
  allowedRoles: readonly OrgRole[];
  requiresAssignedWorker?: boolean;
  requiresOwner?: boolean;
  requiresReason?: boolean;
  description: string;
}

export const REPORT_TRANSITIONS: readonly TransitionRule[] = [
  {
    from: 'submitted',
    to: 'triaged',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Triage submitted report with department, priority, and SLA deadline.',
  },
  {
    from: 'submitted',
    to: 'rejected',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Reject invalid or out-of-scope report with reason.',
  },
  {
    from: 'triaged',
    to: 'assigned',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Assign triaged report to eligible field worker.',
  },
  {
    from: 'assigned',
    to: 'accepted',
    allowedRoles: ['worker'],
    requiresAssignedWorker: true,
    description: 'Assigned worker accepts task.',
  },
  {
    from: 'assigned',
    to: 'reassignment_requested',
    allowedRoles: ['worker', 'officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Assigned worker rejects or staff requests reassignment.',
  },
  {
    from: 'reassignment_requested',
    to: 'assigned',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Assign report to a different worker.',
  },
  {
    from: 'reassignment_requested',
    to: 'triaged',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Return report to department triage queue.',
  },
  {
    from: 'accepted',
    to: 'in_progress',
    allowedRoles: ['worker'],
    requiresAssignedWorker: true,
    description: 'Assigned worker begins work.',
  },
  {
    from: 'accepted',
    to: 'reassignment_requested',
    allowedRoles: ['worker'],
    requiresAssignedWorker: true,
    requiresReason: true,
    description: 'Assigned worker requests reassignment before starting.',
  },
  {
    from: 'in_progress',
    to: 'blocked',
    allowedRoles: ['worker'],
    requiresAssignedWorker: true,
    requiresReason: true,
    description: 'Assigned worker flags task blocked.',
  },
  {
    from: 'in_progress',
    to: 'resolved_pending_verification',
    allowedRoles: ['worker'],
    requiresAssignedWorker: true,
    description: 'Assigned worker submits completed work for verification.',
  },
  {
    from: 'blocked',
    to: 'in_progress',
    allowedRoles: ['worker', 'officer', 'supervisor', 'org_admin'],
    description: 'Unblock task and resume progress.',
  },
  {
    from: 'blocked',
    to: 'reassignment_requested',
    allowedRoles: ['worker', 'officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Close blocked assignment and request reassignment.',
  },
  {
    from: 'resolved_pending_verification',
    to: 'verified',
    allowedRoles: ['supervisor', 'org_admin'],
    description: 'Supervisor verifies completion (separation of duties enforced).',
  },
  {
    from: 'resolved_pending_verification',
    to: 'in_progress',
    allowedRoles: ['supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Supervisor rejects fix and sends back to worker.',
  },
  {
    from: 'verified',
    to: 'reopened',
    allowedRoles: ['citizen', 'supervisor', 'org_admin'],
    requiresOwner: true,
    description: 'Citizen (in window) or supervisor/admin reopens verified report.',
  },
  {
    from: 'reopened',
    to: 'triaged',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Re-triage reopened report.',
  },
  {
    from: 'reopened',
    to: 'assigned',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    description: 'Reassign reopened report directly.',
  },
  {
    from: 'submitted',
    to: 'cancelled',
    allowedRoles: ['citizen', 'officer', 'supervisor', 'org_admin'],
    requiresOwner: true,
    requiresReason: true,
    description: 'Cancel submitted report.',
  },
  {
    from: 'triaged',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel triaged report.',
  },
  {
    from: 'assigned',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel assigned report.',
  },
  {
    from: 'reassignment_requested',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel report awaiting reassignment.',
  },
  {
    from: 'accepted',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel accepted report.',
  },
  {
    from: 'in_progress',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel in-progress report.',
  },
  {
    from: 'blocked',
    to: 'cancelled',
    allowedRoles: ['officer', 'supervisor', 'org_admin'],
    requiresReason: true,
    description: 'Cancel blocked report.',
  },
];

export interface TransitionContext {
  isOwner?: boolean;
  isAssignedWorker?: boolean;
  actorUserId?: string;
  lastWorkerId?: string | null;
  reason?: string | null;
  safetyCritical?: boolean;
  hasCompletionNotes?: boolean;
  hasCompletionEvidence?: boolean;
  requireCompletionEvidence?: boolean;
  withinReopenWindow?: boolean;
  underMaxReopens?: boolean;
  overrideReopenPolicy?: boolean;
}

export interface TransitionResult {
  allowed: boolean;
  code?:
    | 'INVALID_TRANSITION'
    | 'FORBIDDEN'
    | 'VALIDATION_ERROR'
    | 'REOPEN_WINDOW_EXPIRED'
    | 'EVIDENCE_REQUIRED';
  message?: string;
}

export function canTransition(
  from: ReportStatus,
  to: ReportStatus,
  role: OrgRole,
  ctx: TransitionContext = {},
): TransitionResult {
  const rule = REPORT_TRANSITIONS.find((r) => r.from === from && r.to === to);
  if (!rule) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Cannot transition report from "${from}" to "${to}".`,
    };
  }

  if (!rule.allowedRoles.includes(role)) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: `Role "${role}" cannot transition report from "${from}" to "${to}".`,
    };
  }

  if (role === 'worker' && (rule.requiresAssignedWorker || from === 'assigned' || from === 'blocked')) {
    if (!ctx.isAssignedWorker) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        message: 'Only the assigned worker may perform this transition.',
      };
    }
  }

  if (role === 'citizen' && rule.requiresOwner && !ctx.isOwner) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'Citizens may only perform this transition on their own reports.',
    };
  }

  if (rule.requiresReason && (!ctx.reason || ctx.reason.trim().length < 3)) {
    return {
      allowed: false,
      code: 'VALIDATION_ERROR',
      message: 'A non-empty reason is required for this transition.',
    };
  }

  if (to === 'cancelled' && ctx.safetyCritical && role === 'officer') {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'Safety-critical reports can only be cancelled by a supervisor or org_admin.',
    };
  }

  if (to === 'verified' && ctx.actorUserId && ctx.lastWorkerId && ctx.actorUserId === ctx.lastWorkerId) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'Separation of duties: the worker who completed the fix cannot verify it.',
    };
  }

  if (to === 'resolved_pending_verification') {
    if (!ctx.hasCompletionNotes) {
      return {
        allowed: false,
        code: 'VALIDATION_ERROR',
        message: 'Completion notes are required.',
      };
    }
    if (ctx.requireCompletionEvidence && !ctx.hasCompletionEvidence) {
      return {
        allowed: false,
        code: 'EVIDENCE_REQUIRED',
        message: 'At least one verified completion attachment is required.',
      };
    }
  }

  if (from === 'verified' && to === 'reopened') {
    if (role === 'citizen') {
      if (ctx.withinReopenWindow === false || ctx.underMaxReopens === false) {
        return {
          allowed: false,
          code: 'REOPEN_WINDOW_EXPIRED',
          message: 'Report reopen window has expired or maximum reopens reached.',
        };
      }
    } else if (
      ctx.withinReopenWindow === false &&
      !ctx.overrideReopenPolicy &&
      (!ctx.reason || ctx.reason.trim().length < 3)
    ) {
      return {
        allowed: false,
        code: 'VALIDATION_ERROR',
        message: 'A reason is required to override the reopen window.',
      };
    }
  }

  return { allowed: true };
}
