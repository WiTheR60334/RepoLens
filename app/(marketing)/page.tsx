import Link from "next/link";
import {
  ArrowRightIcon,
  ChartColumnIcon,
  CheckIcon,
  ClipboardCheckIcon,
  CopyIcon,
  EyeIcon,
  FolderGit2Icon,
  GlobeIcon,
  HandIcon,
  LinkIcon,
  LockIcon,
  type LucideIcon,
  SearchCodeIcon,
  SearchIcon,
  TagsIcon,
} from "lucide-react";

import { Brand } from "@/components/layout/brand";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PRODUCT } from "@/lib/product";
import { cn } from "@/lib/utils";

const STEPS = [
  {
    title: "Connect a repository",
    body: "Install the RepoLens GitHub App and pick the public repositories you want help with. Or skip this and try any public repository in the demo.",
    icon: FolderGit2Icon,
  },
  {
    title: "RepoLens reads it",
    body: "It copies the repository's issues and reads its code, then keeps both up to date as new issues and pushes arrive.",
    icon: EyeIcon,
  },
  {
    title: "It does the first pass",
    body: "Each issue is sorted (bug, feature, question…), given a suggested priority, checked against older issues for duplicates, and can be investigated against the code.",
    icon: SearchCodeIcon,
  },
  {
    title: "You make the call",
    body: "Everything is a suggestion. You approve or reject it, and a reply is posted to GitHub only after you press Approve.",
    icon: HandIcon,
  },
] as const;

const FEATURES: readonly {
  title: string;
  body: string;
  icon: LucideIcon;
  href: string;
  cta: string;
}[] = [
  {
    title: "Sort new issues",
    body: "See at a glance which issues are bugs, feature requests, questions or docs, with a suggested priority and a one-line summary.",
    icon: TagsIcon,
    href: "/repos",
    cta: "Issue triage",
  },
  {
    title: "Catch duplicates",
    body: "When someone reports something that was already reported, RepoLens points to the earlier issue and explains why they look the same.",
    icon: CopyIcon,
    href: "/repos",
    cta: "Issue triage",
  },
  {
    title: "Find the likely cause",
    body: "An investigation reads the issue and the code, and writes a short report that links to the exact files and commits it relied on.",
    icon: SearchCodeIcon,
    href: "/repos",
    cta: "Investigations",
  },
  {
    title: "Review in one place",
    body: "A single queue of suggestions and draft replies waiting for you. Approve, reject, edit or ask for a fresh analysis.",
    icon: ClipboardCheckIcon,
    href: "/reviews",
    cta: "Reviews",
  },
  {
    title: "Spot trends",
    body: "Charts of open and closed issues, how old they are, what keeps coming back, and which parts of the code cause the most trouble.",
    icon: ChartColumnIcon,
    href: "/insights",
    cta: "Insights",
  },
  {
    title: "Try it without installing",
    body: "Paste the link of any public GitHub repository to see its details and open issues. Nothing is stored or posted.",
    icon: GlobeIcon,
    href: "/demo",
    cta: "Public demo",
  },
];

const PROMISES = [
  { icon: HandIcon, text: "Nothing is posted to GitHub until you approve it" },
  { icon: CheckIcon, text: "Never closes, labels or merges issues by itself" },
  { icon: LockIcon, text: "Works with public repositories only" },
  {
    icon: LinkIcon,
    text: "Investigations cite the files they used, or say when they are unsure",
  },
] as const;

const QUESTIONS = [
  {
    q: "Who is RepoLens for?",
    a: "Anyone who looks after a GitHub repository with more issues than time: maintainers of open-source projects and small engineering teams.",
  },
  {
    q: "Do I have to install anything to try it?",
    a: "No. The public demo works with any public repository link, without signing in. To use triage, duplicates and investigations on your own repository, sign in with GitHub and install the RepoLens App.",
  },
  {
    q: "Can it change my repository?",
    a: "It never changes your code. It can post a comment on an issue, but only one that a person has read and approved in RepoLens.",
  },
  {
    q: "How does it decide?",
    a: "It uses Google's Gemini models together with search over your issues and code. Every result is labelled as a suggestion and shows the evidence behind it, so you can check it quickly.",
  },
] as const;

function DemoLookup() {
  return (
    <form
      action="/demo"
      method="get"
      className="flex w-full max-w-xl flex-col gap-2 sm:flex-row"
    >
      <label htmlFor="landing-demo-url" className="sr-only">
        Public GitHub repository URL
      </label>
      <div className="relative flex-1">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          id="landing-demo-url"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          required
          maxLength={2048}
          placeholder="Paste a GitHub repository link"
          className="h-10 pl-9 text-base sm:text-sm"
        />
      </div>
      <Button type="submit" size="lg" className="h-10 px-4">
        Try it
        <ArrowRightIcon data-icon="inline-end" aria-hidden />
      </Button>
    </form>
  );
}

