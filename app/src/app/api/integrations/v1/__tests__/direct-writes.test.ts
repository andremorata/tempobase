import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import("./fake-db").createFakeDb>,
}));

vi.mock("@/lib/db/prisma", () => ({
  get prisma() {
    return state.db.prisma;
  },
}));
vi.mock("@/lib/auth/config", () => ({ auth: vi.fn(async () => null) }));

import { createFakeDb, ids } from "./fake-db";
import { POST as saveEntry } from "../time-entries/route";
import { DELETE as deleteEntry, PATCH as correctEntry } from "../time-entries/[id]/route";

const NOW = new Date("2026-11-22T12:00:00.000Z");
const entryId = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Fixture entries: 1 is the admin's "Review PR #42", 5 a running timer of the admin, 6 memberA's, 7 memberA2's, 8 memberTaskA's, 9 ownerB's.
const ADMIN_ENTRY = entryId(1);
const ADMIN_TIMER = entryId(5);
const MEMBER_ENTRY = entryId(6);
const MEMBER2_ENTRY = entryId(7);
const TASK_MEMBER_ENTRY = entryId(8);
const OWNER_B_ENTRY = entryId(9);

const ENTRY = {
  idempotencyKey: "save-1",
  startTime: "2026-11-20T12:00:00.000Z",
  endTime: "2026-11-20T13:30:00.000Z",
  description: "Review PR #42",
  projectId: ids.projectA1,
  taskId: ids.taskA1,
  isBillable: true,
};

