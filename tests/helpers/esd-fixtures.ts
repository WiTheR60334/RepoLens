import type { EvidenceItem } from "@/server/investigation/evidence";
import {
  assembleEvidence,
  codeKey,
  commitKey,
  issueKey,
  makeEvidence,
  numberLines,
} from "@/server/investigation/evidence";
import type { ModelReport } from "@/server/investigation/report-schema";

/*
 * Real data from the first production investigations of WiTheR60334/ESD
 * (a public repository), 19 and 20 Dec 2026: the issue texts and triage
 * fields of #4 and #5, and Gemini's raw answers for the two #5 runs
 * (investigations 1 and 3), so they can be replayed through the validator.
 *
 * The #5 evidence set has the real IDs, kinds, paths and line ranges, the
 * real issue text, and the real code lines that matter (the CORS headers);
 * other code lines are replaced by "…" to keep the fixture small.
 */

export const ESD_ISSUE_4 = {
  number: 4,
  title: "Documentation typo in React lab instructions",
  body: "The README for the React lab contains an incorrect\nfile path in the setup instructions.\n\nThe application itself works correctly.\nOnly the documentation needs correction.",
  triage: {
    summary:
      "The README for the React lab contains an incorrect file path in the setup instructions.",
    symptoms: ["Incorrect file path in the setup instructions"],
    components: ["README", "React lab setup instructions"],
    errorMessages: [] as string[],
  },
};

export const ESD_ISSUE_5 = {
  number: 5,
  title:
    "[RepoLens Stage 4 Test] CORS preflight for POST /api/courses omits Content-Type from Access-Control-Allow-Headers",
  body: '# [RepoLens Stage 4 Test] CORS preflight for POST /api/courses omits Content-Type from Access-Control-Allow-Headers\n\n(Title above; body below.)\n\n---\n\n**Area:** `api-contract` conformance suite, CORS group (X02)\n\n**What happens**\nRunning the CORS conformance checks against a Spring Boot backend on port 8080, check X02 (preflight for `POST /api/courses` with `Authorization` and `Content-Type`) fails, while X01 (preflight for `GET`) passes.\n\n**Steps to reproduce**\n1. Start the backend with `./mvnw spring-boot:run` (Spring Security 6, `http.cors(Customizer.withDefaults())`).\n2. In `api-contract`, run `npm run conformance -- --base http://localhost:8080`.\n3. Look at the CORS group.\n\n**Expected**\nThe `OPTIONS /api/courses` preflight answers 200 or 204 with `Access-Control-Allow-Headers` including both `authorization` and `content-type`.\n\n**Actual**\n```\n✗ X02 preflight: POST /api/courses with Authorization and Content-Type → allowed\n  Access-Control-Allow-Headers to include content-type (got "authorization")\n```\nThe response is HTTP 200 and `Access-Control-Allow-Origin: http://localhost:5173` is present, so only the allowed-headers list is incomplete.\n\n**Environment**\nmacOS 15, Node 24.1, Java 21, Spring Boot 3.5. The mock server in `api-contract/mock/server.js` passes the same check, so the problem is in the backend\'s `CorsConfigurationSource`, which sets `setAllowedHeaders(List.of("Authorization"))`.\n\nThis is a test issue for RepoLens Stage 4 (negative duplicate test).',
  triage: {
    summary:
      "CORS preflight for POST /api/courses omits Content-Type from Access-Control-Allow-Headers on the Spring Boot backend.",
    symptoms: [
      "Check X02 fails when running the CORS conformance checks against the Spring Boot backend.",
      "Access-Control-Allow-Headers only returns 'authorization' instead of including 'content-type'.",
    ],
    components: ["api-contract", "CORS group (X02)", "CorsConfigurationSource"],
    errorMessages: [
      'Access-Control-Allow-Headers to include content-type (got "authorization")',
    ],
  },
};

export const ESD_COMMIT = "af4bea5b92ca256319a2ba76c1091c7e8d33e99e";

