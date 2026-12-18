# Duplicate detection evaluation: lumen-duplicates v1

- Provider: **gemini**; models: classify `gemini-3.5-flash-lite`, duplicates `gemini-3.5-flash-lite`, embeddings `gemini-embedding-001`
- Pipeline `classify-v1+duplicates-v1+hybrid-rrf-v1`; candidates judged per issue: 8
- 52 issues, 16 labelled duplicate pairs; run 2026-12-18T08:58:22.254Z
- Model requests: 104, cached answers: 0, provider errors: 27

## Duplicate detection (pair level)

| Measure                  | Precision | Recall | F1    | TP  | FP  | FN  |
| ------------------------ | --------- | ------ | ----- | --- | --- | --- |
| Verdict "duplicate"      | 100.0%    | 62.5%  | 76.9% | 10  | 0   | 6   |
| "duplicate" or "related" | 45.7%     | 100.0% | 62.7% | 16  | 19  | 0   |

- Retrieval recall@8 (gold duplicate among candidates sent to the judge): 100.0%; recall@3: 100.0%
- MRR of the final ranking: 1.000
- Hard negatives: 14/14 retrieved as candidates, 0 wrongly called duplicates
- Related (not duplicate) pairs wrongly called duplicates: 0/5
- Issues with no earlier duplicate that still got a duplicate suggestion: 0/39

## Similarity-only baseline

Top retrieved candidate called a duplicate when cosine similarity ≥ threshold, with no model judgement. Thresholds are swept on this same data, so the best row is optimistic.

| Threshold | Precision | Recall | F1    |
| --------- | --------- | ------ | ----- |
| 0.50      | 23.5%     | 75.0%  | 35.8% |
| 0.70      | 23.5%     | 75.0%  | 35.8% |
| 0.77      | 25.0%     | 75.0%  | 37.5% |
| 0.79      | 26.1%     | 75.0%  | 38.7% |
| 0.81      | 30.8%     | 75.0%  | 43.6% |
| 0.83      | 40.0%     | 75.0%  | 52.2% |
| 0.85      | 60.0%     | 75.0%  | 66.7% |
| 0.87      | 80.0%     | 75.0%  | 77.4% |
| 0.89      | 92.3%     | 75.0%  | 82.8% |
| 0.91      | 100.0%    | 62.5%  | 76.9% |
| 0.94      | 100.0%    | 31.3%  | 47.6% |

## Insufficient evidence

Vague issues flagged: precision 100.0%, recall 100.0% (TP 4, FP 0, FN 0)

## Classification

Accuracy 90.4% (47/52)

| Category        | Precision | Recall |
| --------------- | --------- | ------ |
| feature_request | 73.3%     | 100.0% |
| bug             | 100.0%    | 86.7%  |
| documentation   | 100.0%    | 100.0% |
| question        | 83.3%     | 100.0% |
| other           | 100.0%    | 50.0%  |
