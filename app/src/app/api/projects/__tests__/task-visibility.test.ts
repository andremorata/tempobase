import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Query = { where: { id?: string | { in: string[] } }; include?: { tasks: { where: { id?: { in: string[] } } } } };

const db = vi.hoisted(() => ({
  user: { id: "user-1", role: "Member", canViewAmounts: true },
  projectAccess: [] as Array<{ projectId: string }>,
  taskAccess: [] as Array<{ taskId: string }>,
  projects: [] as Array<{ id: string; tasks: Array<{ id: string }> }>,
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(),
  requireManager: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct"),
  getCurrentUser: vi.fn(async () => db.user),
  authErrorResponse: vi.fn(() => null),
}));
vi.mock("@/lib/db/prisma", () => {
  const find = ({ where, include }: Query) => {
    const matches = (filter: Query["where"]["id"], id: string) =>
      filter === undefined || (typeof filter === "string" ? filter === id : filter.in.includes(id));
    return db.projects
      .filter((project) => matches(where.id, project.id))
      .map((project) => ({ ...project, tasks: project.tasks.filter((task) => matches(include?.tasks.where.id, task.id)) }));
  };
  return {
    prisma: {
      project: {
        findMany: vi.fn(async (query: Query) => find(query)),
        findFirst: vi.fn(async (query: Query) => find(query)[0] ?? null),
        update: vi.fn(async (query: Query) => find(query)[0]),
      },
      userProjectAccess: { findMany: vi.fn(async () => db.projectAccess) },
      userTaskAccess: { findMany: vi.fn(async () => db.taskAccess) },
    },
  };
});

import { GET as listProjects } from "../route";
import { GET as getProject, PUT as updateProject } from "../[id]/route";
import { POST as archiveProject } from "../[id]/archive/route";

const request = () => ({ json: async () => ({ name: "Renamed" }) }) as NextRequest;
const params = () => ({ params: Promise.resolve({ id: "p1" }) });

const reads: Array<[string, () => Promise<Response>]> = [
  ["the project list", () => listProjects()],
  ["the project details", () => getProject(request(), params())],
];
const writes: Array<[string, () => Promise<Response>]> = [
  ["the update response", () => updateProject(request(), params())],
  ["the archive response", () => archiveProject(request(), params())],
];

async function projectFrom(call: () => Promise<Response>) {
  const response = await call();
  expect(response.status).toBe(200);
  const body = await response.json();
  return Array.isArray(body) ? body.find((project) => project.id === "p1") : body;
}

const design = { id: "t1", name: "Design", hourlyRate: 90 };
const build = { id: "t2", name: "Build", hourlyRate: 150 };

const withRoles = (routes: typeof reads, roles: string[]) =>
  roles.flatMap((role) => routes.map(([name, call]) => [role, name, call] as const));
const limitedRoles = [...withRoles(reads, ["Manager", "Member", "Viewer"]), ...withRoles(writes, ["Manager"])];
const fullRoles = withRoles([...reads, ...writes], ["Owner", "Admin"]);

describe("Tasks inside project responses", () => {
  beforeEach(() => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    db.projectAccess = [];
    db.taskAccess = [];
    db.projects = ["p1", "p2"].map((id) => ({
      id,
      status: "Active",
      hourlyRate: decimal(120),
      budgetHours: decimal(40),
      tasks: id === "p1" ? [design, build].map((task) => ({ ...task, hourlyRate: decimal(task.hourlyRate) })) : [],
    }));
  });

  it.each(limitedRoles)("shows %s with limited tasks only those in %s", async (role, _name, call) => {
    db.user = { id: "user-1", role, canViewAmounts: true };
    db.taskAccess = [{ taskId: "t1" }];

    expect(await projectFrom(call)).toMatchObject({ hourlyRate: 120, budgetHours: 40, tasks: [design] });
  });

  it.each(limitedRoles)("shows %s without task limits every task in %s", async (role, _name, call) => {
    db.user = { id: "user-1", role, canViewAmounts: true };

    expect((await projectFrom(call)).tasks).toEqual([design, build]);
  });

  it.each(fullRoles)("shows %s every task in %s, whatever access rows exist", async (role, _name, call) => {
    db.user = { id: "user-1", role, canViewAmounts: true };
    db.projectAccess = [{ projectId: "p2" }];
    db.taskAccess = [{ taskId: "t1" }];

    expect((await projectFrom(call)).tasks).toEqual([design, build]);
  });

  it.each(withRoles(reads, ["Member", "Viewer"]))("hides rates from %s without amounts permission in %s", async (role, _name, call) => {
    db.user = { id: "user-1", role, canViewAmounts: false };
    db.taskAccess = [{ taskId: "t1" }];

    expect(await projectFrom(call)).toMatchObject({ hourlyRate: null, tasks: [{ ...design, hourlyRate: null }] });
  });

  it.each(["Manager", "Member", "Viewer"])("lists only the allowed projects for %s", async (role) => {
    db.user = { id: "user-1", role, canViewAmounts: true };
    db.projectAccess = [{ projectId: "p2" }];

    const projects = (await (await listProjects()).json()) as Array<{ id: string }>;
    expect(projects.map((project) => project.id)).toEqual(["p2"]);
    expect((await getProject(request(), params())).status).toBe(404);
  });
});
