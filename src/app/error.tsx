"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertTriangle, RefreshCw } from "lucide-react";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app-error]", error);
  }, [error]);

  return (
    <div className="mx-auto flex w-full max-w-[1600px] items-center justify-center px-6 py-20 lg:px-8">
      <Card className="w-full max-w-md text-center">
        <CardContent className="flex flex-col items-center py-10">
          <AlertTriangle className="mb-3 h-10 w-10 text-destructive/40" />
          <h2 className="text-base font-medium">Something went wrong</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            The app hit an unexpected error. Reloading usually clears it; if it
            keeps happening, share the reference below.
          </p>
          {error.digest ? (
            <p className="text-muted-foreground mt-3 font-mono text-xs">
              Reference: {error.digest}
            </p>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => reset()}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Try again
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
