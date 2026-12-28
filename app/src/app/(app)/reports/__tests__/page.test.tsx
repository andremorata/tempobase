import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import ReportsPage from "../page";

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

function saveShareWith(status: number, body: Record<string, string>) {
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") return json(body, status);
    if (url.includes("/reports/summary")) return json({ groups: [], totalHours: 0, billableHours: 0, totalBilledAmount: 0, totalEntries: 0 });
    if (url.includes("/reports/detailed")) return json({ entries: [], totalHours: 0, billableHours: 0, totalBilledAmount: 0, totalEntries: 0 });
    if (url.includes("/reports/weekly")) return json({ weeks: [], grandTotal: 0 });
    if (url.includes("/users/me")) return json({ canViewAmounts: true });
    return json([]);
  }));

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReportsPage />
    </QueryClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Shared reports" }));
  fireEvent.click(screen.getByRole("button", { name: "Share current" }));
  fireEvent.change(screen.getByPlaceholderText("Shared report name…"), { target: { value: "Client report" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

describe("ReportsPage shared report names", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("asks for another name when the report belongs to someone else", async () => {
    const error = "A shared report with this name belongs to someone else. Choose another name.";
    saveShareWith(403, { error, code: "NAME_TAKEN" });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not create shared report.", { description: error })
    );
    expect(screen.queryByText("Overwrite shared report?")).not.toBeInTheDocument();
  });

  it("offers to overwrite when the user can replace the report", async () => {
    saveShareWith(409, { error: "A shared report with this name already exists", code: "DUPLICATE_NAME" });

    expect(await screen.findByText("Overwrite shared report?")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
