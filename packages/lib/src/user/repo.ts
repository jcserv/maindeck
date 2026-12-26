import "server-only";
import { prisma } from "@maindeck/db";
import type { Prisma } from "@maindeck/db/generated/prisma/client";
import type { DbClient } from "@maindeck/lib/db/repo";

export function findUserId(userId: string, db: DbClient = prisma) {
  return db.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
}

export function updateUser(
  userId: string,
  data: Prisma.UserUpdateInput,
  db: DbClient = prisma,
) {
  return db.user.update({ where: { id: userId }, data });
}

export function deleteUser(userId: string, db: DbClient = prisma) {
  return db.user.delete({ where: { id: userId } });
}

export function findFollow(
  followerId: string,
  followingId: string,
  db: DbClient = prisma,
) {
  return db.follow.findUnique({
    where: {
      followerId_followingId: {
        followerId,
        followingId,
      },
    },
    select: { followerId: true },
  });
}

export function upsertFollow(
  followerId: string,
  followingId: string,
  db: DbClient = prisma,
) {
  return db.follow.upsert({
    where: {
      followerId_followingId: {
        followerId,
        followingId,
      },
    },
    create: { followerId, followingId },
    update: {},
  });
}

export function deleteFollow(
  followerId: string,
  followingId: string,
  db: DbClient = prisma,
) {
  return db.follow.deleteMany({ where: { followerId, followingId } });
}
