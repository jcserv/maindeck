"use server";

import { requireSession } from "@maindeck/lib/auth/session";
import { withActionLogging } from "@maindeck/utils/telemetry";
import { userFollowersTag, userFollowingTag, invalidateTags } from "@maindeck/lib/deck/cache-tags";
import {
  followUser as followTargetUser,
  unfollowUser as unfollowTargetUser,
} from "@maindeck/lib/user/service";

export const followUser = withActionLogging(
  "user.follow",
  async (targetUserId: string): Promise<void> => {
    const session = await requireSession();

    await followTargetUser(session.userId, targetUserId);

    invalidateTags([
      userFollowersTag(targetUserId),
      userFollowingTag(session.userId),
    ]);
  },
);

export const unfollowUser = withActionLogging(
  "user.unfollow",
  async (targetUserId: string): Promise<void> => {
    const session = await requireSession();

    await unfollowTargetUser(session.userId, targetUserId);

    invalidateTags([
      userFollowersTag(targetUserId),
      userFollowingTag(session.userId),
    ]);
  },
);
