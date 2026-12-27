import "server-only";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { username } from "better-auth/plugins";

type RateLimitStorage = NonNullable<
  NonNullable<BetterAuthOptions["rateLimit"]>["customStorage"]
>;

interface AuthEmail {
  to: string;
  url: string;
}

interface AuthDeps {
  baseURL: string | undefined;
  secret: string | undefined;
  prisma: Parameters<typeof prismaAdapter>[0];
  /** Omit to fall back to better-auth's in-memory store. */
  rateLimitStorage?: RateLimitStorage;
  sendResetPasswordEmail(email: AuthEmail): Promise<void>;
  sendVerificationEmail(email: AuthEmail): Promise<void>;
  sendChangeEmailVerification(email: AuthEmail): Promise<void>;
}

export function createAuth(deps: AuthDeps) {
  const verifyEmailUrl = (token: string) => `${deps.baseURL}/verify-email#token=${token}`;

  return betterAuth({
    disabledPaths: ["/verify-email"],
    // Rate limiting is on by default only in production; enable explicitly so it's
    // always active. The built-in default special rules already apply tight limits
    // to /sign-in, /sign-up, and /request-password-reset; the customRules below
    // override those with more deliberate per-endpoint windows.
    //
    // Storage: the injected store when given, otherwise the built-in in-memory
    // store (dev convenience — counters still reset on cold start).
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/reset-password": { window: 60, max: 5 },
      },
      ...(deps.rateLimitStorage && { customStorage: deps.rateLimitStorage }),
    },
    baseURL: deps.baseURL,
    secret: deps.secret,
    database: prismaAdapter(deps.prisma, { provider: "postgresql" }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, token }) => {
        await deps.sendResetPasswordEmail({
          to: user.email,
          url: `${deps.baseURL}/reset-password#token=${token}`,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, token }) => {
        await deps.sendVerificationEmail({
          to: user.email,
          url: verifyEmailUrl(token),
        });
      },
    },
    user: {
      changeEmail: {
        enabled: true,
        sendChangeEmailVerification: async ({ newEmail, token }: { newEmail: string; token: string }) => {
          await deps.sendChangeEmailVerification({ to: newEmail, url: verifyEmailUrl(token) });
        },
      },
      additionalFields: {
        dateOfBirth: {
          type: "date",
          required: true,
          input: true,
        },
      },
    },
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5,
      },
    },
    plugins: [username(), nextCookies()],
  });
}
