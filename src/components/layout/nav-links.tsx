"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { NAV_SECTIONS, isNavItemActive, isNavItemAvailable } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type NavLinksProps = {
  /** Called after a link is chosen, e.g. to close the mobile menu. */
  onNavigate?: () => void;
};

export function NavLinks({ onNavigate }: NavLinksProps) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="flex flex-col gap-6">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title} className="flex flex-col gap-1">
          <p className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {section.title}
          </p>
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const Icon = item.icon;
              const itemClass =
                "flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors";

              if (!isNavItemAvailable(item)) {
                return (
                  <li key={item.href}>
                    <span
                      aria-disabled="true"
                      className={cn(
                        itemClass,
                        "cursor-not-allowed text-muted-foreground/70",
                      )}
                    >
                      <Icon className="size-4" aria-hidden />
                      <span className="flex-1">{item.title}</span>
                      <Badge variant="outline" className="font-normal">
                        Stage {item.plannedStage}
                      </Badge>
                    </span>
                  </li>
                );
              }

              const active = isNavItemActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    onClick={onNavigate}
                    className={cn(
                      itemClass,
                      active
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                    {item.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