const KNOWN_LINES: Record<string, Record<number, string>> = {
  "api-contract/mock/server.js": {
    "1": "// The mock API on its own, like a real backend:  node mock/server.js   → http://localhost:8080",
    "2": "// Sends the CORS headers the contract requires for http://localhost:5173.",
    "3": "// Useful to run the conformance suite against the mock, or to try VITE_API_URL before",
    "4": "// your own backend is ready.",
    "5": 'import { createServer } from "node:http";',
    "6": 'import { createApi } from "./api.js";',
    "7": "",
    "8": "const port = Number(process.env.PORT) || 8080;",
    "9": 'const ORIGIN = "http://localhost:5173";',
    "10": "const api = createApi();",
    "11": "",
    "12": "createServer((req, res) => {",
    "13": "  if (req.headers.origin === ORIGIN) {",
    "14": '    res.setHeader("Access-Control-Allow-Origin", ORIGIN);',
    "15": '    res.setHeader("Vary", "Origin");',
    "16": "  }",
    "17": '  if (req.method === "OPTIONS") {',
    "18": '    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");',
    "19": '    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");',
    "27": '  res.setHeader("Content-Type", "text/plain");',
  },
  "api-contract/conformance/cors.conf.js": {
    "1": "// CORS — what a browser needs before it lets a React app at http://localhost:5173 read",
    "3": "// point a browser at your own backend, and that lab teaches CORS. Until then, expect ✗.",
    "4": 'import { createGroup, expectStatus, ok, ORIGIN, MISSING_ID } from "./lib.js";',
    "6": 'const list = (header) => (header || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);',
    "7": 'const HINT = "Configure CORS for http://localhost:5173 in Spring Security (http.cors(...)) — React Lab 4 shows how.";',
    "9": "export default function cors(ctx) {",
    "10": '  const t = createGroup("CORS", "Browser access from http://localhost:5173");',
    "22": '    const allowed = list(res.headers.get("access-control-allow-headers"));',
    "24": '      ok(allowed.includes("*") || allowed.includes(h), `Access-Control-Allow-Headers to include ${h} (got "${res.headers.get("access-control-allow-headers") ?? ""}")`, res, HINT);',
    "38": '  t.check("X02", "preflight: POST /api/courses with Authorization and Content-Type → allowed", async () => {',
    "39": '    await preflight("/api/courses", "POST", "authorization,content-type");',
    "42": '    await preflight("/api/courses/1", "PUT", "authorization,content-type");',
    "45": '    await preflight("/api/enrollments", "POST", "authorization,content-type");',
  },
  "api-contract/openapi.yaml": {
    "61": "    ## Authentication",
    "62": "    - `POST /api/auth/login` returns a JWT. Clients send it as `Authorization: Bearer <token>`.",
    "101": "    ## CORS (required for the browser labs)",
    "103":
      "    request headers `Authorization, Content-Type`. A preflight `OPTIONS` request answers",
    "107": "    CORS because Vite serves it from the same origin.",
  },
};

const CODE: [string, number, number][] = [
  ["api-contract/mock/server.js", 1, 29],
  ["api-contract/conformance/cors.conf.js", 1, 61],
  ["oauth-lab/src/api/client.js", 1, 79],
  ["react-lab2/ai-sample/CoursesPage.jsx", 1, 53],
  ["react-lab4/src/api/client.js", 1, 76],
  ["api-contract/openapi.yaml", 61, 121],
  ["oauth-lab/mock/server.js", 1, 29],
  ["react-lab2/mock/server.js", 1, 29],
  ["react-lab3/mock/server.js", 1, 29],
  ["react-lab4/mock/server.js", 1, 29],
];

const RELATED: [number, string][] = [
  [2, "[RepoLens Stage 4 Test] React matrix cell click does not update value"],
  [1, "RepoLens webhook integration test"],
  [3, "React matrix cell click handler fails to increment the selected cell"],
  [4, "Documentation typo in React lab instructions"],
];

const base = {
  url: null,
  path: null,
  startLine: null,
  endLine: null,
  commitSha: null,
  number: null,
  signals: { reasons: [], score: null },
  metadata: {},
};

function excerpt(path: string, start: number, end: number): string {
  const known = KNOWN_LINES[path] ?? {};
  const lines = Array.from(
    { length: end - start + 1 },
    (_, i) => known[start + i] ?? "…",
  );
  return numberLines(lines.join("\n"), start);
}

