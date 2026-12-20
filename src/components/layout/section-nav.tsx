/**
 * "On this page" links for long pages. Sticks below the top bar and scrolls
 * sideways on narrow screens. Plain anchors: no JavaScript needed.
 */
export function SectionNav({
  sections,
}: {
  sections: readonly { id: string; label: string }[];
}) {
  return (
    <nav
      aria-label="On this page"
      className="sticky top-14 z-20 -mx-4 border-b bg-background/85 px-4 backdrop-blur-md md:-mx-8 md:px-8"
    >
      <ul className="-mb-px flex gap-1 overflow-x-auto">
        {sections.map((section) => (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              className="inline-flex h-10 items-center border-b-2 border-transparent px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:border-border hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
            >
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
