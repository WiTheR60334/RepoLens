# Duplicate detection evaluation: lumen-duplicates v1

- Provider: **offline (lexical baseline)**; models: classify `gemini-3.5-flash-lite`, duplicates `gemini-3.5-flash-lite`, embeddings `gemini-embedding-001`
- Pipeline `classify-v1+duplicates-v1+hybrid-rrf-v1`; candidates judged per issue: 8
- 52 issues, 16 labelled duplicate pairs; run 2026-12-18T09:58:54.533Z
- Model requests: 104 succeeded, 0 failed attempts (retried or recorded as failures below), 0 cached answers; tokens: 0 in, 0 out
- Step retries after the gateway gave up (as the workflow would): 0; issues that still failed: 0
- Pairs judged: 380

## Duplicate detection (pair level)

| Measure                  | Precision | Recall | F1    | TP  | FP  | FN  |
| ------------------------ | --------- | ------ | ----- | --- | --- | --- |
| Verdict "duplicate"      | 45.5%     | 31.3%  | 37.0% | 5   | 6   | 11  |
| "duplicate" or "related" | 14.8%     | 100.0% | 25.8% | 16  | 92  | 0   |

- Retrieval recall@8 (gold duplicate among candidates sent to the judge): 100.0%; recall@3: 93.8%
- MRR of the final ranking: 1.000
- Hard negatives: 14/14 retrieved as candidates, 2 wrongly called duplicates
- Related (not duplicate) pairs wrongly called duplicates: 1/5
- Issues with no earlier duplicate that still got a duplicate suggestion: 5/39

### Confusion matrix: labelled pair type × verdict

Rows are the dataset's label for an (issue, earlier issue) pair; unlabelled rows are other pairs the retriever sent to the judge. "Not retrieved" means the earlier issue never reached the judge.

| Label         | duplicate | related | not related | insufficient evidence | not retrieved |
| ------------- | --------- | ------- | ----------- | --------------------- | ------------- |
| duplicate     | 5         | 11      | 0           | 0                     | 0             |
| related       | 1         | 4       | 0           | 0                     | 0             |
| hard negative | 2         | 5       | 7           | 0                     | 0             |
| unlabelled    | 3         | 77      | 265         | 0                     | n/a           |

Binary ("duplicate" verdict vs duplicate label, over judged pairs plus unretrieved gold pairs): TP 5, FP 6, FN 11, TN 358.

## Similarity-only baseline

Top retrieved candidate called a duplicate when cosine similarity ≥ threshold, with no model judgement. Thresholds are swept on this same data, so the best row is optimistic.

| Threshold | Precision | Recall | F1    |
| --------- | --------- | ------ | ----- |
| 0.02      | 24.5%     | 75.0%  | 36.9% |
| 0.05      | 25.5%     | 75.0%  | 38.1% |
| 0.09      | 28.6%     | 75.0%  | 41.4% |
| 0.12      | 31.6%     | 75.0%  | 44.4% |
| 0.15      | 36.7%     | 68.8%  | 47.8% |
| 0.20      | 55.0%     | 68.8%  | 61.1% |
| 0.25      | 66.7%     | 62.5%  | 64.5% |
| 0.33      | 72.7%     | 50.0%  | 59.3% |
| 0.37      | 100.0%    | 25.0%  | 40.0% |
| 0.51      | 100.0%    | 12.5%  | 22.2% |
| 0.70      | n/a       | 0.0%   | n/a   |
| 0.85      | n/a       | 0.0%   | n/a   |

## Insufficient evidence

Vague issues flagged: precision 100.0%, recall 75.0% (TP 3, FP 0, FN 1)

## Classification

Accuracy 50.0% (26/52)

| Category        | Precision | Recall |
| --------------- | --------- | ------ |
| feature_request | 100.0%    | 63.6%  |
| bug             | 85.7%     | 40.0%  |
| documentation   | 40.0%     | 100.0% |
| question        | 50.0%     | 60.0%  |
| other           | 0.0%      | 0.0%   |

## Model calls

Every attempt is logged in ai_calls; a failed attempt that was retried appears as an error row followed by an ok row.

| Purpose          | Outcome | Error | Calls | Input tokens | Output tokens |
| ---------------- | ------- | ----- | ----- | ------------ | ------------- |
| classify         | ok      |       | 52    | 0            | 0             |
| embed            | ok      |       | 1     | 0            | 0             |
| judge_duplicates | ok      |       | 51    | 0            | 0             |
