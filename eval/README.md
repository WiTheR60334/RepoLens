# Duplicate detection evaluation

`duplicates-v1.json` is a hand-written, labelled set of 52 issues for a fictional static site generator ("Lumen"). Nothing in it comes from a real repository.

| Label            | Count | Meaning                                                                     |
| ---------------- | ----- | --------------------------------------------------------------------------- |
| Duplicate groups | 10    | Issues that report the same problem in different words (16 pairs in total)  |
| Related pairs    | 5     | Same area or cause, but a different problem: should not be called duplicate |
| Hard negatives   | 14    | Pairs that share many words but are different problems                      |
| Vague issues     | 4     | Too little detail to compare: should be flagged as insufficient evidence    |
| Gold category    | 52    | bug, feature_request, documentation, question or other                      |

## Running

```bash
TEST_DATABASE_URL=postgres://… npm run eval:duplicates                        # offline baseline
EVAL_PROVIDER=gemini GEMINI_API_KEY=… TEST_DATABASE_URL=postgres://… npm run eval:duplicates
```

The runner drops and recreates the test database's `public` schema, seeds the dataset, and runs the real triage steps issue by issue in creation order, so each issue is compared only with earlier ones, as it would be when it was opened. Reports go to `eval/reports/<dataset>.<provider>.{json,md}`.

The offline provider uses a hashing embedder and a word-overlap judge. Its numbers measure retrieval and give a floor; they are not Gemini's results. The GitHub Actions workflow "Duplicate detection eval" (manual) runs both with the `GEMINI_API_KEY` repository secret.

## Measures

- **Pair precision, recall, F1**: strict (verdict `duplicate`) and lenient (`duplicate` or `related`), against all labelled duplicate pairs.
- **Retrieval recall@k**: share of gold pairs whose earlier issue was among the candidates sent to the judge.
- **MRR**: reciprocal rank of the first true duplicate in the final ranking.
- **False positives** on hard negatives and related pairs, and on issues with no earlier duplicate.
- **Similarity-only baseline**: calling the top candidate a duplicate above a cosine threshold, with no judgement. Thresholds are swept on the same data, so its best row is optimistic.
- **Insufficient evidence**: precision and recall of flagging the vague issues.
- **Classification**: accuracy and per-category precision and recall.

Add new labelled issues as a new dataset version rather than editing `duplicates-v1.json`, so reports stay comparable.
