import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isDeliveryWindowClosed } from "./delivery-window.cjs";

const TIME_ZONE = "Asia/Seoul";

/**
 * Converts a timestamp to the logical delivery date in Korea.
 */
export function getDateKey(value, timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const values = Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]));

  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Finds an earlier successful workflow run in the same logical delivery window.
 */
export function findSuccessfulRunForDate(runs, { currentRunId, dateKey }) {
  return runs.find(
    (run) =>
      String(run.id) !== String(currentRunId) &&
      run.conclusion === "success" &&
      typeof run.created_at === "string" &&
      getDateKey(new Date(run.created_at)) === dateKey,
  );
}

export async function decideDailySend({
  token,
  repository,
  workflowFile,
  currentRunId,
  forceSend = false,
  now = new Date(),
  fetchImpl = fetch,
}) {
  const dateKey = getDateKey(now);

  if (forceSend) {
    return { shouldSend: true, dateKey, matchedRun: undefined };
  }

  if (isDeliveryWindowClosed(now)) {
    return { shouldSend: false, dateKey, matchedRun: undefined, reason: "cutoff" };
  }

  if (!token || !repository || !workflowFile || !currentRunId) {
    throw new Error("Missing GitHub Actions context required for duplicate protection");
  }

  const url = new URL(
    `https://api.github.com/repos/${repository}/actions/workflows/${encodeURIComponent(workflowFile)}/runs`,
  );
  url.searchParams.set("status", "success");
  url.searchParams.set("per_page", "100");

  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "today-launch-deduplication-check",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (!response.ok) {
    throw new Error(`Unable to verify earlier workflow runs (HTTP ${response.status})`);
  }

  const payload = await response.json();
  if (!Array.isArray(payload.workflow_runs)) {
    throw new Error("GitHub workflow runs response did not contain workflow_runs");
  }

  const matchedRun = findSuccessfulRunForDate(payload.workflow_runs, {
    currentRunId,
    dateKey,
  });

  return { shouldSend: !matchedRun, dateKey, matchedRun };
}

async function main() {
  const decision = await decideDailySend({
    token: process.env.GITHUB_TOKEN,
    repository: process.env.GITHUB_REPOSITORY,
    workflowFile: process.env.WORKFLOW_FILE,
    currentRunId: process.env.GITHUB_RUN_ID,
    forceSend: process.env.FORCE_SEND === "true",
  });

  if (decision.reason === "cutoff") {
    console.log(`Delivery window closed for ${decision.dateKey}: at or after 14:00 KST; skipping send.`);
  } else if (decision.matchedRun) {
    console.log(`A successful delivery run already exists for ${decision.dateKey}: ${decision.matchedRun.id}`);
  } else if (process.env.FORCE_SEND === "true") {
    console.log(`Forced delivery requested for ${decision.dateKey}`);
  } else {
    console.log(`No successful delivery run exists for ${decision.dateKey}`);
  }

  if (!process.env.GITHUB_OUTPUT) {
    throw new Error("GITHUB_OUTPUT is not set");
  }

  await appendFile(process.env.GITHUB_OUTPUT, `should_send=${decision.shouldSend}\ndate_key=${decision.dateKey}\n`);
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Unknown duplicate-check failure");
    process.exitCode = 1;
  });
}
