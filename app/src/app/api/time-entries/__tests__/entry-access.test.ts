import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TASK_A = "aaaaaaaa-0000-4000-8000-000000000001";
const TASK_B = "aaaaaaaa-0000-4000-8000-000000000002";
const ENTRY_ID = "eeeeeeee-0000-4000-8000-000000000001";
const TAG_ID = "cccccccc-0000-4000-8000-000000000001";

const db = vi.hoisted(() => ({
  entry: {} as Record<string, unknown>,
  update: vi.fn(),
  updateManyAndReturn: vi.fn<(args: { where: Record<string, unknown> }) => Promise<unknown[]>>(async () => []),
  findMany: vi.fn<(args: { where: Record<string, unknown> }) => Promise<unknown[]>>(async () => []),
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(),
  requireTracker: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct"),
  getCurrentUser: vi.fn(async () => ({ id: "manager", role: "Manager" })),
  authErrorResponse: vi.fn(() => null),
}));
vi.mock("@/lib/audit/logger", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/db/prisma", () => {
  const prisma = {
    userProjectAccess: { findMany: vi.fn(async () => []) },
    userTaskAccess: { findMany: vi.fn(async () => [{ taskId: "aaaaaaaa-0000-4000-8000-000000000001" }]) },
    timeEntry: {
      findFirst: vi.fn(async () => db.entry),
      findMany: db.findMany,
      update: db.update,
      updateManyAndReturn: db.updateManyAndReturn,
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  return { prisma };
});

import { DELETE as deleteEntry, PUT as updateEntry } from "../[id]/route";
import { PATCH as adjustStart } from "../[id]/start-time/route";
import { POST as bulkDelete } from "../bulk-delete/route";
import { PUT as bulkTag } from "../bulk-tag/route";

const request = (body: unknown = {}) => ({ json: async () => body }) as NextRequest;
const params = { params: Promise.resolve({ id: ENTRY_ID }) };

const singleRoutes: Array<[string, () => Promise<Response>]> = [
  ["updating", () => updateEntry(request({ description: "Changed" }), params)],
  ["deleting", () => deleteEntry(request(), params)],
  ["adjusting the start of", () => adjustStart(request({ startTime: "2026-03-31T08:00:00.000Z" }), params)],
];

describe("Manager limited to one task", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.entry = {
      id: ENTRY_ID,
      userId: "member",
      projectId: "p1",
      taskId: TASK_A,
      description: null,
      entryDate: new Date("2026-03-31T00:00:00.000Z"),
      startTime: new Date("2026-03-31T09:00:00.000Z"),
      endTime: null,
      isBillable: false,
      isRunning: true,
      user: { id: "member" },
      tags: [],
    };
    db.update.mockImplementation(async () => db.entry);
  });

  describe.each(singleRoutes)("%s an entry", (_name, call) => {
    it.each(["member", "manager"])("gets 404 on another task when the owner is the %s", async (userId) => {
      Object.assign(db.entry, { userId, taskId: TASK_B });

      expect((await call()).status).toBe(404);
      expect(db.update).not.toHaveBeenCalled();
    });

    it("succeeds on their task", async () => {
      expect((await call()).status).toBe(200);
      expect(db.update).toHaveBeenCalledOnce();
    });
  });

  it("only reaches entries on their task in bulk", async () => {
    await bulkDelete(request({ ids: [ENTRY_ID] }));
    expect(db.updateManyAndReturn.mock.calls[0][0].where).toMatchObject({ accountId: "acct", taskId: { in: [TASK_A] } });

    expect((await bulkTag(request({ entryIds: [ENTRY_ID], tagIds: [TAG_ID] }))).status).toBe(404);
    expect(db.findMany.mock.calls[0][0].where).toMatchObject({ accountId: "acct", taskId: { in: [TASK_A] } });
  });
});

describe("Bulk tag", () => {
  const ids = (count: number, id: string) => Array(count).fill(id);

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["entries", { entryIds: ids(1001, ENTRY_ID), tagIds: [TAG_ID] }],
    ["tags", { entryIds: [ENTRY_ID], tagIds: ids(1001, TAG_ID) }],
  ])("refuses more than 1,000 %s", async (_kind, body) => {
    expect((await bulkTag(request(body))).status).toBe(400);
    expect(db.findMany).not.toHaveBeenCalled();
  });

  it("takes 1,000 entries", async () => {
    db.findMany.mockResolvedValue([]);

    // 404 comes from the lookup, so the body was accepted
    expect((await bulkTag(request({ entryIds: ids(1000, ENTRY_ID), tagIds: [TAG_ID] }))).status).toBe(404);
    expect(db.findMany).toHaveBeenCalledOnce();
  });
});
