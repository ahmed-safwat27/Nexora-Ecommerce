"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/components/shared/locale-provider";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useT();

  useEffect(() => {
    // In a real deployment this would report to an error-tracking service.
    console.error(error);
  }, [error]);

  return (
    <div className="flex-center min-h-[60vh] flex-col gap-4 text-center">
      <h1 className="h2-bold">{t.somethingWentWrong}</h1>
      <p className="max-w-md text-muted-foreground">
        {t.unexpectedErrorLoading}
      </p>
      <Button onClick={reset}>{t.tryAgain}</Button>
    </div>
  );
}
