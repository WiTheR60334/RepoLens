/** Hidden fields that tell a review action which issue page to return to. */
export type IssueLocation = { repositoryId: number; number: number; issueId: number };

export function IssueFields({ location }: { location: IssueLocation }) {
  return (
    <>
      <input type="hidden" name="repositoryId" value={location.repositoryId} />
      <input type="hidden" name="number" value={location.number} />
      <input type="hidden" name="issueId" value={location.issueId} />
    </>
  );
}

export const fieldClass =
  "min-h-8 rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:opacity-60 dark:bg-input/30";
