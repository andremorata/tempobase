import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ role: "Member" }));

vi.mock("@/contexts/auth-context", () => ({ useAuth: () => ({ user: { id: "user-1", role: auth.role } }) }));
vi.mock("@/lib/api/hooks/clients", () => {
  const mutation = () => ({ mutate: vi.fn(), isPending: false });
  return {
    useClients: () => ({
      data: [{ id: "client-1", accountId: "acct", name: "Acme", isArchived: false, createdAt: "2026-01-01T00:00:00Z" }],
      isLoading: false,
    }),
    useCreateClient: mutation,
    useUpdateClient: mutation,
    useDeleteClient: mutation,
  };
});

import ClientsPage from "../page";

describe("ClientsPage", () => {
  it.each([
    ["Member", 0],
    ["Viewer", 0],
    ["Manager", 1],
  ])("shows the contact columns to %s %i time(s)", (role, count) => {
    auth.role = role;
    render(<ClientsPage />);

    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.queryAllByText("Email")).toHaveLength(count);
    expect(screen.queryAllByText("Phone")).toHaveLength(count);
  });
});
