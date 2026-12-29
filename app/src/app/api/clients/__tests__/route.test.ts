import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { id: "user-1", role: "Member" },
  projectAccess: [] as Array<{ projectId: string }>,
}));

vi.mock("@/lib/auth/helpers", () => ({
  requireAuth: vi.fn(),
  requireManager: vi.fn(),
  getCurrentTenantId: vi.fn(async () => "acct"),
  getCurrentUser: vi.fn(async () => db.user),
  authErrorResponse: vi.fn(() => null),
}));

vi.mock("@/lib/db/prisma", () => {
  const client = (args: { include?: { projects: { where: { id?: { in: string[] } } } } }) => {
    const allowed = args.include?.projects.where.id?.in;
    const projects = [{ id: "p1", name: "Website" }, { id: "p2", name: "Mobile" }];
    return {
      id: "client-1",
      accountId: "acct",
      name: "Acme",
      email: "contact@example.com",
      phone: "555-0100",
      notes: "Prefers email",
      isArchived: false,
      projects: projects.filter((p) => !allowed || allowed.includes(p.id)),
    };
  };
  return {
    prisma: {
      userProjectAccess: { findMany: vi.fn(async () => db.projectAccess) },
      userTaskAccess: { findMany: vi.fn(async () => []) },
      client: {
        findMany: vi.fn(async (args) => [client(args)]),
        findFirst: vi.fn(async (args) => client(args)),
        update: vi.fn(async (args) => client(args)),
      },
    },
  };
});

import { GET as listClients } from "../route";
import { GET as getClient, PUT as updateClient } from "../[id]/route";

const params = { params: Promise.resolve({ id: "client-1" }) };
const contact = { email: "contact@example.com", phone: "555-0100", notes: "Prefers email" };

const reads: Array<[string, () => Promise<Record<string, unknown>>]> = [
  ["list", async () => (await (await listClients()).json())[0]],
  ["single client", async () => (await getClient({} as NextRequest, params)).json()],
];

describe.each(reads)("Client %s", (_name, read) => {
  beforeEach(() => {
    db.projectAccess = [];
  });

  it.each(["Member", "Viewer"])("leaves out email, phone and notes for %s", async (role) => {
    db.user = { id: "user-1", role };

    const client = await read();

    expect(client).toMatchObject({ id: "client-1", name: "Acme" });
    for (const field of Object.keys(contact)) expect(client).not.toHaveProperty(field);
  });

  it.each(["Owner", "Admin", "Manager"])("returns email, phone and notes to %s", async (role) => {
    db.user = { id: "user-1", role };

    expect(await read()).toMatchObject(contact);
  });

  it.each(["Member", "Viewer", "Manager"])("lists only accessible projects to a restricted %s", async (role) => {
    db.user = { id: "user-1", role };
    db.projectAccess = [{ projectId: "p1" }];

    expect((await read()).projects).toEqual([{ id: "p1", name: "Website" }]);
  });

  it("lists every project to a member without restrictions", async () => {
    db.user = { id: "user-1", role: "Member" };

    expect((await read()).projects).toHaveLength(2);
  });
});

describe("Updating a client", () => {
  it("lists only accessible projects to a restricted manager", async () => {
    db.user = { id: "user-1", role: "Manager" };
    db.projectAccess = [{ projectId: "p1" }];

    const response = await updateClient({ json: async () => ({ name: "Acme" }) } as NextRequest, params);

    expect(await response.json()).toMatchObject({ ...contact, projects: [{ id: "p1", name: "Website" }] });
  });
});
