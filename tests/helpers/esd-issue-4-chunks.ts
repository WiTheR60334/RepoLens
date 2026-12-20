/*
 * Regression fixture for ESD issue #4 ("Documentation typo in React lab
 * instructions"), taken from the RepoLens production index of
 * WiTheR60334/ESD at commit 90db6fb (388 chunks) on 20 Dec 2026.
 *
 * Only what keyword ranking depends on is kept, not file contents: for the
 * 55 chunks in the top 40 of either ranking, the path, line range, rank in
 * production before and after evidence-v2, and how often each query term
 * occurs in the chunk's search vector; plus each term's document frequency
 * over all 388 chunks. tests/integration/investigation-esd.test.ts rebuilds
 * a corpus with the same term statistics from this.
 */

export const ESD_COMMIT_SHA = "90db6fbed33d5c7e743e3a3115c2534d59e8ca88";
export const ESD_CHUNK_COUNT = 388;

/** Chunks containing each query term, over the whole ESD index. */
export const ESD_TERM_DOCUMENT_FREQUENCY: Record<string, number> = {
  application: 30,
  contains: 10,
  correctly: 7,
  file: 96,
  instructions: 1,
  itself: 20,
  lab: 179,
  needs: 37,
  path: 78,
  react: 256,
  readme: 20,
  setup: 33,
};

export type EsdChunk = {
  path: string;
  startLine: number;
  endLine: number;
  /** Rank in production with evidence-v1 keyword ranking (ts_rank_cd). */
  productionRankBefore: number;
  /** Rank in production with evidence-v2 ranking (same SQL, run read-only). */
  productionRankAfter: number;
  /** Occurrences of each query term in the chunk's search vector. */
  terms: Record<string, number>;
};

type Row = [string, number, number, number, number, Record<string, number>];

