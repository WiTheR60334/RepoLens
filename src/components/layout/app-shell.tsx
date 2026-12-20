import type { ReactNode } from "react";
import { Suspense } from "react";

import { Brand } from "@/components/layout/brand";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { MobileNav } from "@/components/layout/mobile-nav";
import { NavLinks } from "@/components/layout/nav-links";
import { Badge } from "@/components/ui/badge";
import { PRODUCT } from "@/lib/product";

/**
 * Dashboard frame: a fixed sidebar from the md breakpoint up, and a top bar
 * with a slide-out menu below it. The top bar shows breadcrumbs.
 */
export function AppShell({
  children,
  headerActions,
}: {
  children: ReactNode;
  /** Rendered at the right of the top bar, e.g. the account menu. */
  headerActions?: ReactNode;
}) {
  return (
    <div className="flex min-h-svh w-full">
      <aside className="sticky top-0 hidden h-svh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          <Brand />
          <Badge variant="outline" className="font-normal">
            Preview
          </Badge>
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-3">
          <NavLinks />
        </div>
        <div className="border-t border-sidebar-border px-4 py-3 text-xs text-muted-foreground">
          {PRODUCT.tagline}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur-md md:px-8">
          <MobileNav />
          <div className="md:hidden">
            <Brand />
          </div>
          <div className="hidden min-w-0 md:block">
            <Suspense fallback={null}>
              <Breadcrumbs />
            </Suspense>
          </div>
          <div className="ml-auto flex items-center gap-2">{headerActions}</div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-8 md:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
