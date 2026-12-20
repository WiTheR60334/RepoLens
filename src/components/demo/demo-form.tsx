import { LinkIcon, SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

function UrlIcon() {
  return (
    <LinkIcon
      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      aria-hidden
    />
  );
}

/** Plain GET form, so a lookup is a shareable URL and needs no client JS. */
export function DemoForm({ defaultValue }: { defaultValue: string }) {
  return (
    <form action="/demo" method="get" className="flex flex-col gap-2 sm:flex-row">
      <label htmlFor="demo-url" className="sr-only">
        Public GitHub repository URL
      </label>
      <div className="relative flex-1">
        <UrlIcon />
        <Input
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
          className="h-9 pl-8"
        />
      </div>
      <Button type="submit" size="lg">
        <SearchIcon data-icon="inline-start" aria-hidden />
        Look up
      </Button>
    </form>
  );
}
