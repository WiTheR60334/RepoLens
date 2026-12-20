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
  "rounded-md border bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
