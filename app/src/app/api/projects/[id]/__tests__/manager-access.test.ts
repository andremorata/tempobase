import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const project = { id: "p1", name: "Website", status: "Active", hourlyRate: null, budgetHours: null, client: null, tasks: [] };
  const task = { id: "t1", projectId: "p1", name: "Design", hourlyRate: null };
  return {
    projectAccess: [] as Array<{ projectId: string }>,
    taskAccess: [] as Array<{ taskId: string }>,
    project: {
      findFirst: vi.fn(async () => project),
      create: vi.fn<(args: { data: Record<string, unknown> }) => Promise<unknown>>(async () => project),
      update: vi.fn(async () => project),
    },
    projectTask: {
      findFirst: vi.fn(async () => task),
      create: vi.fn<(args: { data: Record<string, unknown> }) => Promise<unknown>>(async () => task),
      update: vi.fn(async () => task),
    },
  };
});

vi.mock("@/lib/auth/helpers", () => ({
  requireManager: vi.fn(),
  requireAuth: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct"),
  getCurrentUser: vi.fn(async () => ({ id: "manager", role: "Manager" })),
  authErrorResponse: vi.fn(() => null),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    project: db.project,
    projectTask: db.projectTask,
    userProjectAccess: { findMany: vi.fn(async () => db.projectAccess) },
    userTaskAccess: { findMany: vi.fn(async () => db.taskAccess) },
  },
}));

import { DELETE as deleteProject, PUT as updateProject } from "../route";
import { POST as createProject } from "../../route";
import { POST as archiveProject } from "../archive/route";
import { POST as createTask } from "../tasks/route";
import { DELETE as deleteTask, PUT as updateTask } from "../tasks/[taskId]/route";

const request = () => ({ json: async () => ({ name: "Renamed" }) }) as NextRequest;
const project = { params: Promise.resolve({ id: "p1" }) };
const task = { params: Promise.resolve({ id: "p1", taskId: "t1" }) };

const taskRoutes: Array<[string, () => Promise<Response>]> = [
  ["updating a task", () => updateTask(request(), task)],
  ["deleting a task", () => deleteTask(request(), task)],
];
const routes: Array<[string, () => Promise<Response>]> = [
  ["updating a project", () => updateProject(request(), project)],
  ["deleting a project", () => deleteProject(request(), project)],
  ["archiving a project", () => archiveProject(request(), project)],
  ["creating a task", () => createTask(request(), project)],
  ...taskRoutes,
];

function writes() {
  return [db.project.update, db.projectTask.create, db.projectTask.update].reduce((total, fn) => total + fn.mock.calls.length, 0);
}

describe("Manager with limited access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each(routes)("gets 404 when %s outside their projects", async (_name, call) => {
    db.projectAccess = [{ projectId: "other" }];

    expect((await call()).status).toBe(404);
    expect(writes()).toBe(0);
  });

  it.each(taskRoutes)("gets 404 when %s outside their tasks", async (_name, call) => {
    db.taskAccess = [{ taskId: "other" }];

    expect((await call()).status).toBe(404);
    expect(writes()).toBe(0);
  });

  it.each(routes)("succeeds when %s inside their access", async (_name, call) => {
    db.projectAccess = [{ projectId: "p1" }];
    db.taskAccess = [{ taskId: "t1" }];

    expect((await call()).ok).toBe(true);
    expect(writes()).toBe(1);
  });
});

describe("Access to what a Manager creates", () => {
  const own = { create: { userId: "manager", accountId: "acct" } };

  beforeEach(() => {
    vi.clearAllMocks();
    db.projectAccess = [];
    db.taskAccess = [];
  });

  it.each([
    ["no limits", [], [], undefined, undefined],
    ["limited projects", [{ projectId: "p1" }], [], own, undefined],
    ["limited tasks", [], [{ taskId: "t1" }], undefined, own],
  ])("follows the kind of limit for a manager with %s", async (_name, projectAccess, taskAccess, onProject, onTask) => {
    Object.assign(db, { projectAccess, taskAccess });

    expect((await createProject(request())).status).toBe(201);
    expect((await createTask(request(), project)).status).toBe(201);
    expect(db.project.create.mock.calls[0][0].data.userAccess).toEqual(onProject);
    expect(db.projectTask.create.mock.calls[0][0].data.userAccess).toEqual(onTask);
  });
});
