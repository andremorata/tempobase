import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";

/**
 * True when userId is the only active Owner of the account. Call it in the transaction that
 * removes or demotes the user: the account row stays locked until commit, so concurrent
 * requests run one after the other and the second one sees the result of the first.
 */
export async function isLastActiveOwner(
  tx: Prisma.TransactionClient,
  accountId: string,
  userId: string,
): Promise<boolean> {
  await lockAccount(tx, accountId);

  const owners = await tx.user.findMany({
    where: { accountId, role: "Owner", isActive: true, isDeleted: false },
    select: { id: true },
    take: 2,
  });
  return owners.length === 1 && owners[0].id === userId;
}

export async function lockAccount(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  // NO KEY UPDATE does not block inserts that reference the account.
  await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR NO KEY UPDATE`;
}

export function lastOwnerResponse() {
  return NextResponse.json(
    {
      error: "This is the only active Owner of the workspace. Make another member an Owner first.",
      code: "LAST_OWNER",
    },
    { status: 409 },
  );
}
