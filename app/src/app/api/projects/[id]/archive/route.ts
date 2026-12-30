/**
 * Archive Project
 *
 * POST /api/projects/[id]/archive - Toggle archive status
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { toNumber } from "@/lib/db/decimal";
import { requireManager, getCurrentTenantId, getCurrentUser, authErrorResponse } from "@/lib/auth/helpers";
import { getMemberAccess, isProjectAccessible } from "@/lib/auth/access";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireManager();
    const accountId = await getCurrentTenantId();
    const currentUser = await getCurrentUser();
    const { id } = await params;

    // Check if project exists
    const existingProject = await prisma.project.findFirst({
      where: {
        id,
        accountId,
        isDeleted: false,
      },
    });

    const access = await getMemberAccess(currentUser.id, accountId, currentUser.role);

    if (!existingProject || !isProjectAccessible(access, existingProject.id)) {
      return NextResponse.json(
        { error: "Project not found" },
        { status: 404 }
      );
    }

    // Toggle archive status
    const newStatus = existingProject.status === "Archived" ? "Active" : "Archived";

    const project = await prisma.project.update({
      where: { id },
      data: {
        status: newStatus,
        updatedAt: new Date(),
      },
      include: {
        client: {
          select: {
            id: true,
            name: true,
          },
        },
        tasks: {
          where: {
            isDeleted: false,
            ...(access.taskIds !== null && { id: { in: access.taskIds } }),
          },
          select: {
            id: true,
            name: true,
            hourlyRate: true,
          },
        },
      },
    });

    return NextResponse.json({
      id: project.id,
      accountId: project.accountId,
      clientId: project.clientId,
      name: project.name,
      color: project.color,
      status: project.status,
      billingType: project.billingType,
      hourlyRate: project.hourlyRate === null ? null : toNumber(project.hourlyRate),
      budgetHours: project.budgetHours === null ? null : toNumber(project.budgetHours),
      isArchived: project.status === "Archived",
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      client: project.client,
      tasks: project.tasks.map((task) => ({
        ...task,
        hourlyRate: task.hourlyRate === null ? null : toNumber(task.hourlyRate),
      })),
    });
  } catch (error) {
    const authResponse = authErrorResponse(error);
    if (authResponse) return authResponse;

    console.error("Archive project error:", error);
    return NextResponse.json(
      { error: "Failed to archive project" },
      { status: 500 }
    );
  }
}
