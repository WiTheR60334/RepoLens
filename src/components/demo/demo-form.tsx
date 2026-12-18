import { SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Plain GET form, so a lookup is a shareable URL and needs no client JS. */
export function DemoForm({ defaultValue }: { defaultValue: string }) {
  return (
    <form action="/demo" method="get" className="flex flex-col gap-2 sm:flex-row">
      <label htmlFor="demo-url" className="sr-only">
        Public GitHub repository URL
      </label>
      <input
        id="demo-url"
        name="url"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        required
        maxLength={2048}
        defaultValue={defaultValue}
        placeholder="https://github.com/owner/repository"
        className="h-9 flex-1 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      <Button type="submit" size="lg">
        <SearchIcon data-icon="inline-start" aria-hidden />
        Look up
      </Button>
    </form>
  );
}
