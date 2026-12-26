import "server-only";
import { deleteFollow, findUserId, upsertFollow } from "./repo";

export async function followUser(
  userId: string,
  targetUserId: string,
): Promise<void> {
  if (userId === targetUserId) {
    throw new Error("Cannot follow yourself");
  }

  const target = await findUserId(targetUserId);

  if (!target) {
    throw new Error("User not found");
  }

  await upsertFollow(userId, targetUserId);
}

export async function unfollowUser(
  userId: string,
  targetUserId: string,
): Promise<void> {
  if (userId === targetUserId) {
    throw new Error("Cannot unfollow yourself");
  }

  await deleteFollow(userId, targetUserId);
}
