"use client";

import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/**
 * A submit button that is disabled while its form is being submitted, so a
 * double click sends one request. The server refuses duplicates anyway.
 */
export function PendingButton({
  children,
  pendingLabel,
  name,
  value,
  variant = "outline",
  size = "xs",
  disabled = false,
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  name?: string;
  value?: string;
  variant?: "default" | "outline" | "ghost" | "secondary" | "destructive";
  size?: "xs" | "sm" | "default";
  disabled?: boolean;
}) {
  const { pending, data } = useFormStatus();
  const mine = pending && (name === undefined || data?.get(name) === value);
  return (
    <Button
      type="submit"
      name={name}
      value={value}
      variant={variant}
      size={size}
      disabled={disabled || pending}
      aria-busy={mine || undefined}
    >
      {mine && pendingLabel ? pendingLabel : children}
    </Button>
  );
}
