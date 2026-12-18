import Link from "next/link";
import { FolderGit2Icon, GlobeIcon, GitPullRequestArrowIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const MODES = [
  {
    title: "Public repository demo",
    description:
      "Look at any public repository's metadata and open issues without installing anything. Read-only: nothing is stored or posted to GitHub.",
    icon: GlobeIcon,
    href: "/demo",
  },
  {
    title: "GitHub App",
    description:
      "Install the app on repositories you choose. Webhooks keep issues and code in sync, and comments are posted only after you approve them.",
    icon: GitPullRequestArrowIcon,
    href: "/repos",
  },
] as const;

export function RepositoriesEmptyState() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Repositories</CardTitle>
        <CardDescription>
          Repositories you connect will appear here with their index status.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-muted">
            <FolderGit2Icon className="size-5 text-muted-foreground" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">No repositories connected</p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Sign in with GitHub and connect public repositories on the Repositories
              page, or try any public repository in the demo.
            </p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {MODES.map((mode) => {
            const Icon = mode.icon;
            return (
              <Link
                key={mode.title}
                href={mode.href}
                className="flex flex-col gap-2 rounded-xl border p-4 transition-colors hover:bg-muted/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Icon className="size-4 text-muted-foreground" aria-hidden />
                    {mode.title}
                  </span>
                  <Badge variant="outline" className="font-normal">
                    Available
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">{mode.description}</p>
              </Link>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
