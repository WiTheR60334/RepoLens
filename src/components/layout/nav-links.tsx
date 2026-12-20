"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";

import { Badge } from "@/components/ui/badge";
import { NAV_SECTIONS, isNavItemActive, isNavItemAvailable } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type NavLinksProps = {
  /** Called after a link is chosen, e.g. to close the mobile menu. */
  onNavigate?: () => void;
};

const ITEM_CLASS =
  "group/nav relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/40";

type NavItemLinkProps = {
  href: string;
  title: string;
  icon: (typeof NAV_SECTIONS)[number]["items"][number]["icon"];
  active: boolean;
  onNavigate?: () => void;
};

function NavItemLink({ href, title, icon: Icon, active, onNavigate }: NavItemLinkProps) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={cn(
        ITEM_CLASS,
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:inset-y-1.5 before:-left-3 before:w-0.5 before:rounded-full before:bg-primary"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
      )}
    >
      <Icon
        className={cn(
          "size-4 shrink-0",
          active
            ? "text-primary"
            : "text-muted-foreground group-hover/nav:text-foreground",
        )}
        aria-hidden
      />
      {title}
    </Link>
  );
}

/**
 * Reads the pathname for one link. It sits in its own Suspense boundary so
 * pages with request-time params (such as /repos/[repositoryId]/issues)
 * still prerender the nav: the inactive link is the fallback.
 */
function ActiveAwareNavItemLink(props: Omit<NavItemLinkProps, "active">) {
  const pathname = usePathname();
  return <NavItemLink {...props} active={isNavItemActive(pathname, props.href)} />;
}

export function NavLinks({ onNavigate }: NavLinksProps) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title} className="flex flex-col gap-1">
          <p className="px-2.5 pb-0.5 text-[0.6875rem] font-medium tracking-wider text-muted-foreground/80 uppercase">
            {section.title}
          </p>
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const Icon = item.icon;

              if (!isNavItemAvailable(item)) {
                return (
                  <li key={item.href}>
                    <span
                      aria-disabled="true"
                      className={cn(
                        ITEM_CLASS,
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

              const linkProps = {
                href: item.href,
                title: item.title,
                icon: item.icon,
                onNavigate,
              };
              return (
                <li key={item.href}>
                  <Suspense fallback={<NavItemLink {...linkProps} active={false} />}>
                    <ActiveAwareNavItemLink {...linkProps} />
                  </Suspense>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
