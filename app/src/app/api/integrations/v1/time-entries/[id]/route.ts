/**
 * PATCH /api/integrations/v1/time-entries/[id] - Correct one of the token owner's entries now.
 * DELETE /api/integrations/v1/time-entries/[id] - Soft-delete one of the token owner's entries now.
 *
 * Both need the `write` scope and apply without confirmation in the app. Another user's or
 * account's entry returns 404, also for Owner/Admin. PATCH takes only the fields to change, with
 * the rules of a prepared `correct_entry` operation, and returns `before` so the change can be
 * undone with another PATCH. Both are safe to retry: an entry that already has the values, or is
 * already deleted, is returned without a new write.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isProjectAccessible, isTaskAccessible } from "@/lib/auth/access";
import { prisma } from "@/lib/db/prisma";
import {
  changedFields,
  checkCorrection,
  correctionData,
  EntryChangesSchema,
  entrySnapshot,
  findCorrectableEntry,
  mergeChanges,
  toEntryChanges,
  unchangedSince,
} from "@/lib/integrations/operations";
import { summarizeTimeEntryAudit, toTimeEntryAuditSnapshot } from "@/app/api/time-entries/audit";
import { auditIntegrationWrite, authenticateWriter, integrationErrorResponse, ownEntryView, validationError } from "../../shared";

type Context = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Time entry not found" }, { status: 404 });
const isUuid = (id: string) => z.string().uuid().safeParse(id).success;

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const caller = await authenticateWriter(request);
    const { id } = await params;
    if (!isUuid(id)) return notFound();
    const parsed = EntryChangesSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(parsed.error);

    const owner = { accountId: caller.accountId, userId: caller.userId };
    const found = await findCorrectableEntry(owner, id);
    if ("violation" in found) return NextResponse.json({ error: found.violation.error }, { status: found.violation.status });

    const before = entrySnapshot(found.entry);
    const changes = toEntryChanges(parsed.data);
    const changed = changedFields(before, mergeChanges(before, changes));
    if (changed.length === 0) return NextResponse.json({ entry: await ownEntryView(caller, id), before, changedFields: [] });

    const violation = await checkCorrection(caller.accountId, caller.access, before, changes);
    if (violation) return NextResponse.json({ error: violation.error }, { status: violation.status });

    // Compare and write in one statement, so an edit made in between is never overwritten.
    const written = await prisma.timeEntry.updateMany({
      where: { id, ...owner, isDeleted: false, isRunning: false, ...unchangedSince(before) },
      data: correctionData(before, changes, new Date()),
    });
    if (written.count === 0) {
      return NextResponse.json({ error: "The entry changed while saving; nothing was written. List it again and retry." }, { status: 409 });
    }

    const updated = await prisma.timeEntry.findUniqueOrThrow({ where: { id } });
    await auditIntegrationWrite(caller, {
      action: "update",
      entityId: id,
      summary: summarizeTimeEntryAudit("update", updated),
      changesJson: { before: toTimeEntryAuditSnapshot(found.entry), after: toTimeEntryAuditSnapshot(updated) },
    });
    return NextResponse.json({ entry: await ownEntryView(caller, id), before, changedFields: changed });
  } catch (error) {
    return integrationErrorResponse(error, "correct time entry");
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const caller = await authenticateWriter(request);
    const { id } = await params;
    if (!isUuid(id)) return notFound();

    // Same access rule as DELETE /api/time-entries/[id], restricted to the token owner's entries.
    const entry = await prisma.timeEntry.findFirst({ where: { id, accountId: caller.accountId, userId: caller.userId } });
    if (!entry || !isProjectAccessible(caller.access, entry.projectId) || !isTaskAccessible(caller.access, entry.taskId)) return notFound();

    if (!entry.isDeleted) {
      const deleted = await prisma.timeEntry.updateMany({
        where: { id, isDeleted: false },
        data: { isDeleted: true, updatedAt: new Date() },
      });
      if (deleted.count > 0) {
        await auditIntegrationWrite(caller, {
          action: "delete",
          entityId: id,
          summary: summarizeTimeEntryAudit("delete", entry),
          changesJson: toTimeEntryAuditSnapshot(entry),
        });
      }
    }
    return NextResponse.json({ entry: await ownEntryView(caller, id) });
  } catch (error) {
    return integrationErrorResponse(error, "delete time entry");
  }
}