const ROWS: Row[] = [
  ["README.md", 1, 60, 40, 16, { contains: 1, lab: 2, react: 2, readme: 1 }],
  [
    "api-contract/README.md",
    1,
    59,
    24,
    15,
    { lab: 2, needs: 1, path: 1, react: 1, readme: 2 },
  ],
  [
    "api-contract/README.md",
    60,
    120,
    25,
    5,
    { itself: 1, lab: 2, needs: 1, path: 1, react: 1, readme: 1 },
  ],
  [
    "api-contract/openapi.yaml",
    1,
    60,
    26,
    18,
    { application: 1, contains: 1, lab: 2, needs: 1, path: 1, react: 1 },
  ],
  [
    "api-contract/openapi.yaml",
    61,
    121,
    78,
    33,
    { contains: 1, lab: 2, needs: 1, react: 1 },
  ],
  [
    "api-contract/seed/README.md",
    1,
    64,
    77,
    13,
    { application: 2, file: 1, path: 1, readme: 1 },
  ],
  [
    "js-lab1/README.md",
    1,
    75,
    8,
    6,
    { file: 1, itself: 1, lab: 2, react: 2, readme: 1, setup: 1 },
  ],
  [
    "js-lab2/README.md",
    1,
    88,
    9,
    1,
    { file: 1, itself: 1, lab: 2, needs: 1, react: 1, readme: 1, setup: 1 },
  ],
  ["js-lab2/tools/carry.js", 1, 59, 2, 44, { file: 4, lab: 2, needs: 2, path: 2 }],
  [
    "oauth-lab/README.md",
    1,
    59,
    10,
    12,
    { file: 1, lab: 3, react: 2, readme: 1, setup: 1 },
  ],
  ["oauth-lab/README.md", 60, 97, 103, 29, { lab: 2, react: 1, readme: 1 }],
  [
    "oauth-lab/inlab/AUDIT.md",
    1,
    76,
    42,
    10,
    { application: 1, contains: 1, file: 1, lab: 3 },
  ],
  [
    "oauth-lab/inlab/BACKEND.md",
    1,
    70,
    43,
    21,
    { application: 1, file: 1, lab: 3, react: 1 },
  ],
  ["oauth-lab/mock/README.md", 1, 14, 104, 30, { lab: 2, react: 1, readme: 1 }],
  [
    "oauth-lab/src/App.jsx",
    1,
    27,
    11,
    23,
    { file: 1, itself: 1, lab: 3, needs: 1, react: 2 },
  ],
  [
    "oauth-lab/src/api/client.js",
    1,
    79,
    3,
    19,
    { application: 1, file: 1, itself: 1, lab: 3, path: 1, react: 2 },
  ],
  [
    "oauth-lab/src/auth/AuthContext.jsx",
    1,
    58,
    12,
    31,
    { file: 1, lab: 3, needs: 1, path: 1, react: 2 },
  ],
  [
    "oauth-lab/src/auth/RequireAuth.jsx",
    1,
    21,
    27,
    75,
    { file: 1, lab: 3, path: 1, react: 2 },
  ],
  [
    "oauth-lab/src/auth/RequireRole.jsx",
    1,
    17,
    28,
    76,
    { file: 1, lab: 3, path: 1, react: 2 },
  ],
  [
    "oauth-lab/src/courses/useCourse.js",
    1,
    32,
    29,
    49,
    { file: 1, lab: 3, needs: 1, react: 2 },
  ],
  [
    "oauth-lab/src/pages/NotFound.jsx",
    1,
    11,
    30,
    73,
    { file: 1, lab: 3, path: 1, react: 2 },
  ],
  [
    "oauth-lab/test/google-button.test.jsx",
    1,
    62,
    108,
    24,
    { contains: 1, itself: 1, lab: 1, react: 1 },
  ],
  ["oauth-lab/tools/carry.js", 1, 65, 13, 50, { file: 1, lab: 3, needs: 2, react: 2 }],
  ["oauth-lab/tools/carry.js", 66, 137, 4, 74, { file: 4, lab: 2, path: 2, react: 1 }],
  ["react-bug-lab/README.md", 1, 48, 14, 28, { lab: 3, react: 3, readme: 2 }],
  [
    "react-lab1/README.md",
    1,
    61,
    5,
    3,
    { file: 1, itself: 1, lab: 2, react: 3, readme: 1, setup: 1 },
  ],
  ["react-lab1/test/s09.test.jsx", 1, 52, 115, 36, { contains: 1, react: 2, setup: 1 }],
  [
    "react-lab1/test/stretch/s12.stretch.test.jsx",
    1,
    76,
    118,
    37,
    { contains: 1, react: 2, setup: 1 },
  ],
  ["react-lab2/AUDIT.md", 1, 59, 15, 26, { file: 2, lab: 2, needs: 1, react: 3 }],
  [
    "react-lab2/AUDIT.md",
    60,
    137,
    119,
    8,
    { contains: 1, correctly: 1, file: 1, react: 1 },
  ],
  [
    "react-lab2/PROMPTS.md",
    60,
    127,
    121,
    7,
    { file: 1, instructions: 1, needs: 1, react: 1 },
  ],
  [
    "react-lab2/README.md",
    1,
    87,
    6,
    2,
    { contains: 1, file: 1, lab: 2, react: 3, readme: 1, setup: 1 },
  ],
  ["react-lab2/mock/README.md", 1, 14, 112, 38, { lab: 1, react: 2, readme: 1 }],
  [
    "react-lab2/src/api/client.js",
    1,
    75,
    31,
    20,
    { application: 1, file: 1, lab: 1, needs: 1, path: 1, react: 2 },
  ],
  [
    "react-lab2/test/support/fetch.js",
    1,
    90,
    16,
    9,
    { application: 1, file: 1, itself: 1, needs: 1, path: 1, react: 2, setup: 1 },
  ],
  [
    "react-lab3/README.md",
    1,
    88,
    7,
    4,
    { file: 1, itself: 1, lab: 2, react: 3, readme: 1, setup: 1 },
  ],
  [
    "react-lab3/inlab/CONTRACT.md",
    1,
    66,
    32,
    27,
    { file: 1, lab: 2, needs: 1, react: 3 },
  ],
  ["react-lab3/mock/README.md", 1, 14, 127, 39, { lab: 1, react: 2, readme: 1 }],
  [
    "react-lab3/src/api/client.js",
    1,
    58,
    33,
    32,
    { application: 1, file: 1, lab: 2, path: 1, react: 2 },
  ],
  [
    "react-lab3/tools/carry.js",
    1,
    62,
    1,
    34,
    { file: 4, lab: 2, needs: 2, path: 2, react: 3 },
  ],
  ["react-lab3/tools/carry.js", 63, 134, 34, 62, { file: 4, lab: 1, needs: 1, react: 1 }],
  ["react-lab3/vite.config.js", 1, 32, 17, 56, { lab: 2, path: 1, react: 3, setup: 2 }],
  [
    "react-lab4/README.md",
    1,
    60,
    18,
    14,
    { file: 1, lab: 2, react: 3, readme: 1, setup: 1 },
  ],
  [
    "react-lab4/README.md",
    61,
    120,
    63,
    11,
    { file: 1, itself: 1, lab: 2, react: 1, readme: 1 },
  ],
  [
    "react-lab4/inlab/CONTRACT.md",
    1,
    87,
    19,
    17,
    { file: 1, itself: 1, lab: 2, path: 1, react: 3 },
  ],
  ["react-lab4/mock/README.md", 1, 14, 138, 40, { lab: 1, react: 2, readme: 1 }],
  [
    "react-lab4/src/App.jsx",
    1,
    30,
    20,
    25,
    { file: 1, itself: 1, lab: 2, needs: 1, react: 3 },
  ],
  [
    "react-lab4/src/api/client.js",
    1,
    76,
    35,
    22,
    { application: 1, itself: 1, lab: 2, path: 1, react: 2 },
  ],
  [
    "react-lab4/src/auth/AuthContext.jsx",
    1,
    68,
    21,
    35,
    { file: 1, lab: 2, needs: 1, path: 1, react: 3 },
  ],
  [
    "react-lab4/src/auth/RequireAuth.jsx",
    1,
    21,
    36,
    89,
    { file: 1, lab: 2, path: 1, react: 3 },
  ],
  [
    "react-lab4/src/auth/RequireRole.jsx",
    1,
    17,
    37,
    90,
    { file: 1, lab: 2, path: 1, react: 3 },
  ],
  [
    "react-lab4/src/courses/useCourse.js",
    1,
    35,
    38,
    63,
    { file: 1, lab: 2, needs: 1, react: 3 },
  ],
  [
    "react-lab4/src/pages/NotFound.jsx",
    1,
    11,
    39,
    92,
    { file: 1, lab: 2, path: 1, react: 3 },
  ],
  ["react-lab4/tools/carry.js", 1, 63, 22, 64, { file: 1, lab: 2, needs: 2, react: 3 }],
  ["react-lab4/tools/carry.js", 64, 135, 23, 93, { file: 4, lab: 1, path: 2, react: 1 }],
];

export const ESD_ISSUE_4_CHUNKS: EsdChunk[] = ROWS.map(
  ([path, startLine, endLine, productionRankBefore, productionRankAfter, terms]) => ({
    path,
    startLine,
    endLine,
    productionRankBefore,
    productionRankAfter,
    terms,
  }),
);