/** The 16 evidence items of production investigation 3 (ESD #5), in order. */
export function esdIssue5Evidence(): EvidenceItem[] {
  return assembleEvidence([
    [
      makeEvidence({
        ...base,
        key: issueKey(5),
        kind: "issue",
        title: `Issue #5 (under investigation): ${ESD_ISSUE_5.title}`,
        number: 5,
        url: "https://github.com/WiTheR60334/ESD/issues/5",
        text: `Title: ${ESD_ISSUE_5.title}\nState: open\n\n${ESD_ISSUE_5.body}`,
        limit: 6_000,
      }),
    ],
    CODE.map(([path, start, end]) =>
      makeEvidence({
        ...base,
        key: codeKey(path, start, end),
        kind: "code",
        title: `${path} lines ${start}-${end}`,
        path,
        startLine: start,
        endLine: end,
        commitSha: "90db6fbed33d5c7e743e3a3115c2534d59e8ca88",
        text: excerpt(path, start, end),
      }),
    ),
    RELATED.map(([number, title]) =>
      makeEvidence({
        ...base,
        key: issueKey(number),
        kind: "issue",
        title: `Issue #${number}: ${title}`,
        number,
        url: `https://github.com/WiTheR60334/ESD/issues/${number}`,
        text: `Title: ${title}\nState: open`,
      }),
    ),
    [
      makeEvidence({
        ...base,
        key: commitKey(ESD_COMMIT),
        kind: "commit",
        title: `Commit ${ESD_COMMIT.slice(0, 12)}: ESD labs: starter code for every lab (history reset to remove leaked solutions)`,
        commitSha: ESD_COMMIT,
        text: "Changed files:\n- api-contract/mock/server.js\n- api-contract/conformance/cors.conf.js",
      }),
    ],
  ]).items;
}

/** Gemini's raw answer in production investigation 3 (ESD #5, 20 Dec). */
export const ESD_ISSUE_5_RUN_3_OUTPUT: ModelReport = {
  facts: [
    {
      statement:
        "Running the CORS conformance checks against a backend on port 8080 fails on check X02, where POST /api/courses with Authorization and Content-Type omits content-type from Access-Control-Allow-Headers.",
      evidence_ids: ["ISSUE-5"],
    },
    {
      statement:
        "The mock server successfully includes Authorization and Content-Type in Access-Control-Allow-Headers during preflight requests.",
      evidence_ids: ["FILE-api-contract/mock/server.js#L1-L29"],
    },
    {
      statement:
        "The CORS conformance suite checks that Access-Control-Allow-Headers includes all requested headers such as authorization and content-type.",
      evidence_ids: ["FILE-api-contract/conformance/cors.conf.js#L1-L61"],
    },
    {
      statement:
        "The API contract specifies that CORS preflight OPTIONS requests must allow request headers `Authorization, Content-Type` for origin `http://localhost:5173`.",
      evidence_ids: ["FILE-api-contract/openapi.yaml#L61-L121"],
    },
  ],
  components: [
    {
      name: "CorsConfigurationSource",
      reason:
        "It sets the allowed headers configuration for CORS preflight requests in the Spring Boot backend.",
      evidence_ids: ["ISSUE-5"],
    },
  ],
  confidence: "high",
  hypotheses: [
    {
      title: "Backend CorsConfigurationSource configuration is incomplete",
      likelihood: "high",
      explanation:
        "The Spring Boot backend's CORS configuration explicitly specifies only Authorization in setAllowedHeaders, omitting Content-Type.",
      how_to_verify:
        "Inspect the backend Java configuration where CorsConfigurationSource or CorsRegistry is defined and verify whether Content-Type is included in allowed headers.",
      supporting_evidence_ids: ["ISSUE-5"],
      contradicting_evidence_ids: [],
    },
  ],
  next_steps: [],
  limitations: [],
  related_issues: [],
  relevant_files: [
    {
      path: "api-contract/conformance/cors.conf.js",
      reason:
        "Contains the conformance test suite checking CORS preflight responses for allowed headers.",
      end_line: 61,
      start_line: 1,
      evidence_id: "FILE-api-contract/conformance/cors.conf.js#L1-L61",
    },
    {
      path: "api-contract/mock/server.js",
      reason:
        "Shows the correct implementation of CORS headers including Content-Type in a mock server.",
      end_line: 29,
      start_line: 1,
      evidence_id: "FILE-api-contract/mock/server.js#L1-L29",
    },
  ],
  problem_summary:
    "The CORS preflight check X02 for POST /api/courses fails because the Spring Boot backend's CorsConfigurationSource restricts allowed headers to only Authorization, omitting content-type.",
  related_changes: [],
  sufficiency_note:
    "The issue description and test/conformance files clearly point to the CorsConfigurationSource setting allowed headers in the Spring Boot backend.",
  evidence_sufficiency: "sufficient",
};

