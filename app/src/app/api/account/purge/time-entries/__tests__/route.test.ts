import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateMany = vi.hoisted(() => vi.fn());
const createAuditLog = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/helpers", () => ({
  requireOwnerOrAdmin: vi.fn(async () => ({
    user: { id: "owner", email: "owner@example.com", name: "Owner Example", role: "Owner" },
  })),
  getCurrentTenantId: vi.fn(async () => "acct"),
  authErrorResponse: vi.fn(() => null),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { timeEntry: { updateMany } } }));
vi.mock("@/lib/audit/logger", () => ({ createAuditLog }));

import { POST } from "../route";

const purge = () => POST({ json: async () => ({ from: "2026-01-01", to: "2026-01-31" }) } as NextRequest);

describe("POST /api/account/purge/time-entries", () => {
  beforeEach(() => vi.clearAllMocks());

  it("records the period and the number of entries in the audit log", async () => {
    updateMany.mockResolvedValue({ count: 3 });

    expect((await purge()).status).toBe(200);
    expect(createAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accountId: "acct",
        actorUserId: "owner",
        action: "delete",
        entityType: "TimeEntry",
        summary: "Purged 3 time entries",
        changesJson: { count: 3, from: "2026-01-01", to: "2026-01-31" },
      }),
    );
  });

  it("records nothing when no entry matches", async () => {
    updateMany.mockResolvedValue({ count: 0 });

    expect((await purge()).status).toBe(200);
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});
