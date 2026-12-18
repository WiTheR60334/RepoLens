# Duplicate detection evaluation: lumen-duplicates v1

- Provider: **offline (lexical baseline)**; models: classify `gemini-3.5-flash-lite`, duplicates `gemini-3.5-flash-lite`, embeddings `gemini-embedding-001`
- Pipeline `classify-v1+duplicates-v1+hybrid-rrf-v1`; candidates judged per issue: 8
- 52 issues, 16 labelled duplicate pairs; run 2026-12-18T08:57:15.418Z
- Model requests: 104, cached answers: 0, provider errors: 0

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
