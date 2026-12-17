import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

import { Brand } from "@/components/layout/brand";
import { buttonVariants } from "@/components/ui/button";
import { CAPABILITIES, PRODUCT } from "@/lib/product";
import { cn } from "@/lib/utils";

export default function LandingPage() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-4 md:px-8">
          <Brand href="/" />
          <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
            Open dashboard
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-16 px-4 py-16 md:px-8 md:py-24">
        <section className="flex max-w-3xl flex-col gap-6">
          <p className="text-sm font-medium text-muted-foreground">
            {PRODUCT.description}
          </p>
          <h1 className="font-heading text-4xl font-semibold tracking-tight text-balance md:text-5xl">
            {PRODUCT.tagline}
          </h1>
          <p className="text-lg text-pretty text-muted-foreground">
            {PRODUCT.name} helps engineering teams understand the issues piling up across
            their GitHub repositories, with triage, duplicate detection and investigations
            grounded in the code itself.
          </p>
          <div>
            <Link
              href="/dashboard"
              className={cn(buttonVariants({ size: "lg" }), "px-4")}
            >
              Open dashboard
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </Link>
          </div>
        </section>

        <section aria-labelledby="capabilities" className="flex flex-col gap-6">
          <div className="flex flex-col gap-1">
            <h2 id="capabilities" className="font-heading text-xl font-semibold">
              Planned capabilities
            </h2>
            <p className="text-sm text-muted-foreground">
              {PRODUCT.name} is in early development. Each capability ships in a later
              stage of the roadmap.
            </p>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITIES.map((capability) => (
              <li
                key={capability.title}
                className="flex flex-col gap-2 rounded-xl border p-5"
              >
                <h3 className="text-sm font-medium">{capability.title}</h3>
                <p className="text-sm text-muted-foreground">{capability.description}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 text-sm text-muted-foreground md:px-8">
          {PRODUCT.name}: {PRODUCT.tagline}
        </div>
      </footer>
    </div>
  );
}
