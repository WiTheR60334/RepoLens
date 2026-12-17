import Link from "next/link";
import { ScanSearchIcon } from "lucide-react";

import { PRODUCT } from "@/lib/product";

export function Brand({ href = "/dashboard" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-2 rounded-lg font-heading text-base font-semibold tracking-tight"
    >
      <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <ScanSearchIcon className="size-4" aria-hidden />
      </span>
      {PRODUCT.name}
    </Link>
  );
}