async function send(
  handler: (r: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>,
  method: string,
  token: string,
  opts: { id?: string; body?: unknown } = {},
) {
  const request = new NextRequest(`http://localhost/api/integrations/v1/time-entries/${opts.id ?? ""}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(request, { params: Promise.resolve({ id: opts.id ?? "" }) });
  return { status: res.status, body: await res.json() };
}

const save = (token: string, body: Record<string, unknown> = {}) => send(saveEntry, "POST", token, { body: { ...ENTRY, ...body } });
const correct = (token: string, id: string, body: Record<string, unknown>) => send(correctEntry, "PATCH", token, { id, body });
const remove = (token: string, id: string) => send(deleteEntry, "DELETE", token, { id });
const row = (id: string) => state.db.timeEntries.find((e) => e.id === id)!;

describe("direct writes (write scope)", () => {
  let tokens: Record<"admin" | "member" | "member2" | "viewer" | "ownerB" | "prepareOnly", string>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    state.db = createFakeDb(NOW);
    const write = { scopes: ["read", "write"] };
    tokens = {
      admin: state.db.addToken(ids.adminA, write),
      member: state.db.addToken(ids.memberA, write),
      member2: state.db.addToken(ids.memberA2, write),
      viewer: state.db.addToken(ids.viewerA, write),
      ownerB: state.db.addToken(ids.ownerB, write),
      prepareOnly: state.db.addToken(ids.adminA, { scopes: ["read", "create", "correct"] }),
    };
  });

  describe("save", () => {
    it("saves the entry at once and returns it with names", async () => {
      const entries = state.db.timeEntries.length;
      const { status, body } = await save(tokens.member);

      expect(status).toBe(201);
      expect(body.entry).toMatchObject({
        startTime: ENTRY.startTime,
        endTime: ENTRY.endTime,
        durationHours: 1.5,
        description: "Review PR #42",
        isBillable: true,
        deleted: false,
        project: { id: ids.projectA1, name: "Alpha" },
        task: { id: ids.taskA1, name: "Code review" },
      });
      expect(state.db.timeEntries).toHaveLength(entries + 1);
      expect(row(body.entry.id)).toMatchObject({ userId: ids.memberA, accountId: ids.acctA, isDeleted: false });
      expect(state.db.operations).toEqual([
        expect.objectContaining({ id: body.operationId, kind: "create_entry", status: "confirmed", resultEntryId: body.entry.id }),
      ]);
      expect(state.db.auditLogs).toHaveLength(1);
      expect(state.db.auditLogs[0]).toMatchObject({ action: "create", entityId: body.entry.id, actorUserId: ids.memberA });
      expect(JSON.parse(state.db.auditLogs[0]!.changesJson as string)).toMatchObject({
        integrationTokenName: "Raycast",
        operationId: body.operationId,
      });
    });

    it("returns the saved entry for a retry with the same key, without a second entry", async () => {
      const first = await save(tokens.member);
      const retry = await save(tokens.member, { description: " Review PR #42  " });

      expect(retry.status).toBe(200);
      expect(retry.body.entry.id).toBe(first.body.entry.id);
      expect(state.db.timeEntries.filter((e) => e.userId === ids.memberA)).toHaveLength(2);
    });

    it("rolls back the entry when a concurrent retry saved the same key first", async () => {
      const first = await save(tokens.member);
      vi.spyOn(state.db.prisma.integrationOperation, "findUnique").mockResolvedValueOnce(null);

      const raced = await save(tokens.member);

      expect(raced.status).toBe(200);
      expect(raced.body.entry.id).toBe(first.body.entry.id);
      expect(state.db.timeEntries.filter((e) => e.userId === ids.memberA)).toHaveLength(2);
    });

    it("refuses the same key for a different entry", async () => {
      await save(tokens.member);
      expect((await save(tokens.member, { endTime: "2026-11-20T14:00:00.000Z" })).status).toBe(409);
    });

    it.each([
      ["end before start", "member", { endTime: "2026-11-20T11:00:00.000Z" }, 400],
      ["more than 24 hours", "member", { endTime: "2026-11-21T13:00:00.000Z" }, 400],
      ["a missing start time", "member", { startTime: undefined }, 400],
      ["an inactive project", "admin", { projectId: ids.projectA2, taskId: ids.taskA2 }, 409],
      ["a project in another account", "member", { projectId: ids.projectB, taskId: null }, 404],
      ["a project outside the member's access", "member", { projectId: ids.projectA2, taskId: null }, 404],
      ["a task of another project", "admin", { taskId: ids.taskA2 }, 404],
    ] as const)("rejects %s and saves nothing", async (_label, who, body, expected) => {
      const entries = state.db.timeEntries.length;
      expect((await save(tokens[who], body)).status).toBe(expected);
      expect(state.db.timeEntries).toHaveLength(entries);
      expect(state.db.operations).toHaveLength(0);
    });

    it("requires the write scope and a role that tracks time", async () => {
      expect((await save(tokens.prepareOnly)).status).toBe(403);
      expect((await save(tokens.viewer, { projectId: null, taskId: null })).status).toBe(403);
      expect(state.db.operations).toHaveLength(0);
    });
  });

  describe("correct and undo", () => {
    it("changes only the requested fields and returns the values before", async () => {
      const { status, body } = await correct(tokens.admin, ADMIN_ENTRY, {
        endTime: "2026-11-20T11:00:00.000Z",
        description: "Review PR #43",
      });

      expect(status).toBe(200);
      expect(body.changedFields).toEqual(["endTime", "description"]);
      expect(body.before).toMatchObject({ endTime: "2026-11-20T10:00:00.000Z", description: "Review PR #42" });
      expect(body.entry).toMatchObject({ id: ADMIN_ENTRY, description: "Review PR #43", durationHours: 2, isBillable: true });
      expect(row(ADMIN_ENTRY)).toMatchObject({ projectId: ids.projectA1, taskId: ids.taskA1, durationDecimal: 2 });
      expect(state.db.auditLogs).toEqual([expect.objectContaining({ action: "update", entityId: ADMIN_ENTRY })]);
    });

    it("returns the entry without writing when it already has the values, as on a retry", async () => {
      await correct(tokens.admin, ADMIN_ENTRY, { description: "Review PR #43" });
      const retry = await correct(tokens.admin, ADMIN_ENTRY, { description: "Review PR #43" });

      expect(retry.status).toBe(200);
      expect(retry.body.changedFields).toEqual([]);
      expect(state.db.auditLogs).toHaveLength(1);
    });

    it("undoes a correction with the before values", async () => {
      const { body } = await correct(tokens.admin, ADMIN_ENTRY, { endTime: "2026-11-20T11:00:00.000Z", isBillable: false });
      await correct(tokens.admin, ADMIN_ENTRY, { endTime: body.before.endTime, isBillable: body.before.isBillable });

      expect(row(ADMIN_ENTRY)).toMatchObject({ endTime: new Date("2026-11-20T10:00:00.000Z"), isBillable: true, durationDecimal: 1 });
    });

    it("undoes a save by deleting the entry, and a repeated delete writes nothing", async () => {
      const { body: saved } = await save(tokens.member);

      const first = await remove(tokens.member, saved.entry.id);
      const retry = await remove(tokens.member, saved.entry.id);

      expect(first).toMatchObject({ status: 200, body: { entry: { id: saved.entry.id, deleted: true } } });
      expect(retry).toMatchObject({ status: 200, body: { entry: { deleted: true } } });
      expect(row(saved.entry.id).isDeleted).toBe(true);
      expect(state.db.auditLogs.map((log) => log.action)).toEqual(["create", "delete"]);
    });

    it("applies the correction rules", async () => {
      expect((await correct(tokens.admin, ADMIN_ENTRY, { endTime: "2026-11-20T08:00:00.000Z" })).status).toBe(400);
      expect((await correct(tokens.admin, ADMIN_ENTRY, { projectId: ids.projectB })).status).toBe(404);
      expect((await correct(tokens.admin, ADMIN_TIMER, { description: "x" })).status).toBe(409);
      expect((await correct(tokens.admin, ADMIN_ENTRY, {})).status).toBe(400);
      expect(row(ADMIN_ENTRY)).toMatchObject({ description: "Review PR #42", endTime: new Date("2026-11-20T10:00:00.000Z") });
    });

    it("requires the write scope", async () => {
      expect((await correct(tokens.prepareOnly, ADMIN_ENTRY, { description: "x" })).status).toBe(403);
      expect((await remove(tokens.prepareOnly, ADMIN_ENTRY)).status).toBe(403);
      expect(row(ADMIN_ENTRY)).toMatchObject({ description: "Review PR #42", isDeleted: false });
    });
  });

  describe("another user's entry", () => {
    it.each([
      ["a member, for a colleague's entry", "member2", MEMBER_ENTRY],
      ["an Admin, for a member's entry", "admin", MEMBER2_ENTRY],
      ["another account", "ownerB", ADMIN_ENTRY],
      ["a member, for another account's entry", "member", OWNER_B_ENTRY],
    ] as const)("is not found for %s", async (_label, who, id) => {
      const before = { ...row(id) };

      expect((await correct(tokens[who], id, { description: "hijacked" })).status).toBe(404);
      expect((await remove(tokens[who], id)).status).toBe(404);
      expect(row(id)).toEqual(before);
      expect(state.db.auditLogs).toHaveLength(0);
    });
  });

  it("does not find the owner's entry on a task outside their access", async () => {
    const token = state.db.addToken(ids.memberTaskA, { scopes: ["read", "write"] });
    row(TASK_MEMBER_ENTRY).taskId = ids.taskA2;

    expect((await correct(token, TASK_MEMBER_ENTRY, { description: "Changed" })).status).toBe(404);
    expect((await remove(token, TASK_MEMBER_ENTRY)).status).toBe(404);
    expect(row(TASK_MEMBER_ENTRY)).toMatchObject({ description: null, isDeleted: false });

    row(TASK_MEMBER_ENTRY).taskId = ids.taskA1;
    expect((await correct(token, TASK_MEMBER_ENTRY, { description: "Changed" })).status).toBe(200);
    expect((await remove(token, TASK_MEMBER_ENTRY)).status).toBe(200);
  });
});