/** Gemini's raw answer in production investigation 1 (ESD #5, 19 Dec). */
export const ESD_ISSUE_5_RUN_1_OUTPUT: ModelReport = {
  facts: [
    {
      statement:
        "The CORS conformance check X02 tests preflight for POST /api/courses with headers authorization and content-type.",
      evidence_ids: ["ISSUE-5", "FILE-api-contract/conformance/cors.conf.js#L38-L40"],
    },
    {
      statement:
        "The API contract openapi.yaml requires allowed headers for origin http://localhost:5173 to include Authorization, Content-Type.",
      evidence_ids: ["FILE-api-contract/openapi.yaml#L101-L107"],
    },
    {
      statement:
        "The mock server correctly sets Access-Control-Allow-Headers to Authorization, Content-Type.",
      evidence_ids: ["ISSUE-5", "FILE-api-contract/mock/server.js#L17-L23"],
    },
  ],
  components: [
    {
      name: "Spring Security CORS configuration",
      reason:
        "The backend's CorsConfigurationSource restricts allowed headers to Authorization, omitting Content-Type.",
      evidence_ids: ["ISSUE-5"],
    },
    {
      name: "API Contract Conformance Suite",
      reason:
        "Validates the CORS preflight response headers against openapi.yaml requirements.",
      evidence_ids: [
        "FILE-api-contract/conformance/cors.conf.js#L1-L61",
        "FILE-api-contract/openapi.yaml#L61-L121",
      ],
    },
  ],
  confidence: "high",
  hypotheses: [
    {
      title: "Backend CorsConfigurationSource configuration is incomplete",
      likelihood: "high",
      explanation:
        'Spring Security\'s CorsConfigurationSource is configured with setAllowedHeaders(List.of("Authorization")) instead of including "Content-Type".',
      how_to_verify:
        "Inspect the backend CorsConfigurationSource bean definition to ensure both Authorization and Content-Type are included in allowed headers.",
      supporting_evidence_ids: ["ISSUE-5"],
      contradicting_evidence_ids: [],
    },
  ],
  next_steps: [
    {
      step: "Update the Spring Boot backend CorsConfigurationSource to allow the Content-Type header in addition to Authorization.",
      rationale: "Resolves the X02 CORS conformance test failure.",
      evidence_ids: [],
    },
  ],
  limitations: [
    "The backend Java source files are not part of the repository evidence, so the exact line of configuration cannot be directly inspected.",
  ],
  related_issues: [],
  relevant_files: [
    {
      path: "api-contract/conformance/cors.conf.js",
      reason: "Defines the CORS conformance checks including X02.",
      end_line: 61,
      start_line: 1,
      evidence_id: "FILE-api-contract/conformance/cors.conf.js#L1-L61",
    },
  ],
  problem_summary:
    "Running the API contract conformance suite against the Spring Boot backend results in a failure for CORS check X02 (preflight for POST /api/courses with Authorization and Content-Type) because Access-Control-Allow-Headers omits content-type and only contains authorization.",
  related_changes: [
    {
      evidence_id: "COMMIT-af4bea5b92ca",
      explanation: "Initial commit adding starter code and conformance test suite.",
      relationship: "context",
    },
  ],
  sufficiency_note:
    "The issue description and the conformance test suite files clearly show what is expected for CORS preflight headers.",
  evidence_sufficiency: "sufficient",
};
