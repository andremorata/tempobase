/**
 * GET /api/integrations/v1/time-entries - The token owner's own entries, newest first.
 * POST /api/integrations/v1/time-entries - Save a manual entry now (`write` scope), with no
 * confirmation in the app. Same body and rules as a prepared `create_entry` operation.
 *
 * Always scoped to the token owner, also for Owner/Admin. Never returns amounts.
 */

import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { applyAccessFilter } from "@/lib/auth/access";
import { authenticateIntegration, type IntegrationCaller } from "@/lib/auth/integration-tokens";
import {
  checkEntryPayload,
  CREATE_ENTRY,
  PrepareEntrySchema,
  samePayload,
  toEntryPayload,
  type EntryPayload,
} from "@/lib/integrations/operations";
import { createManualEntry } from "@/lib/time-entries/manual-entry";
import { summarizeTimeEntryAudit, toTimeEntryAuditSnapshot } from "@/app/api/time-entries/audit";
import {
  auditIntegrationWrite,
  authenticateWriter,
  entryViewSelect,
  integrationErrorResponse,
  isoDate,
  ownEntryView,
  refsOutOfScope,
  toEntryView,
  validationError,
} from "../shared";

const QuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  projectId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  description: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(25),
});

export async function GET(request: NextRequest) {
  try {
    const caller = await authenticateIntegration(request, "read");
    const query = QuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));

    const outOfScope = await refsOutOfScope(caller, query);
    if (outOfScope) return outOfScope;

    const where: Prisma.TimeEntryWhereInput = { accountId: caller.accountId, isDeleted: false };
    if (query.from || query.to) {
      where.entryDate = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }
    applyAccessFilter(where, caller.access, query.projectId, query.taskId);
    if (query.description) where.description = { contains: query.description, mode: "insensitive" };

    const rows = await prisma.timeEntry.findMany({
      where,
      select: entryViewSelect,
      orderBy: [{ entryDate: "desc" }, { startTime: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize + 1,
    });

    return NextResponse.json({
      entries: rows.slice(0, query.pageSize).map(toEntryView),
      page: query.page,
      pageSize: query.pageSize,
      hasMore: rows.length > query.pageSize,
    });
  } catch (error) {
    return integrationErrorResponse(error, "list time entries");
  }
}

/**
 * The entry already saved with this key, so a retry after a lost response does not save it twice.
 * 409 when the key was used for another entry or for an operation prepared for confirmation.
 */
async function savedWithKey(caller: IntegrationCaller, idempotencyKey: string, payload: EntryPayload) {
  const op = await prisma.integrationOperation.findUnique({
    where: { tokenId_idempotencyKey: { tokenId: caller.tokenId, idempotencyKey } },
  });
  if (!op) return null;
  if (op.kind !== CREATE_ENTRY || op.status !== "confirmed" || !op.resultEntryId || !samePayload(op.payload as unknown as EntryPayload, payload)) {
    return NextResponse.json({ error: "idempotencyKey was already used for a different request" }, { status: 409 });
  }
  return NextResponse.json({ operationId: op.id, entry: await ownEntryView(caller, op.resultEntryId) });
}

export async function POST(request: NextRequest) {
  try {
    const caller = await authenticateWriter(request);
    const parsed = PrepareEntrySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(parsed.error);
    const payload = toEntryPayload(parsed.data);
    const { idempotencyKey } = parsed.data;

    const saved = await savedWithKey(caller, idempotencyKey, payload);
    if (saved) return saved;

    const violation = await checkEntryPayload(caller.accountId, caller.access, payload);
    if (violation) return NextResponse.json({ error: violation.error }, { status: violation.status });

    const now = new Date();
    let result;
    try {
      result = await prisma.$transaction(async (tx) => {
        const entry = await createManualEntry(
          tx,
          { accountId: caller.accountId, userId: caller.userId },
          { ...payload, description: payload.description ?? undefined },
        );
        // A confirmed operation keeps the idempotency key next to the entry it saved.
        const op = await tx.integrationOperation.create({
          data: {
            accountId: caller.accountId,
            userId: caller.userId,
            tokenId: caller.tokenId,
            kind: CREATE_ENTRY,
            idempotencyKey,
            payload: payload as unknown as Prisma.InputJsonObject,
            status: "confirmed",
            confirmedAt: now,
            expiresAt: now,
            resultEntryId: entry.id,
          },
        });
        return { entry, operationId: op.id };
      });
    } catch (error) {
      // A concurrent retry with the same key won; this transaction rolled back its entry.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const raced = await savedWithKey(caller, idempotencyKey, payload);
        if (raced) return raced;
      }
      throw error;
    }

    await auditIntegrationWrite(caller, {
      action: "create",
      entityId: result.entry.id,
      summary: summarizeTimeEntryAudit("create", result.entry),
      changesJson: { ...toTimeEntryAuditSnapshot(result.entry), operationId: result.operationId },
    });
    return NextResponse.json(
      { operationId: result.operationId, entry: await ownEntryView(caller, result.entry.id) },
      { status: 201 },
    );
  } catch (error) {
    return integrationErrorResponse(error, "save time entry");
  }
}
