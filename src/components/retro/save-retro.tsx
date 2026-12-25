"use client";

import Link from "next/link";
import { useAuth, useClerk } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";

/**
 * The facilitator's save box on the closing screen. Only the facilitator can
 * save a retro, and only into their own account. The room saves by itself once
 * they are signed in, so this shows how that went and offers an account when
 * they have none.
 */
export function SaveRetro({
  saved,
  saveFailed,
  onRetry,
  onLeaveToSignIn,
}: {
  readonly saved: boolean;
  readonly saveFailed: boolean;
  readonly onRetry: () => void;
  /** Google and similar sign-ins reload the page, so remember who was here. */
  readonly onLeaveToSignIn: () => void;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const { openSignIn, openSignUp } = useClerk();

  const open = (show: typeof openSignUp | typeof openSignIn) => {
    onLeaveToSignIn();
    const here = window.location.href;
    show({
      forceRedirectUrl: here,
      signInForceRedirectUrl: here,
      signUpForceRedirectUrl: here,
    });
  };

  if (saved && isSignedIn) {
    return (
      <p role="status" className="text-center text-sm font-bold">
        Saved to{" "}
        <Link href="/dashboard" className="underline underline-offset-4">
          your history
        </Link>
        .
      </p>
    );
  }
  if (!isLoaded || saved) return null;

  if (!isSignedIn) {
    return (
      <section
        aria-labelledby="save-retro"
        className="space-y-3 rounded-md border-2 border-border bg-card p-4 text-center shadow-hard-sm"
      >
        <div className="space-y-1">
          <h3 id="save-retro" className="text-sm font-bold">
            This retro isn&apos;t saved yet
          </h3>
          <p className="text-sm text-muted-foreground">
            Create a free account and it goes straight into your history.
          </p>
        </div>
        <Button onClick={() => open(openSignUp)} className="w-full">
          Create account and save
        </Button>
        <Button
          onClick={() => open(openSignIn)}
          variant="outline"
          className="w-full"
        >
          I have an account
        </Button>
      </section>
    );
  }

  if (saveFailed) {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-md border-2 border-destructive/50 bg-destructive/10 p-4 text-center"
      >
        <p className="text-sm font-bold text-destructive">
          This retro wasn&apos;t saved.
        </p>
        <Button onClick={onRetry} variant="outline" className="w-full">
          Try again
        </Button>
      </div>
    );
  }

  return (
    <p className="text-center text-sm text-muted-foreground">
      Saving to your history...
    </p>
  );
}
