import "server-only";
import { createAuth } from "@maindeck/client-better-auth/server";
import { betterAuthRateLimitStorage } from "@maindeck/client-redis/better-auth-storage";
import { isUpstashConfigured } from "@maindeck/client-redis/client";
import { sendEmail } from "@maindeck/client-resend/mailer";
import { prisma } from "@maindeck/db";
import { getEnv } from "@maindeck/utils/env";

const env = getEnv();

// Production env always has Upstash via the Vercel integration
// (UPSTASH_KV_REST_API_*); without it rate limits are kept in memory.
export const auth = createAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  prisma,
  ...(isUpstashConfigured() && { rateLimitStorage: betterAuthRateLimitStorage }),
  sendResetPasswordEmail: ({ to, url }) =>
    sendEmail({
      to,
      subject: "Reset your Maindeck password",
      text: `Reset your Maindeck password by clicking the link below:\n\n${url}\n\nThis link expires in 1 hour. If you didn't request a password reset, you can ignore this email.`,
    }),
  sendVerificationEmail: ({ to, url }) =>
    sendEmail({
      to,
      subject: "Verify your email for Maindeck",
      text: `Confirm your email to finish creating your Maindeck account:\n\n${url}\n\nThis link expires in 1 hour.`,
    }),
  sendChangeEmailVerification: ({ to, url }) =>
    sendEmail({
      to,
      subject: "Confirm your new Maindeck email address",
      text: `Confirm your new email address for Maindeck by clicking the link below:\n\n${url}\n\nThis link expires in 1 hour. If you didn't request an email change, you can ignore this email.`,
    }),
});
