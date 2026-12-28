import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const useAuditLogs = vi.hoisted(() => vi.fn<(query: { action?: string }) => unknown>(() => ({ data: undefined, isLoading: false })));

vi.mock("@/lib/api/hooks/audit", () => ({ useAuditLogs }));
vi.mock("@/lib/api/hooks/account", () => ({
  useAccount: () => ({ data: undefined }),
  useCurrentUserProfile: () => ({ data: undefined }),
}));

import AuditPage from "../page";

it.each([
  ["Created", "create"],
  ["Updated", "update"],
  ["Deleted", "delete"],
])("filters %s with the stored action %s", async (label, action) => {
  const user = userEvent.setup();
  render(<AuditPage />);
  expect(useAuditLogs.mock.lastCall?.[0].action).toBeUndefined();

  await user.click(screen.getByRole("combobox", { name: "Action filter" }));
  await user.click(await screen.findByRole("option", { name: label }));

  await waitFor(() => expect(useAuditLogs.mock.lastCall?.[0].action).toBe(action));
});
