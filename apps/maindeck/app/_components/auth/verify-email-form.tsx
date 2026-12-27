"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "@/app/_components/link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { FormError } from "@/components/ui/form-error";
import { verifyEmail } from "@/app/_actions/auth";
import type { ActionResult } from "@/app/_actions/auth";
import { useHashToken } from "@/app/_components/auth/use-hash-token";
import { VerifyEmailSuccess } from "@/app/_components/auth/verify-email-success";

type VerifyEmailState = ActionResult | null;

async function verifyEmailAction(
  _prev: VerifyEmailState,
  formData: FormData,
): Promise<VerifyEmailState> {
  return verifyEmail(formData);
}

export function VerifyEmail() {
  const token = useHashToken();

  if (token === undefined) {
    return (
      <div
        className="w-full max-w-sm h-[196px] rounded-xl bg-muted animate-pulse"
        aria-hidden
      />
    );
  }

  if (!token) {
    return (
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">Invalid verification link</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pb-6">
          <p className="text-sm text-muted-foreground">
            This verification link is missing or invalid. Sign in to get a new one.
          </p>
          <Link href="/sign-in" className="text-sm underline underline-offset-4">
            Go to sign in
          </Link>
        </CardContent>
      </Card>
    );
  }

  return <VerifyEmailForm key={token} token={token} />;
}

function VerifyEmailForm({ token }: { token: string }) {
  const [state, formAction, isPending] = useActionState<VerifyEmailState, FormData>(
    verifyEmailAction,
    null,
  );

  const router = useRouter();
  const verified = state !== null && "ok" in state;

  useEffect(() => {
    if (verified) router.refresh();
  }, [verified, router]);

  if (verified) return <VerifyEmailSuccess />;

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle className="text-xl">Confirm your email</CardTitle>
      </CardHeader>
      <form action={formAction}>
        <input type="hidden" name="token" value={token} />
        <CardContent className="flex flex-col gap-3 pb-4">
          {state && "error" in state && <FormError>{state.error}</FormError>}
          <p className="text-sm text-muted-foreground">
            Confirm that this email address belongs to you to finish setting it up.
          </p>
        </CardContent>
        <CardFooter>
          <Button type="submit" className="h-11 w-full" disabled={isPending}>
            {isPending ? "Confirming…" : "Confirm email"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