function SectionHeading({
  id,
  eyebrow,
  title,
  description,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-2">
      <p className="text-sm font-medium text-primary">{eyebrow}</p>
      <h2
        id={id}
        className="font-heading text-2xl font-semibold tracking-tight md:text-3xl"
      >
        {title}
      </h2>
      {description ? (
        <p className="text-base text-pretty text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

export default function LandingPage() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4 md:px-8">
          <Brand href="/" />
          <nav aria-label="Landing" className="flex items-center gap-1">
            <a
              href="#how-it-works"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "hidden sm:inline-flex",
              )}
            >
              How it works
            </a>
            <Link
              href="/demo"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "hidden sm:inline-flex",
              )}
            >
              Demo
            </Link>
            <Link href="/dashboard" className={buttonVariants({ size: "sm" })}>
              Open dashboard
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex flex-1 flex-col">
        {/* Hero */}
        <section className="relative overflow-hidden border-b">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,color-mix(in_oklch,var(--primary)_14%,transparent),transparent)]"
          />
          <div className="relative mx-auto flex w-full max-w-6xl flex-col items-center gap-6 px-4 py-16 text-center md:px-8 md:py-24">
            <p className="rounded-full border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs">
              An assistant for GitHub issues
            </p>
            <h1 className="max-w-3xl font-heading text-4xl font-semibold tracking-tight text-balance md:text-6xl">
              Spend less time sorting issues, more time fixing them
            </h1>
            <p className="max-w-2xl text-lg text-pretty text-muted-foreground">
              {PRODUCT.name} reads your repository&apos;s issues and code. It sorts new
              issues, spots duplicates and points to the code that is likely at fault. You
              review every suggestion before anything reaches GitHub.
            </p>
            <DemoLookup />
            <p className="text-sm text-muted-foreground">
              No sign-in needed for the demo. Try{" "}
              <Link
                href="/demo?url=https%3A%2F%2Fgithub.com%2Foctocat%2FHello-World"
                className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
              >
                octocat/Hello-World
              </Link>
              .
            </p>
          </div>
        </section>

        {/* How it works */}
        <section
          aria-labelledby="how-it-works"
          className="mx-auto flex w-full max-w-6xl scroll-mt-20 flex-col gap-10 px-4 py-16 md:px-8 md:py-20"
        >
          <SectionHeading
            id="how-it-works"
            eyebrow="How it works"
            title="Four steps, and you stay in charge"
            description="RepoLens does the reading and the first sort. People make the decisions."
          />
          <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, index) => {
              const Icon = step.icon;
              return (
                <li
                  key={step.title}
                  className="relative flex flex-col gap-3 rounded-xl bg-card p-5 shadow-xs ring-1 ring-foreground/8 dark:shadow-none dark:ring-foreground/10"
                >
                  <div className="flex items-center justify-between">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="font-heading text-3xl font-semibold text-muted-foreground/30 tabular-nums">
                      {index + 1}
                    </span>
                  </div>
                  <h3 className="font-heading text-base font-semibold">{step.title}</h3>
                  <p className="text-sm text-pretty text-muted-foreground">{step.body}</p>
                </li>
              );
            })}
          </ol>
        </section>

        {/* What you can do */}
        <section aria-labelledby="features" className="border-y bg-muted/30">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-16 md:px-8 md:py-20">
            <SectionHeading
              id="features"
              eyebrow="What you can do"
              title="Everything in one dashboard"
            />
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <li key={feature.title}>
                    <Link
                      href={feature.href}
                      className="group flex h-full flex-col gap-3 rounded-xl bg-card p-5 shadow-xs ring-1 ring-foreground/8 transition-shadow outline-none hover:ring-primary/40 focus-visible:ring-3 focus-visible:ring-ring/40 dark:shadow-none dark:ring-foreground/10"
                    >
                      <span className="flex size-9 items-center justify-center rounded-lg border bg-background text-primary">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <h3 className="font-heading text-base font-semibold">
                        {feature.title}
                      </h3>
                      <p className="flex-1 text-sm text-pretty text-muted-foreground">
                        {feature.body}
                      </p>
                      <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
                        {feature.cta}
                        <ArrowRightIcon
                          className="size-3.5 transition-transform group-hover:translate-x-0.5"
                          aria-hidden
                        />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        {/* Safety */}
        <section
          aria-labelledby="safety"
          className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-16 md:px-8 md:py-20"
        >
          <SectionHeading
            id="safety"
            eyebrow="Safe by default"
            title="A helper, not an autopilot"
          />
          <ul className="grid gap-3 sm:grid-cols-2">
            {PROMISES.map((promise) => {
              const Icon = promise.icon;
              return (
                <li
                  key={promise.text}
                  className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-success/10 text-success">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  {promise.text}
                </li>
              );
            })}
          </ul>
        </section>

        {/* Questions */}
        <section aria-labelledby="questions" className="border-t bg-muted/30">
          <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 md:grid-cols-[1fr_2fr] md:px-8 md:py-20">
            <SectionHeading id="questions" eyebrow="Questions" title="Good to know" />
            <div className="divide-y rounded-xl border bg-card">
              {QUESTIONS.map((item) => (
                <details key={item.q} className="group px-5 py-4">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
                    {item.q}
                    <span
                      aria-hidden
                      className="text-lg leading-none text-muted-foreground transition-transform group-open:rotate-45"
                    >
                      +
                    </span>
                  </summary>
                  <p className="mt-2 text-sm text-pretty text-muted-foreground">
                    {item.a}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final call to action */}
        <section className="mx-auto flex w-full max-w-6xl flex-col items-center gap-5 px-4 py-16 text-center md:px-8 md:py-20">
          <h2 className="font-heading text-2xl font-semibold tracking-tight md:text-3xl">
            See what RepoLens makes of your issues
          </h2>
          <div className="flex flex-wrap justify-center gap-2">
            <Link href="/demo" className={cn(buttonVariants({ size: "lg" }), "px-4")}>
              Try the demo
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </Link>
            <Link
              href="/dashboard"
              className={cn(buttonVariants({ variant: "outline", size: "lg" }), "px-4")}
            >
              Open dashboard
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 text-sm text-muted-foreground md:px-8">
          <Brand href="/" />
          <span>{PRODUCT.tagline}</span>
        </div>
      </footer>
    </div>
  );
}
