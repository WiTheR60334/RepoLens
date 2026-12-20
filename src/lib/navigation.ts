import type { LucideIcon } from "lucide-react";
import {
  ChartColumnIcon,
  ClipboardCheckIcon,
  FolderGit2Icon,
  GlobeIcon,
  LayoutDashboardIcon,
} from "lucide-react";

/**
 * Dashboard navigation. Only pages that exist are listed. A section that is
 * planned but not built can be added with `plannedStage`; it then renders as
 * disabled, so the menu never links to an empty page.
 */
export type NavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  /** Roadmap stage that ships this section; undefined when it is live. */
  plannedStage?: number;
};

export type NavSection = {
  title: string;
  items: readonly NavItem[];
};

export const NAV_SECTIONS: readonly NavSection[] = [
  {
    title: "Workspace",
    items: [
      { title: "Overview", href: "/dashboard", icon: LayoutDashboardIcon },
      { title: "Repositories", href: "/repos", icon: FolderGit2Icon },
      { title: "Reviews", href: "/reviews", icon: ClipboardCheckIcon },
      { title: "Insights", href: "/insights", icon: ChartColumnIcon },
    ],
  },
  {
    title: "Explore",
    items: [{ title: "Public demo", href: "/demo", icon: GlobeIcon }],
  },
];

export function isNavItemAvailable(item: NavItem): boolean {
  return item.plannedStage === undefined;
}

/**
 * True when `pathname` is the item's page or one of its sub-pages.
 * "/repos" matches "/repos" and "/repos/42", but not "/repository".
 */
export function isNavItemActive(pathname: string, href: string): boolean {
  const normalize = (path: string) =>
    path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  const current = normalize(pathname);
  const target = normalize(href);
  return current === target || current.startsWith(`${target}/`);
}

export type Breadcrumb = {
  label: string;
  /** Undefined for the current page. */
  href?: string;
};

const SECTION_LABELS: Record<string, string> = Object.fromEntries(
  NAV_SECTIONS.flatMap((section) => section.items).map((item) => [item.href, item.title]),
);

/**
 * Breadcrumbs for the top bar, from the pathname alone (no data fetching):
 * "/repos/42/issues/7" gives Repositories › Issues › #7.
 */
export function breadcrumbsFor(pathname: string): Breadcrumb[] {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 0) return [];
  const root = `/${parts[0]}`;
  const rootLabel = SECTION_LABELS[root];
  if (rootLabel === undefined) return [];
  if (parts.length === 1) return [{ label: rootLabel }];

  if (parts[0] === "repos" && parts[2] === "issues") {
    const issuesHref = `/repos/${parts[1]}/issues`;
    if (parts.length === 3) {
      return [{ label: rootLabel, href: root }, { label: "Issues" }];
    }
    if (parts.length === 4) {
      return [
        { label: rootLabel, href: root },
        { label: "Issues", href: issuesHref },
        { label: `#${parts[3]}` },
      ];
    }
  }
  return [{ label: rootLabel, href: root }];
}
