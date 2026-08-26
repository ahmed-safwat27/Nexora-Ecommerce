"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // In a real deployment this would report to an error-tracking service.
    console.error(error);
  }, [error]);

  return (
    <div className="flex-center min-h-[60vh] flex-col gap-4 text-center">
      <h1 className="h2-bold">Something went wrong</h1>
      <p className="max-w-md text-muted-foreground">
        We ran into an unexpected error while loading this page. Please try again.
      </p>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
