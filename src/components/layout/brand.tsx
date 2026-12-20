import Link from "next/link";
import { ScanSearchIcon } from "lucide-react";

import { PRODUCT } from "@/lib/product";

export function Brand({ href = "/dashboard" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-2.5 rounded-lg font-heading text-[0.9375rem] font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
    >
      <span className="flex size-7 items-center justify-center rounded-lg bg-linear-to-br from-primary to-primary/75 text-primary-foreground shadow-sm ring-1 ring-primary/20">
        <ScanSearchIcon className="size-4" aria-hidden />
      </span>
      {PRODUCT.name}
    </Link>
  );
}
