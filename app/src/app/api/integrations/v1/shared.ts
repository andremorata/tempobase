import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { isProjectAccessible, isTaskAccessible, refsBelongToAccount } from "@/lib/auth/access";
import { AuthError, authErrorResponse } from "@/lib/auth/helpers";
import { hasRole, TRACKER_ROLES } from "@/lib/auth/roles";
import { createAuditLog, type AuditLogParams } from "@/lib/audit/logger";
import { prisma } from "@/lib/db/prisma";
import { toNumber } from "@/lib/db/decimal";
import { authenticateIntegration, type IntegrationCaller } from "@/lib/auth/integration-tokens";

export const isoDate = z.iso.date();

/**
 * 404 unless the project and task are in the caller's account and access scope. A task is
 * in scope only when its project is too, and it must belong to `projectId` when both are given.
 */
export async function refsOutOfScope(
  caller: IntegrationCaller,
  refs: { projectId?: string; taskId?: string },
): Promise<NextResponse | null> {
  const notFound = NextResponse.json({ error: "Project or task not found" }, { status: 404 });
  const { access, accountId } = caller;

  if (refs.projectId) {
    const inScope =
      isProjectAccessible(access, refs.projectId) &&
      (await refsBelongToAccount(accountId, { projectIds: [refs.projectId] }));
    if (!inScope) return notFound;
  }

  if (refs.taskId) {
    const task = await prisma.projectTask.findFirst({
      where: { id: refs.taskId, accountId, isDeleted: false },
      select: { projectId: true },
    });
    const inScope =
      task !== null &&
      isTaskAccessible(access, refs.taskId) &&
      isProjectAccessible(access, task.projectId) &&
      (!refs.projectId || task.projectId === refs.projectId);
    if (!inScope) return notFound;
  }

  return null;
}

export function integrationErrorResponse(error: unknown, label: string) {
  const authResponse = authErrorResponse(error);
  if (authResponse) return authResponse;

  if (error instanceof z.ZodError) {
    return NextResponse.json({ error: "Invalid query parameters", details: error.issues }, { status: 400 });
  }

  console.error(`${label} error:`, error);
  return NextResponse.json({ error: `Failed to ${label}` }, { status: 500 });
}

export function validationError(error: z.ZodError) {
  const fields = error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`);
  return NextResponse.json({ error: `Validation failed (${fields.join("; ")})`, details: error.issues }, { status: 400 });
}

/** A `write` token whose owner's role may change time entries (403 otherwise). */
export async function authenticateWriter(request: Request): Promise<IntegrationCaller> {
  const caller = await authenticateIntegration(request, "write");
  if (!hasRole(TRACKER_ROLES, caller.role)) throw new AuthError(403, "Your role cannot change time entries");
  return caller;
}

export const entryViewSelect = {
  id: true,
  entryDate: true,
  startTime: true,
  endTime: true,
  durationDecimal: true,
  description: true,
  isBillable: true,
  isRunning: true,
  project: { select: { id: true, name: true } },
  task: { select: { id: true, name: true } },
} satisfies Prisma.TimeEntrySelect;

export function toEntryView(e: Prisma.TimeEntryGetPayload<{ select: typeof entryViewSelect }>) {
  return {
    id: e.id,
    date: e.entryDate.toISOString().slice(0, 10),
    startTime: e.startTime,
    endTime: e.endTime,
    durationHours: e.durationDecimal == null ? null : toNumber(e.durationDecimal),
    description: e.description,
    project: e.project,
    task: e.task,
    isBillable: e.isBillable,
    isRunning: e.isRunning,
  };
}

/** The token owner's entry as the integration lists it, with `deleted` (null for another user's). */
export async function ownEntryView(caller: IntegrationCaller, id: string) {
  const row = await prisma.timeEntry.findFirst({
    where: { id, accountId: caller.accountId, userId: caller.userId },
    select: { ...entryViewSelect, isDeleted: true },
  });
  return row && { ...toEntryView(row), deleted: row.isDeleted };
}

/** Audits a direct write like an edit in the app, with the token owner as actor and the token recorded. */
export function auditIntegrationWrite(
  caller: IntegrationCaller,
  event: Pick<AuditLogParams, "action" | "entityId" | "summary"> & { changesJson: Record<string, unknown> },
) {
  return createAuditLog({
    accountId: caller.accountId,
    actorUserId: caller.userId,
    actorEmail: caller.email,
    actorName: caller.name,
    actorRole: caller.role,
    entityType: "TimeEntry",
    action: event.action,
    entityId: event.entityId,
    summary: `${event.summary} via integration "${caller.tokenName}"`,
    changesJson: { ...event.changesJson, integrationTokenId: caller.tokenId, integrationTokenName: caller.tokenName },
  });
}
