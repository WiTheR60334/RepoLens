import Link from "next/link";
import {
  ArrowRightIcon,
  FolderGit2Icon,
  GitPullRequestArrowIcon,
  GlobeIcon,
} from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

const MODES = [
  {
    title: "Public repository demo",
    description:
      "Look at any public repository's metadata and open issues without installing anything. Read-only: nothing is stored or posted to GitHub.",
    icon: GlobeIcon,
    href: "/demo",
    cta: "Try the demo",
  },
  {
    title: "GitHub App",
    description:
      "Install the app on repositories you choose. Webhooks keep issues and code in sync, and comments are posted only after you approve them.",
    icon: GitPullRequestArrowIcon,
    href: "/repos",
    cta: "Connect repositories",
  },
] as const;

/** Overview when no repository is tracked yet: the two ways to start. */
export function RepositoriesEmptyState({
  message = "Sign in with GitHub and connect public repositories on the Repositories page, or try any public repository in the demo.",
}: {
  message?: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Get started</CardTitle>
        <CardDescription>
          Tracked repositories appear here with their index status and issue counts.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <EmptyState
          icon={FolderGit2Icon}
          title="No repositories tracked yet"
          description={message}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          {MODES.map((mode) => {
            const Icon = mode.icon;
            return (
              <Link
                key={mode.title}
                href={mode.href}
                className="group flex flex-col gap-2 rounded-lg border bg-card p-4 transition-colors outline-none hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/40"
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <span className="flex size-7 items-center justify-center rounded-md bg-accent text-accent-foreground">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  {mode.title}
                </span>
                <p className="text-sm text-muted-foreground">{mode.description}</p>
                <span className="mt-auto inline-flex items-center gap-1 text-sm font-medium text-primary">
                  {mode.cta}
                  <ArrowRightIcon
                    className="size-3.5 transition-transform group-hover:translate-x-0.5"
                    aria-hidden
                  />
                </span>
              </Link>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
