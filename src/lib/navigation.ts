import type { LucideIcon } from "lucide-react";
import {
  ChartColumnIcon,
  ClipboardCheckIcon,
  FlaskConicalIcon,
  FolderGit2Icon,
  GlobeIcon,
  LayoutDashboardIcon,
  SettingsIcon,
} from "lucide-react";

/**
 * Dashboard navigation. Sections that are not built yet are listed with the
 * roadmap stage that delivers them and render as disabled, so the menu never
 * links to an empty page.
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
      { title: "Public demo", href: "/demo", icon: GlobeIcon },
      {
        title: "Insights",
        href: "/insights",
        icon: ChartColumnIcon,
      },
      { title: "Reviews", href: "/reviews", icon: ClipboardCheckIcon },
    ],
  },
  {
    title: "Quality",
    items: [
      {
        title: "Evaluation",
        href: "/evaluation",
        icon: FlaskConicalIcon,
        plannedStage: 8,
      },
      {
        title: "Settings",
        href: "/settings",
        icon: SettingsIcon,
        plannedStage: 8,
      },
    ],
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
